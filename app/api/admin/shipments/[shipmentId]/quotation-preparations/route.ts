import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { buildShipmentEligibilityRequest } from "@/lib/shipment/quotation-readiness.mjs";
import { buildAddressPricingParcels, calculateSavedAddressRouteCharge, validatePudoServiceFeeSnapshot } from "@/lib/shipment/saved-route-pricing.mjs";
import { createStagingPayableMoney } from "@/lib/shipment/staging-money-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
type Context = { params: Promise<{ shipmentId: string }> };

function pudoId(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const endpoint = value as Row;
  const locationId = endpoint.type === "pudo" ? endpoint.pudoLocationId : endpoint.operationalPudoLocationId;
  return typeof locationId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(locationId) ? locationId : null;
}

function iso(value: unknown): string | null {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

function projectMatches(projectId: string) {
  return Boolean(process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_PROJECT_ID === projectId);
}

export async function GET(request: Request, context: Context) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to view quotation preparations.");
  if (!authorization.ok) return authorization.response;
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!projectMatches(runtime.config.projectId)) return NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const shipment = await shipmentRef.get();
    if (!shipment.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    const snapshot = await shipmentRef.collection("quotationPreparations").orderBy("createdAt", "desc").limit(10).get();
    return NextResponse.json({
      preparations: snapshot.docs.map((doc: { id: string; data(): Row }) => ({ ...doc.data(), preparationId: doc.id, createdAt: iso(doc.data().createdAt) })),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Quotation preparation retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve quotation preparations." }, { status: 503 });
  }
}

export async function POST(request: Request, context: Context) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to prepare shipment quotations.");
  if (!authorization.ok) return authorization.response;
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  const suppliedKey = request.headers.get("idempotency-key")?.trim() || randomUUID();
  if (suppliedKey.length > 160 || /[\r\n]/.test(suppliedKey)) return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!projectMatches(runtime.config.projectId)) return NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const currentPricingRef = db.collection("verilyftTransportPricing").doc("current");
    const pricingSettingsRef = db.collection("verilyftTransportPricingSettings").doc("current");
    const readinessStore = createCommercialQuotationReadinessStore({ db });
    const now = new Date();

    const result = await db.runTransaction(async (transaction) => {
      const [shipmentSnapshot, routeQuery, flagQuery, decisionQuery, resolutionQuery, pricingSettingsSnapshot, parcelQuery] = await Promise.all([
        transaction.get(shipmentRef),
        transaction.get(shipmentRef.collection("roadRouteSnapshots").orderBy("recordedAt", "desc").limit(1)),
        transaction.get(shipmentRef.collection("reviewFlags")),
        transaction.get(shipmentRef.collection("reviewDecisions").orderBy("createdAt", "desc").limit(1)),
        transaction.get(shipmentRef.collection("reviewFlagResolutions")),
        transaction.get(pricingSettingsRef),
        transaction.get(root.collection("parcels").where("shipmentId", "==", shipmentId)),
      ]);
      if (!shipmentSnapshot.exists) throw Object.assign(new Error("Shipment not found."), { status: 404 });
      const shipment = shipmentSnapshot.data() ?? {};
      if (!["Under Review", "Quoted"].includes(String(shipment.status))) throw Object.assign(new Error("Shipment must remain in Admin review before quotation preparation."), { status: 409 });
      const latestDecision = decisionQuery.docs[0]?.data();
      if (latestDecision?.decision !== "review_completed") throw Object.assign(new Error("The latest Admin review decision must be review completed."), { status: 409 });
      const resolvedFlags = new Set(resolutionQuery.docs.map((doc: { id: string; data(): Row }) => doc.data().flagId).filter((id: unknown): id is string => typeof id === "string"));
      const openFlags = flagQuery.docs.filter((doc: { id: string }) => !resolvedFlags.has(doc.id));
      if (openFlags.length) throw Object.assign(new Error("Resolve all shipment review flags before preparing a quotation."), { status: 409 });

      const eligibilityRequest = buildShipmentEligibilityRequest(shipment);
      if (!eligibilityRequest.request) throw Object.assign(new Error(eligibilityRequest.reason ?? "The exact shipment service and endpoints cannot be evaluated against current PUDO operations."), { status: 409 });
      const eligibility = await readinessStore.evaluateEligibility(eligibilityRequest.request, transaction);
      if (eligibility.eligible !== true || eligibility.outcome !== "eligible") {
        throw Object.assign(new Error("PUDO operational eligibility failed for this exact service and endpoint combination: " + String(eligibility.reason ?? eligibility.outcome)), { status: 409 });
      }

      const originEndpoint = shipment.origin as Row | undefined;
      const destinationEndpoint = shipment.destination as Row | undefined;
      const originId = pudoId(shipment.origin);
      const destinationId = pudoId(shipment.destination);
      if (!originId || !destinationId) throw Object.assign(new Error("Both shipment endpoints must retain their confirmed operational PUDO mappings."), { status: 409 });
      const [originPudoSnapshot, destinationPudoSnapshot, originOperationsSnapshot, destinationOperationsSnapshot] = await Promise.all([
        transaction.get(db.collection("pudoLocations").doc(originId)),
        transaction.get(db.collection("pudoLocations").doc(destinationId)),
        transaction.get(db.collection("pudoLocationOperations").doc(originId)),
        transaction.get(db.collection("pudoLocationOperations").doc(destinationId)),
      ]);
      if (!originPudoSnapshot.exists || !destinationPudoSnapshot.exists) {
        throw Object.assign(new Error("Both exact shipment PUDO records must still exist."), { status: 409 });
      }
      const routeDoc = routeQuery.docs[0];
      if (!routeDoc) throw Object.assign(new Error("Calculate a road route with the currently selected provider for this exact shipment before preparing its quotation."), { status: 409 });
      const routeRecord = routeDoc.data() as Row;
      const route = routeRecord.route as Row | undefined;
      const pricing = routeRecord.pricing as Row | undefined;
      const transportRoute = pricing?.transportRoute as Row | undefined;
      const expectedOriginRouteRef = originEndpoint?.type === "address"
        ? "users/" + String(shipment.customerId) + "/shipmentAddressBook/" + String(originEndpoint?.addressId ?? "")
        : "pudoLocations/" + originId;
      const expectedDestinationRouteRef = destinationEndpoint?.type === "address"
        ? "users/" + String(shipment.customerId) + "/shipmentAddressBook/" + String(destinationEndpoint?.addressId ?? "")
        : "pudoLocations/" + destinationId;
      if (!route || route.method !== "road_network" || !["openrouteservice_directions", "google_maps_routes_v2"].includes(String(route.provider)) ||
          route.originEndpointRef !== expectedOriginRouteRef ||
          route.destinationEndpointRef !== expectedDestinationRouteRef ||
          routeRecord.shipmentId !== shipmentId || !transportRoute ||
          transportRoute.originEndpointRef !== "pudoLocations/" + originId ||
          transportRoute.destinationEndpointRef !== "pudoLocations/" + destinationId) {
        throw Object.assign(new Error("The saved provider-generated road route does not match the exact shipment endpoints."), { status: 409 });
      }
      const activeProfileId = pricingSettingsSnapshot.data()?.activeProfileId;
      const pricingRef = typeof activeProfileId === "string" && activeProfileId !== "legacy-current"
        ? db.collection("verilyftTransportPricingProfiles").doc(activeProfileId)
        : currentPricingRef;
      const pricingSnapshot = await transaction.get(pricingRef);
      if (!pricingSnapshot.exists || !pricing) throw Object.assign(new Error("The active Admin transport-pricing profile is unavailable."), { status: 409 });
      const currentPricing = pricingSnapshot.data() ?? {};
      const expectedRouteProvider = currentPricing.routingProvider === "google_maps" ? "google_maps_routes_v2" : "openrouteservice_directions";
      if (route.provider !== expectedRouteProvider) throw Object.assign(new Error("The saved route was calculated by a different provider than the current Admin routing selection. Recalculate the route."), { status: 409 });
      if (typeof currentPricing.versionId !== "string" || pricing.configurationVersionId !== currentPricing.versionId ||
          (pricing.pricingProfileId && currentPricing.profileId && pricing.pricingProfileId !== currentPricing.profileId)) {
        throw Object.assign(new Error("Transport pricing changed after the saved route calculation. Recalculate the route using the current Admin pricing configuration."), { status: 409 });
      }
      const pricingVersionRef = currentPricing.profileId && currentPricing.profileId !== "legacy-current"
        ? db.collection("verilyftTransportPricingProfiles").doc(String(currentPricing.profileId)).collection("versions").doc(currentPricing.versionId)
        : currentPricingRef.collection("versions").doc(currentPricing.versionId);
      const pricingVersionSnapshot = await transaction.get(pricingVersionRef);
      if (!pricingVersionSnapshot.exists) throw Object.assign(new Error("The immutable Admin transport-pricing version referenced by this route is missing."), { status: 409 });
      const pricingVersion = pricingVersionSnapshot.data() ?? {};
      for (const key of ["baseRatePerKm", "volumetricDivisorCm3PerKg"]) {
        if (typeof currentPricing[key] !== "number" || currentPricing[key] !== pricingVersion[key]) {
          throw Object.assign(new Error("The current Admin transport-pricing record does not match its immutable published version."), { status: 409 });
        }
      }
      if (JSON.stringify(currentPricing.packageRatesPerKgPerKm ?? {}) !== JSON.stringify(pricingVersion.packageRatesPerKgPerKm ?? {}) ||
          (currentPricing.routingProvider ?? "openrouteservice") !== (pricingVersion.routingProvider ?? "openrouteservice")) {
        throw Object.assign(new Error("The current Admin transport-pricing record does not match its immutable published version."), { status: 409 });
      }
      const originGeo = originPudoSnapshot.data()?.geo as Row | undefined;
      const destinationGeo = destinationPudoSnapshot.data()?.geo as Row | undefined;
      const routeOriginGeo = transportRoute.originCoordinates as Row | undefined;
      const routeDestinationGeo = transportRoute.destinationCoordinates as Row | undefined;
      if (!originGeo || !destinationGeo || !routeOriginGeo || !routeDestinationGeo ||
          originGeo.latitude !== routeOriginGeo.latitude || originGeo.longitude !== routeOriginGeo.longitude ||
          destinationGeo.latitude !== routeDestinationGeo.latitude || destinationGeo.longitude !== routeDestinationGeo.longitude) {
        throw Object.assign(new Error("A PUDO's registered coordinates changed after this route was calculated. Recalculate the Google Maps route."), { status: 409 });
      }
      const feeSnapshot = pricing.pudoServiceFeeSnapshot as Row | undefined;
      const feeOrigin = feeSnapshot?.origin as Row | undefined;
      const feeDestination = feeSnapshot?.destination as Row | undefined;
      const currentOriginFee = validatePudoServiceFeeSnapshot(originOperationsSnapshot.data()?.serviceFees, feeOrigin, originId, "collection", originPudoSnapshot.data()?.partnerUid as string);
      const currentDestinationFee = validatePudoServiceFeeSnapshot(destinationOperationsSnapshot.data()?.serviceFees, feeDestination, destinationId, "receiving", destinationPudoSnapshot.data()?.partnerUid as string);
      const pricingBasis = pricing.pricingBasis === "final" ? "final" : "estimate";
      const parcels = buildAddressPricingParcels(parcelQuery.docs.map((doc: { id: string; data(): Row }) => ({
        parcelId: doc.id, data: doc.data(),
      })), pricingBasis);
      const charge = calculateSavedAddressRouteCharge({
        route,
        pricing,
        configuration: {
          routingProvider: currentPricing.routingProvider,
          baseRatePerKm: currentPricing.baseRatePerKm,
          packageRatesPerKgPerKm: currentPricing.packageRatesPerKgPerKm ?? {},
          volumetricDivisorCm3PerKg: currentPricing.volumetricDivisorCm3PerKg,
        },
        parcels,
        originFee: currentOriginFee.amountNgn,
        destinationFee: currentDestinationFee.amountNgn,
        serviceOptions: shipment.serviceOptions,
      });
      const payableMoney = createStagingPayableMoney(charge.total);

      // Identical authority inputs produce one preparation record even if the
      // client retries with a different request key after a network timeout.
      const preparationId = createHash("sha256").update([
        "staging-quotation-preparation",
        authorization.uid,
        shipmentId,
        routeDoc.id,
        String(currentPricing.versionId),
        payableMoney.policyId,
        String(payableMoney.policyVersion),
        String(payableMoney.currency),
        String(payableMoney.decimalPlaces),
        payableMoney.rounding,
        String(eligibility.recordId),
        [...eligibility.evidenceReferences].sort().join(","),
        String(currentOriginFee.version), String(currentDestinationFee.version),
        decisionQuery.docs[0].id,
      ].join(":")).digest("hex");
      const preparationRef = shipmentRef.collection("quotationPreparations").doc(preparationId);
      const existingPreparation = await transaction.get(preparationRef);
      if (existingPreparation.exists) return { ...existingPreparation.data(), preparationId, alreadyPrepared: true };

      const createdAt = now.toISOString();
      const record = {
        schemaVersion: 1,
        preparationId,
        status: "prepared_non_payable",
        payable: false,
        shipmentId,
        shipmentReference: shipment.shipmentReference ?? null,
        serviceType: shipment.serviceType ?? null,
        serviceCode: shipment.serviceCode,
        origin: shipment.origin,
        destination: shipment.destination,
        adminReview: {
          decision: "review_completed",
          decisionId: decisionQuery.docs[0].id,
          reviewedBy: (latestDecision.createdBy as Row | undefined)?.id ?? latestDecision.createdBy ?? null,
          reviewedAt: iso(latestDecision.createdAt),
          reason: latestDecision.reason ?? null,
          resolvedFlagIds: [...resolvedFlags],
        },
        eligibility: {
          decisionId: eligibility.recordId,
          outcome: eligibility.outcome,
          evaluatedBy: eligibility.evaluatedBy,
          evaluatedAt: iso(eligibility.evaluatedAt),
          validUntil: iso(eligibility.validUntil),
          evidenceReferences: eligibility.evidenceReferences,
          serviceCoverageEvidenceReferences: eligibility.serviceCoverageEvidenceReferences,
          operatingAvailabilityEvidenceReferences: eligibility.operatingAvailabilityEvidenceReferences,
          capacityEvidenceReferences: eligibility.capacityEvidenceReferences,
          originRequiredActions: eligibility.originRequiredActions,
          destinationRequiredActions: eligibility.destinationRequiredActions,
          capabilityEvidence: eligibility.capabilityEvidence,
          operationalEvidence: eligibility.operationalEvidence,
        },
        transport: {
          formula: "(intercity parcel transport + base origin and destination PUDO fees + selected optional local PUDO services) × 1.10",
          routeSnapshotId: routeDoc.id,
          routeSnapshotReference: `verilyftShipmentData/v1/shipments/${shipmentId}/roadRouteSnapshots/${routeDoc.id}`,
          serviceOptions: pricing.serviceOptions ?? shipment.serviceOptions ?? { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" },
          routeProvider: route.provider,
          pricingProfileId: currentPricing.profileId ?? "legacy-current",
          pricingProfileName: currentPricing.profileName ?? "Transport Pricing 1",
          routeDistanceMeters: route.distanceMeters,
          routeDistanceKm: charge.roadDistanceKm,
          pricingConfigurationVersionId: currentPricing.versionId,
          pricingVersionNumber: pricingVersion.versionNumber ?? currentPricing.versionNumber ?? null,
          transportDistanceKm: charge.transportDistanceKm,
          parcelCharges: charge.parcelCharges,
          centralTransportTotal: charge.centralTransportTotal,
          originCollectionFee: charge.originCollectionFee,
          destinationReceivingFee: charge.destinationReceivingFee,
          originAddressCollectionFee: charge.originAddressCollectionFee,
          originDispatchFee: charge.originDispatchFee,
          destinationProviderCollectionFee: charge.destinationProviderCollectionFee,
          destinationAddressDeliveryFee: charge.destinationAddressDeliveryFee,
          optionalPudoServiceFeesTotal: charge.optionalPudoServiceFeesTotal,
          originServiceFeeVersion: currentOriginFee.version,
          destinationServiceFeeVersion: currentDestinationFee.version,
          subtotal: charge.subtotal,
          upliftPercent: charge.upliftPercent,
          upliftAmount: charge.upliftAmount,
          total: charge.total,
          calculatedAt: iso(route.retrievedAt),
        },
        money: {
          ...payableMoney,
          conversionStatus: charge.pricingBasis === "final" ? "ready_for_quote_issuance" : "final_measurements_required",
          calculationBasis: charge.pricingBasis === "final" ? "final_customer_total_rounded_once" : "estimate_not_payable",
        },
        blockers: [
          "This is a non-payable quotation preparation record, not a customer quote.",
          "This preparation is not payable itself. Use the separate Admin issue-quote action to revalidate its authorities and create an immutable customer quote revision.",
        ],
        createdAt,
        createdBy: { type: "admin", id: authorization.uid },
        serverCreatedAt: FieldValue.serverTimestamp(),
      };
      transaction.create(preparationRef, record);
      return { ...record, alreadyPrepared: false };
    });

    return NextResponse.json({ success: true, preparation: result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : error instanceof TypeError ? 400 : 503;
    const message = error instanceof Error ? error.message : "Unable to prepare this quotation.";
    if (status >= 500) console.error("Staging quotation preparation failed:", error);
    return NextResponse.json({ error: message }, { status });
  }
}
