import { randomUUID } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { buildShipmentEligibilityRequest } from "@/lib/shipment/quotation-readiness.mjs";
import { calculateTransportCharge } from "@/lib/shipment/transport-pricing.mjs";
import { createStagingPayableMoney } from "@/lib/shipment/staging-money-policy.mjs";
import { buildStagingQuoteFromAuthority } from "@/lib/shipment/quote-issuance-builder.mjs";
import { createQuoteCommands } from "@/lib/shipment/quote-commands.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;

function asRow(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
type Context = { params: Promise<{ shipmentId: string }> };
type PackageType = "document" | "parcel" | "box" | "other";

function iso(value: unknown): string {
  const timestamp = asRow(value);
  const date = typeof timestamp.toDate === "function"
    ? (timestamp.toDate as () => Date)()
    : new Date(value instanceof Date ? value.getTime() : value as string | number);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new TypeError("An authoritative timestamp is missing or invalid.");
  return date.toISOString();
}
function actorId(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  const actor = asRow(value);
  if (typeof actor.id === "string" && actor.id.trim()) return actor.id.trim();
  throw new TypeError("An attributable authority actor is missing.");
}
function pudoId(value: unknown): string | null {
  const endpoint = asRow(value);
  return endpoint.type === "pudo" && typeof endpoint.pudoLocationId === "string" ? endpoint.pudoLocationId : null;
}
function projectMatches(projectId: string) {
  return Boolean(process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_PROJECT_ID === projectId);
}
function sameCharge(left: Row, right: Row) {
  const fields = ["ratePerKm", "distanceCharge", "packageDistanceCharge", "totalWeightKg",
    "weightRatePerKgPerKm", "weightCharge", "collectionPudoFee", "deliveryPudoFee", "subtotal", "tenPercent", "total"];
  return fields.every(field => typeof left[field] === "number" && left[field] === right[field]);
}

export async function POST(request: Request, context: Context) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to issue shipment quotations.");
  if (!authorization.ok) return authorization.response;
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });

  let parsedBody: unknown;
  try { parsedBody = await request.json(); }
  catch { return NextResponse.json({ error: "A quotation preparation reference is required." }, { status: 400 }); }
  const body = asRow(parsedBody);
  if (parsedBody === null || typeof parsedBody !== "object" || Array.isArray(parsedBody) ||
      Object.keys(body).some(key => key !== "preparationId") ||
      typeof body.preparationId !== "string" || !/^[a-f0-9]{64}$/.test(body.preparationId)) {
    return NextResponse.json({ error: "A valid immutable quotation preparation reference is required." }, { status: 400 });
  }
  const preparationId = body.preparationId as string;
  const idempotencyKey = request.headers.get("idempotency-key")?.trim() || `issue_quote_${preparationId}`;
  if (idempotencyKey.length > 160 || /[\r\n]/.test(idempotencyKey)) return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!projectMatches(runtime.config.projectId)) {
      return NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    }
    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const readinessStore = createCommercialQuotationReadinessStore({ db, serverTimestamp: () => FieldValue.serverTimestamp() });
    const commands = createQuoteCommands({
      ports: runtime.ports,
      idFactory: (prefix: string) => `${prefix}_${randomUUID()}`,
    });

    const result = await commands.issueQuote({
      actor: { type: "admin", id: authorization.uid },
      idempotencyKey,
      shipmentId,
      quote: async ({ tx, shipment, issuedAt }: { tx: Transaction; shipment: Row; issuedAt: string }) => {
        const preparationRef = shipmentRef.collection("quotationPreparations").doc(preparationId);
        const [preparationSnapshot, routeQuery, flagQuery, decisionQuery, resolutionQuery, pricingSettingsSnapshot, parcelQuery] = await Promise.all([
          tx.get(preparationRef),
          tx.get(shipmentRef.collection("roadRouteSnapshots").orderBy("recordedAt", "desc").limit(1)),
          tx.get(shipmentRef.collection("reviewFlags")),
          tx.get(shipmentRef.collection("reviewDecisions").orderBy("createdAt", "desc").limit(1)),
          tx.get(shipmentRef.collection("reviewFlagResolutions")),
          tx.get(db.collection("verilyftTransportPricingSettings").doc("current")),
          tx.get(root.collection("parcels").where("shipmentId", "==", shipmentId)),
        ]);
        if (!preparationSnapshot.exists) throw Object.assign(new Error("The quotation preparation was not found."), { code: "QUOTE_PREPARATION_NOT_FOUND" });
        const preparation = asRow(preparationSnapshot.data());
        if (preparation.shipmentId !== shipmentId || preparation.status !== "prepared_non_payable" || preparation.payable !== false) {
          throw Object.assign(new Error("This preparation is not eligible for issuance."), { code: "QUOTE_PREPARATION_INVALID" });
        }
        if (!["Under Review", "Quoted"].includes(String(shipment.status))) {
          throw Object.assign(new Error("The shipment must remain in Admin review before a quote can be issued."), { code: "QUOTE_NOT_ALLOWED" });
        }

        const latestDecisionDoc = decisionQuery.docs[0];
        const latestDecision = latestDecisionDoc ? asRow(latestDecisionDoc.data()) : undefined;
        if (!latestDecisionDoc || latestDecision?.decision !== "review_completed") {
          throw Object.assign(new Error("The latest Admin review decision must still be review completed."), { code: "QUOTE_REVIEW_NOT_COMPLETE" });
        }
        const resolvedFlags = new Map<string, Row>();
        resolutionQuery.docs.forEach(doc => {
          const value = asRow(doc.data());
          if (typeof value.flagId === "string") resolvedFlags.set(value.flagId, { ...value, resolutionDocId: doc.id });
        });
        const openFlags = flagQuery.docs.filter(doc => !resolvedFlags.has(doc.id));
        if (openFlags.length) throw Object.assign(new Error("Resolve every shipment review flag before issuing a quote."), { code: "QUOTE_REVIEW_FLAGS_OPEN" });

        const eligibilityRequest = buildShipmentEligibilityRequest(shipment);
        if (!eligibilityRequest.request) throw Object.assign(new Error(eligibilityRequest.reason ?? "The shipment endpoints cannot be evaluated for DEC-047."), { code: "QUOTE_ELIGIBILITY_NOT_POSITIVE" });
        const eligibility = await readinessStore.evaluateEligibility(eligibilityRequest.request, tx);
        if (eligibility.eligible !== true || eligibility.outcome !== "eligible" || Date.parse(iso(eligibility.validUntil)) <= Date.parse(issuedAt)) {
          throw Object.assign(new Error("Current positive DEC-047 eligibility is required at the moment of quote issuance."), { code: "QUOTE_ELIGIBILITY_NOT_POSITIVE" });
        }

        const originId = pudoId(shipment.origin);
        const destinationId = pudoId(shipment.destination);
        if (!originId || !destinationId) throw Object.assign(new Error("Address endpoints remain blocked until authoritative address-to-operational-point mapping is implemented."), { code: "QUOTE_ADDRESS_MAPPING_REQUIRED" });
        const [originPudoSnapshot, destinationPudoSnapshot] = await Promise.all([
          tx.get(db.collection("pudoLocations").doc(originId)),
          tx.get(db.collection("pudoLocations").doc(destinationId)),
        ]);
        if (!originPudoSnapshot.exists || !destinationPudoSnapshot.exists) throw Object.assign(new Error("Both exact shipment PUDO records must still exist."), { code: "QUOTE_ENDPOINT_MISSING" });

        const routeDoc = routeQuery.docs[0];
        if (!routeDoc) throw Object.assign(new Error("A current provider-generated road-route snapshot is required."), { code: "QUOTE_ROUTE_MISSING" });
        const routeRecord = asRow(routeDoc.data());
        const route = asRow(routeRecord.route);
        const routePricing = asRow(routeRecord.pricing);
        if (!route || !routePricing || routeRecord.shipmentId !== shipmentId || route?.method !== "road_network" ||
            !["openrouteservice_directions", "google_maps_routes_v2"].includes(String(route.provider)) ||
            route.originEndpointRef !== "pudoLocations/" + originId ||
            route.destinationEndpointRef !== "pudoLocations/" + destinationId) {
          throw Object.assign(new Error("The route snapshot does not match the exact shipment PUDO endpoints."), { code: "QUOTE_ROUTE_MISMATCH" });
        }

        const settings = asRow(pricingSettingsSnapshot.data());
        const activeProfileId = settings.activeProfileId;
        const legacy = typeof activeProfileId !== "string" || activeProfileId === "legacy-current";
        const pricingRef = legacy
          ? db.collection("verilyftTransportPricing").doc("current")
          : db.collection("verilyftTransportPricingProfiles").doc(String(activeProfileId));
        const pricingSnapshot = await tx.get(pricingRef);
        if (!pricingSnapshot.exists) throw Object.assign(new Error("The active transport-pricing profile is unavailable."), { code: "QUOTE_PRICING_UNAVAILABLE" });
        const currentPricing = asRow(pricingSnapshot.data());
        const versionId = String(currentPricing.versionId ?? "");
        if (!versionId || routePricing.configurationVersionId !== versionId ||
            (routePricing.pricingProfileId && currentPricing.profileId && routePricing.pricingProfileId !== currentPricing.profileId)) {
          throw Object.assign(new Error("The route snapshot does not use the currently active published pricing version. Recalculate the route."), { code: "QUOTE_PRICING_STALE" });
        }
        const versionRef = legacy
          ? db.collection("verilyftTransportPricing").doc("current").collection("versions").doc(versionId)
          : db.collection("verilyftTransportPricingProfiles").doc(String(activeProfileId)).collection("versions").doc(versionId);
        const versionSnapshot = await tx.get(versionRef);
        if (!versionSnapshot.exists) throw Object.assign(new Error("The immutable published pricing version is missing."), { code: "QUOTE_PRICING_VERSION_MISSING" });
        const version = asRow(versionSnapshot.data());
        for (const key of ["ratePerKm", "documentRatePerKm", "parcelRatePerKm", "boxRatePerKm", "weightRatePerKgPerKm", "collectionPudoFee", "deliveryPudoFee"]) {
          if (typeof currentPricing[key] !== "number" || currentPricing[key] !== version[key]) {
            throw Object.assign(new Error("The active profile differs from its immutable published pricing version."), { code: "QUOTE_PRICING_VERSION_MISMATCH" });
          }
        }
        const currentRoutingProvider = currentPricing.routingProvider ?? "openrouteservice";
        const versionRoutingProvider = version.routingProvider ?? "openrouteservice";
        if (currentRoutingProvider !== versionRoutingProvider) {
          throw Object.assign(new Error("The active routing provider differs from its immutable published pricing version."), { code: "QUOTE_PRICING_VERSION_MISMATCH" });
        }
        const expectedProvider = currentRoutingProvider === "google_maps" ? "google_maps_routes_v2" : "openrouteservice_directions";
        if (route.provider !== expectedProvider) throw Object.assign(new Error("The route was calculated by a different provider than the currently selected provider."), { code: "QUOTE_ROUTE_PROVIDER_STALE" });

        const originGeo = asRow(originPudoSnapshot.data()?.geo);
        const destinationGeo = asRow(destinationPudoSnapshot.data()?.geo);
        const routeOrigin = asRow(route.originCoordinates);
        const routeDestination = asRow(route.destinationCoordinates);
        if (!originGeo || !destinationGeo || !routeOrigin || !routeDestination ||
            originGeo.latitude !== routeOrigin.latitude || originGeo.longitude !== routeOrigin.longitude ||
            destinationGeo.latitude !== routeDestination.latitude || destinationGeo.longitude !== routeDestination.longitude) {
          throw Object.assign(new Error("A PUDO coordinate changed after route calculation. Recalculate the road route."), { code: "QUOTE_ROUTE_COORDINATES_STALE" });
        }

        const packages = parcelQuery.docs.map(doc => {
          const parcel = asRow(doc.data());
          const packageType = parcel.packageType as PackageType;
          if (!["document", "parcel", "box", "other"].includes(packageType)) throw new TypeError("A supported package classification is required for every parcel.");
          const weight = Number(parcel.declaredWeight);
          const quantity = Number(parcel.quantity ?? 1);
          if (!Number.isFinite(weight) || weight <= 0 || !Number.isSafeInteger(quantity) || quantity < 1) throw new TypeError("Every parcel needs a positive measured weight and quantity.");
          return { packageType, weightKg: parcel.weightUnit === "g" ? weight / 1000 : weight, quantity };
        });
        if (!packages.length) throw new TypeError("At least one classified, weighted parcel is required.");
        const charge = calculateTransportCharge({
          roadRoute: route as Parameters<typeof calculateTransportCharge>[0]["roadRoute"],
          packages,
          configuration: {
            ratePerKm: Number(currentPricing.ratePerKm),
            documentRatePerKm: Number(currentPricing.documentRatePerKm),
            parcelRatePerKm: Number(currentPricing.parcelRatePerKm),
            boxRatePerKm: Number(currentPricing.boxRatePerKm),
            weightRatePerKgPerKm: Number(currentPricing.weightRatePerKgPerKm),
            collectionPudoFee: Number(currentPricing.collectionPudoFee),
            deliveryPudoFee: Number(currentPricing.deliveryPudoFee),
          },
          originIsPudo: true,
          destinationIsPudo: true,
        });
        if (!sameCharge(routePricing, charge)) throw Object.assign(new Error("The route's saved calculation does not match the current pricing inputs. Recalculate the route."), { code: "QUOTE_CALCULATION_MISMATCH" });

        const money = createStagingPayableMoney(charge.total);
        const preparedMoney = asRow(preparation.money);
        const preparedTransport = asRow(preparation.transport);
        const preparedEligibility = asRow(preparation.eligibility);
        const preparedReview = asRow(preparation.adminReview);
        const preparedEvidence = Array.isArray(preparedEligibility?.evidenceReferences) ? [...preparedEligibility.evidenceReferences].sort().join("|") : "";
        const currentEvidence = [...eligibility.evidenceReferences].sort().join("|");
        if (preparation.serviceCode !== shipment.serviceCode ||
            JSON.stringify(preparation.origin) !== JSON.stringify(shipment.origin) ||
            JSON.stringify(preparation.destination) !== JSON.stringify(shipment.destination) ||
            preparedReview?.decisionId !== latestDecisionDoc.id ||
            preparedEligibility?.decisionId !== eligibility.recordId ||
            preparedEvidence !== currentEvidence ||
            preparedMoney?.policyId !== money.policyId || preparedMoney?.policyVersion !== money.policyVersion ||
            preparedMoney?.currency !== money.currency || preparedMoney?.decimalPlaces !== money.decimalPlaces ||
            preparedMoney?.rounding !== money.rounding || preparedMoney?.totalMinor !== money.totalMinor ||
            preparedTransport?.routeSnapshotId !== routeDoc.id ||
            preparedTransport?.pricingConfigurationVersionId !== versionId || preparedTransport?.total !== charge.total) {
          throw Object.assign(new Error("The preparation no longer matches the current shipment, review, DEC-047, route, pricing or money authority. Prepare the quotation again."), { code: "QUOTE_PREPARATION_STALE" });
        }

        const resolvedFlagReferences = [...resolvedFlags.entries()].map(([flagId, resolution]) =>
          `verilyftShipmentData/v1/shipments/${shipmentId}/reviewFlagResolutions/${String(resolution.resolutionDocId ?? flagId)}`
        );
        const profileId = String(currentPricing.profileId ?? "legacy-current");
        const profileName = String(currentPricing.name ?? currentPricing.profileName ?? "Transport Pricing 1");
        const pricingPublishedAt = iso(version.publishedAt ?? version.createdAt ?? currentPricing.updatedAt);
        const routeSnapshotReference = `verilyftShipmentData/v1/shipments/${shipmentId}/roadRouteSnapshots/${routeDoc.id}`;
        const eligibilityOrigin = { type: "pudo", pudoLocationId: originId };
        const eligibilityDestination = { type: "pudo", pudoLocationId: destinationId };
        return buildStagingQuoteFromAuthority({
          shipment,
          review: {
            decision: "review_completed",
            decisionId: latestDecisionDoc.id,
            reviewedBy: actorId(latestDecision.createdBy),
            reviewedAt: iso(latestDecision.createdAt),
            openFlagCount: 0,
            resolvedFlagReferences,
          },
          eligibility: {
            ...eligibility,
            recordId: eligibility.recordId,
            outcome: "eligible",
            origin: eligibilityOrigin,
            destination: eligibilityDestination,
            decidedBy: actorId(eligibility.decidedBy),
            decidedAt: iso(eligibility.decidedAt),
            validUntil: iso(eligibility.validUntil),
          },
          pricing: {
            profileId,
            profileName,
            versionId,
            versionNumber: version.versionNumber ?? currentPricing.versionNumber ?? null,
            publishedAt: pricingPublishedAt,
            calculation: charge,
          },
          money,
          route: {
            provider: String(route.provider),
            snapshotId: routeDoc.id,
            snapshotReference: routeSnapshotReference,
            distanceKm: charge.roadDistanceKm,
            recordedAt: iso(route.retrievedAt ?? routeRecord.recordedAt),
          },
          issuedAt,
        });
      },
    });
    return NextResponse.json({ success: true, quote: result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    const message = error instanceof Error ? error.message : "Unable to issue this quotation.";
    const status = code === "FORBIDDEN_ACTOR" ? 403 :
      code === "SHIPMENT_NOT_FOUND" || code === "QUOTE_PREPARATION_NOT_FOUND" ? 404 :
      error instanceof TypeError ? 400 : 409;
    if (status >= 500) console.error("Staging quote issuance failed:", error);
    return NextResponse.json({ error: message }, { status });
  }
}
