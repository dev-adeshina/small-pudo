import { createHash, randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { buildShipmentEligibilityRequest, evaluateShipmentQuotationPreflight } from "@/lib/shipment/quotation-readiness.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { calculateTransportCharge } from "@/lib/shipment/transport-pricing.mjs";
import { createStagingPayableMoney } from "@/lib/shipment/staging-money-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ shipmentId: string }> };
type RecordValue = Record<string, unknown>;

function assertMatchingFirebaseEnvironment(projectId: string) {
  const authProjectId = process.env.FIREBASE_PROJECT_ID;
  if (!authProjectId || authProjectId !== projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}

function asIso(value: unknown): string | null {
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

function pudoId(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const endpoint = value as RecordValue;
  return endpoint.type === "pudo" && typeof endpoint.pudoLocationId === "string" ? endpoint.pudoLocationId : null;
}

function safeText(value: unknown, max = 1000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function idempotentId(scope: string, actorId: string, shipmentId: string, key: string) {
  return createHash("sha256").update(`${scope}:${actorId}:${shipmentId}:${key}`).digest("hex");
}

export async function GET(request: Request, context: RouteContext) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to review shipments.");
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(shipmentRuntime.config.projectId);
    const readinessStore = createCommercialQuotationReadinessStore({ db: shipmentRuntime.db });
    const root = shipmentRuntime.db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const shipmentSnapshot = await shipmentRef.get();
    if (!shipmentSnapshot.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });

    const shipment = shipmentSnapshot.data() ?? {};
    const [parcelSnapshot, eventSnapshot, documentSnapshot, quoteLineageSnapshot, paymentSnapshot, flagsSnapshot, decisionsSnapshot, resolutionsSnapshot, customerSnapshot, originPudoSnapshot, destinationPudoSnapshot, roadRouteSnapshotQuery] = await Promise.all([
      root.collection("parcels").where("shipmentId", "==", shipmentId).get(),
      shipmentRef.collection("events").orderBy("occurredAt", "asc").get(),
      shipmentRef.collection("documents").orderBy("generatedAt", "asc").get(),
      typeof shipment.quoteId === "string" ? root.collection("quoteLineages").doc(shipment.quoteId).get() : Promise.resolve(null),
      typeof shipment.paymentId === "string" ? root.collection("payments").doc(shipment.paymentId).get() : Promise.resolve(null),
      shipmentRef.collection("reviewFlags").orderBy("createdAt", "asc").get(),
      shipmentRef.collection("reviewDecisions").orderBy("createdAt", "asc").get(),
      shipmentRef.collection("reviewFlagResolutions").orderBy("createdAt", "asc").get(),
      typeof shipment.customerId === "string" ? shipmentRuntime.db.collection("users").doc(shipment.customerId).get() : Promise.resolve(null),
      pudoId(shipment.origin) ? shipmentRuntime.db.collection("pudoLocations").doc(pudoId(shipment.origin)!).get() : Promise.resolve(null),
      pudoId(shipment.destination) ? shipmentRuntime.db.collection("pudoLocations").doc(pudoId(shipment.destination)!).get() : Promise.resolve(null),
      shipmentRef.collection("roadRouteSnapshots").orderBy("recordedAt", "desc").limit(5).get(),
    ]);

    let quote: RecordValue | null = null;
    if (quoteLineageSnapshot?.exists) {
      const lineage = quoteLineageSnapshot.data() ?? {};
      if (lineage.status === "active" && typeof lineage.currentRevisionId === "string") {
        const revisionSnapshot = await quoteLineageSnapshot.ref.collection("revisions").doc(lineage.currentRevisionId).get();
        if (revisionSnapshot.exists) quote = { ...revisionSnapshot.data(), revisionId: revisionSnapshot.id, quoteId: quoteLineageSnapshot.id };
      }
    }

    const displayEndpoint = (endpoint: unknown, locationSnapshot: { exists: boolean; data(): RecordValue | undefined } | null) => {
      if (!endpoint || typeof endpoint !== "object" || Array.isArray(endpoint)) return endpoint;
      const value = endpoint as RecordValue;
      if (value.type !== "pudo" || !locationSnapshot?.exists) return value;
      const location = locationSnapshot.data() ?? {};
      return {
        ...value,
        locationName: typeof location.name === "string" ? location.name : "PUDO location",
        address: typeof location.address === "string" ? location.address : "",
        city: typeof location.city === "string" ? location.city : "",
        state: typeof location.state === "string" ? location.state : "",
      };
    };

    const customerData = customerSnapshot?.exists ? customerSnapshot.data() ?? {} : {};
    const resolutions = new Map<string, RecordValue>();
    resolutionsSnapshot.docs.forEach((document: { data(): RecordValue }) => {
      const record = document.data();
      if (typeof record.flagId === "string") resolutions.set(record.flagId, record);
    });
    const preflightFlags = flagsSnapshot.docs.map((document: { id: string; data(): RecordValue }) => ({
      ...document.data(),
      flagId: document.id,
      resolution: resolutions.get(document.id) ?? null,
    }));
    const eligibilityMapping = buildShipmentEligibilityRequest(shipment);
    const eligibilityEvaluation = eligibilityMapping.request
      ? await readinessStore.evaluateEligibility(eligibilityMapping.request)
      : null;

    // Read-only pricing preflight: verify the saved provider route and charge
    // against the currently active Admin pricing version. This does not issue
    // a customer quotation or initialise payment.
    let pricingPreview: RecordValue = {
      status: "blocked",
      authority: "non_authoritative",
      blockers: ["Calculate a provider-generated road route for the exact PUDO endpoints using the active Admin pricing configuration."],
    };
    try {
      const configuration = await createTransportPricingStore(shipmentRuntime.db).getCurrent();
      const latestRouteDoc = roadRouteSnapshotQuery.docs[0];
      const originId = pudoId(shipment.origin);
      const destinationId = pudoId(shipment.destination);
      if (!originId || !destinationId || shipment.serviceType !== "pudo_to_pudo") {
        pricingPreview.blockers = ["Transport pricing preparation currently requires a PUDO-to-PUDO shipment. Address endpoints remain blocked until authoritative address-to-operational-point mapping is implemented."];
      } else if (!configuration) {
        pricingPreview.blockers = ["The active Admin transport-pricing profile is unavailable. Publish a pricing profile before calculating the road route."];
      } else if (!latestRouteDoc) {
        pricingPreview.blockers = ["Calculate a road route for the exact shipment endpoints before non-payable quotation preparation."];
      } else {
        const routeRecord = latestRouteDoc.data() as RecordValue;
        const route = routeRecord.route as RecordValue | undefined;
        const savedPricing = routeRecord.pricing as RecordValue | undefined;
        const expectedProvider = configuration.routingProvider === "google_maps"
          ? "google_maps_routes_v2" : "openrouteservice_directions";
        if (!route || !savedPricing || routeRecord.shipmentId !== shipmentId ||
            route.method !== "road_network" || route.provider !== expectedProvider ||
            route.originEndpointRef !== "pudoLocations/" + originId ||
            route.destinationEndpointRef !== "pudoLocations/" + destinationId ||
            savedPricing.configurationVersionId !== configuration.versionId ||
            (savedPricing.pricingProfileId && configuration.profileId &&
              savedPricing.pricingProfileId !== configuration.profileId)) {
          pricingPreview.blockers = ["The saved route or transport charge does not match the exact shipment endpoints and currently active Admin routing/pricing version. Recalculate the route."];
        } else {
          const packages = parcelSnapshot.docs.map((document: { data(): RecordValue }) => {
            const parcel = document.data();
            const packageType = parcel.packageType;
            const supportedPackageTypes = ["document", "parcel", "box", "other"] as const;
            if (typeof packageType !== "string" ||
                !supportedPackageTypes.some((supportedType) => supportedType === packageType)) {
              throw new TypeError("Every parcel needs a supported package classification before transport pricing.");
            }
            const validatedPackageType = packageType as typeof supportedPackageTypes[number];
            const weight = Number(parcel.declaredWeight);
            const quantity = Number(parcel.quantity ?? 1);
            if (!Number.isFinite(weight) || weight <= 0 || !Number.isSafeInteger(quantity) || quantity < 1) {
              throw new TypeError("Every parcel needs a positive declared weight and valid quantity before transport pricing.");
            }
            return { packageType: validatedPackageType, weightKg: parcel.weightUnit === "g" ? weight / 1000 : weight, quantity };
          });
          const charge = calculateTransportCharge({
            roadRoute: route,
            packages,
            configuration: {
              ratePerKm: configuration.ratePerKm,
              documentRatePerKm: configuration.documentRatePerKm,
              parcelRatePerKm: configuration.parcelRatePerKm,
              boxRatePerKm: configuration.boxRatePerKm,
              weightRatePerKgPerKm: configuration.weightRatePerKgPerKm,
              collectionPudoFee: configuration.collectionPudoFee,
              deliveryPudoFee: configuration.deliveryPudoFee,
            },
            originIsPudo: true,
            destinationIsPudo: true,
          });
          const chargeFields = ["ratePerKm", "distanceCharge", "packageDistanceCharge", "totalWeightKg",
            "weightRatePerKgPerKm", "weightCharge", "collectionPudoFee", "deliveryPudoFee",
            "subtotal", "tenPercent", "total"];
          if (chargeFields.some((field) => typeof savedPricing[field] !== "number" ||
              savedPricing[field] !== charge[field as keyof typeof charge])) {
            pricingPreview.blockers = ["The saved transport charge does not match the immutable route and active Admin pricing profile. Recalculate the route."];
          } else {
            const money = createStagingPayableMoney(charge.total);
            pricingPreview = {
              status: "ready_for_commercial_review",
              authority: "non_authoritative",
              routeSnapshotId: latestRouteDoc.id,
              routeProvider: route.provider,
              routeDistanceKm: charge.roadDistanceKm,
              pricingProfileId: configuration.profileId ?? "legacy-current",
              pricingProfileName: configuration.profileName ?? "Transport Pricing 1",
              pricingConfigurationVersionId: configuration.versionId,
              transportTotal: charge.total,
              moneyPolicyId: money.policyId,
              moneyPolicyVersion: money.policyVersion,
              currency: money.currency,
              decimalPlaces: money.decimalPlaces,
              rounding: money.rounding,
              totalMinor: money.totalMinor,
              blockers: [],
            };
          }
        }
      }
    } catch (pricingError) {
      pricingPreview = {
        status: "blocked",
        authority: "non_authoritative",
        blockers: [pricingError instanceof Error ? pricingError.message : "The active Admin transport-pricing configuration could not be verified."],
      };
    }

    const quotationPreflight = evaluateShipmentQuotationPreflight({
      shipment,
      parcels: parcelSnapshot.docs.map((document: { id: string; data(): RecordValue }) => ({
        ...document.data(), parcelId: document.id,
      })),
      reviewFlags: preflightFlags,
      reviewDecisions: decisionsSnapshot.docs.map((document: { id: string; data(): RecordValue }) => ({
        ...document.data(), decisionId: document.id,
      })),
      eligibilityRequest: eligibilityMapping.request,
      eligibilityEvaluation,
      eligibilityMappingError: eligibilityMapping.reason,
      pricingPreview,
    });

    return NextResponse.json({
      success: true,
      shipment: {
        ...shipment,
        quotationPreflight,
        shipmentId,
        customer: {
          customerId: shipment.customerId ?? null,
          displayName: typeof customerData.displayName === "string" ? customerData.displayName : "",
          email: typeof customerData.email === "string" ? customerData.email : "",
          phone: typeof customerData.phone === "string" ? customerData.phone : "",
        },
        origin: displayEndpoint(shipment.origin, originPudoSnapshot),
        destination: displayEndpoint(shipment.destination, destinationPudoSnapshot),
        submittedAt: asIso(shipment.submittedAt) ?? asIso(shipment.createdAt),
        updatedAt: asIso(shipment.updatedAt),
        quoteAcceptedAt: asIso(shipment.quoteAcceptedAt),
        bookingConfirmedAt: asIso(shipment.bookingConfirmedAt),
        parcels: parcelSnapshot.docs.map((document: { id: string; data(): RecordValue }) => ({ ...document.data(), parcelId: document.id })),
        events: eventSnapshot.docs.map((document: { id: string; data(): RecordValue }) => {
          const event = document.data();
          return { ...event, eventId: document.id, occurredAt: asIso(event.occurredAt) };
        }),
        documents: documentSnapshot.docs.map((document: { id: string; data(): RecordValue }) => {
          const record = document.data();
          return { ...record, documentId: document.id, generatedAt: asIso(record.generatedAt) };
        }),
        reviewFlags: flagsSnapshot.docs.map((document: { id: string; data(): RecordValue }) => {
          const record = document.data();
          const resolution = resolutions.get(document.id);
          return { ...record, flagId: document.id, createdAt: asIso(record.createdAt), resolution: resolution ? { ...resolution, createdAt: asIso(resolution.createdAt) } : null };
        }),
        reviewDecisions: decisionsSnapshot.docs.map((document: { id: string; data(): RecordValue }) => {
          const record = document.data();
          return { ...record, decisionId: document.id, createdAt: asIso(record.createdAt) };
        }),
        quote,
        payment: paymentSnapshot?.exists ? { ...paymentSnapshot.data(), paymentId: paymentSnapshot.id } : null,
        roadRouteSnapshots: roadRouteSnapshotQuery.docs.map((document: { id: string; data(): RecordValue }) => ({ ...document.data(), snapshotId: document.id, createdAt: asIso(document.data().createdAt) })),
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Admin shipment detail retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve this shipment." }, { status: 503 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to review shipments.");
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "A valid JSON request is required." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A valid review action is required." }, { status: 400 });
  }

  const input = body as RecordValue;
  const action = input.action;
  const allowedKeys: Record<string, string[]> = {
    start_review: ["action"],
    flag_shipment: ["action", "category", "reason"],
    record_review_decision: ["action", "decision", "reason"],
    resolve_flag: ["action", "flagId", "resolution"],
  };
  const actionKeys = typeof action === "string" ? allowedKeys[action] : undefined;
  if (typeof action !== "string" || !actionKeys || Object.keys(input).some((key) => !actionKeys.includes(key)) ||
      actionKeys.some((key) => !(key in input))) {
    return NextResponse.json({ error: "The review action payload is invalid." }, { status: 400 });
  }

  const reason = safeText(input.reason);
  const resolution = safeText(input.resolution);
  const category = safeText(input.category, 80);
  const decision = safeText(input.decision, 80);
  if (action === "flag_shipment" && (!["missing_information", "inconsistent_information", "document_problem", "operational_concern", "other"].includes(category) || reason.length < 10)) {
    return NextResponse.json({ error: "Choose a valid issue category and provide a reason of at least 10 characters." }, { status: 400 });
  }
  if (action === "record_review_decision" && (!["information_requested", "review_completed"].includes(decision) || reason.length < 10)) {
    return NextResponse.json({ error: "Choose a valid review decision and provide the review rationale (at least 10 characters)." }, { status: 400 });
  }
  if (action === "resolve_flag" && (!/^[a-f0-9]{64}$/.test(safeText(input.flagId, 64)) || resolution.length < 10)) {
    return NextResponse.json({ error: "A valid flag and resolution explanation are required." }, { status: 400 });
  }

  const suppliedKey = request.headers.get("idempotency-key")?.trim();
  if (suppliedKey && (suppliedKey.length > 160 || /[\r\n]/.test(suppliedKey))) {
    return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });
  }
  const idempotencyKey = suppliedKey || randomUUID();
  const occurredAt = new Date().toISOString();

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(shipmentRuntime.config.projectId);
    const shipmentRef = shipmentRuntime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const shipmentSnapshot = await shipmentRef.get();
    if (!shipmentSnapshot.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });

    if (action === "start_review") {
      const eventId = idempotentId("admin-review-start", authorization.uid, shipmentId, idempotencyKey);
      const eventRef = shipmentRef.collection("events").doc(eventId);
      const result = await shipmentRuntime.db.runTransaction(async (transaction) => {
        const [snapshot, existing] = await Promise.all([transaction.get(shipmentRef), transaction.get(eventRef)]);
        if (!snapshot.exists) throw new Error("SHIPMENT_NOT_FOUND");
        if (existing.exists) return { alreadyApplied: true };
        if (snapshot.data()?.status !== "Submitted") throw new Error("REVIEW_NOT_ALLOWED");
        transaction.update(shipmentRef, { status: "Under Review", reviewStartedAt: occurredAt, reviewStartedBy: { type: "admin", id: authorization.uid }, updatedAt: occurredAt });
        transaction.create(eventRef, { eventId, shipmentId, eventType: "shipment_review_started", actor: { type: "admin", id: authorization.uid }, occurredAt, visibility: ["customer", "admin"], summary: "Shipment review has started.", evidenceRefs: [], idempotencyKey });
        return { alreadyApplied: false };
      });
      return NextResponse.json({ success: true, shipmentId, status: "Under Review", ...result }, { headers: { "Cache-Control": "private, no-store" } });
    }

    if (action === "flag_shipment") {
      if (shipmentSnapshot.data()?.status !== "Under Review") return NextResponse.json({ error: "Start review before flagging a shipment." }, { status: 409 });
      const flagId = idempotentId("shipment-review-flag", authorization.uid, shipmentId, idempotencyKey);
      const flagRef = shipmentRef.collection("reviewFlags").doc(flagId);
      const eventRef = shipmentRef.collection("events").doc(idempotentId("shipment-review-flag-event", authorization.uid, shipmentId, idempotencyKey));
      const result = await shipmentRuntime.db.runTransaction(async (transaction) => {
        const [currentShipment, existing] = await Promise.all([transaction.get(shipmentRef), transaction.get(flagRef)]);
        if (!currentShipment.exists) throw new Error("SHIPMENT_NOT_FOUND");
        if (currentShipment.data()?.status !== "Under Review") throw new Error("REVIEW_ACTION_NOT_ALLOWED");
        if (existing.exists) return { alreadyApplied: true };
        transaction.create(flagRef, { flagId, shipmentId, category, reason, status: "open", createdAt: occurredAt, createdBy: { type: "admin", id: authorization.uid }, idempotencyKey });
        transaction.create(eventRef, { eventId: eventRef.id, shipmentId, eventType: "shipment_review_flagged", actor: { type: "admin", id: authorization.uid }, occurredAt, visibility: ["admin"], summary: `Shipment flagged: ${category.replace(/_/g, " ")}.`, evidenceRefs: [], idempotencyKey });
        return { alreadyApplied: false };
      });
      return NextResponse.json({ success: true, flagId, ...result }, { headers: { "Cache-Control": "private, no-store" } });
    }

    if (action === "record_review_decision") {
      if (shipmentSnapshot.data()?.status !== "Under Review") return NextResponse.json({ error: "Only shipments under review can receive a review decision." }, { status: 409 });
      const decisionId = idempotentId("shipment-review-decision", authorization.uid, shipmentId, idempotencyKey);
      const decisionRef = shipmentRef.collection("reviewDecisions").doc(decisionId);
      const eventRef = shipmentRef.collection("events").doc(idempotentId("shipment-review-decision-event", authorization.uid, shipmentId, idempotencyKey));
      const result = await shipmentRuntime.db.runTransaction(async (transaction) => {
        const [currentShipment, existing] = await Promise.all([transaction.get(shipmentRef), transaction.get(decisionRef)]);
        if (!currentShipment.exists) throw new Error("SHIPMENT_NOT_FOUND");
        if (currentShipment.data()?.status !== "Under Review") throw new Error("REVIEW_ACTION_NOT_ALLOWED");
        if (existing.exists) return { alreadyApplied: true };
        transaction.create(decisionRef, { decisionId, shipmentId, decision, reason, createdAt: occurredAt, createdBy: { type: "admin", id: authorization.uid }, idempotencyKey });
        transaction.create(eventRef, { eventId: eventRef.id, shipmentId, eventType: "shipment_review_decision_recorded", actor: { type: "admin", id: authorization.uid }, occurredAt, visibility: ["admin"], summary: `Admin recorded review decision: ${decision.replace(/_/g, " ")}.`, evidenceRefs: [], idempotencyKey });
        return { alreadyApplied: false };
      });
      return NextResponse.json({ success: true, decisionId, ...result }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const flagId = safeText(input.flagId, 64);
    const flagRef = shipmentRef.collection("reviewFlags").doc(flagId);
    const resolutionRef = shipmentRef.collection("reviewFlagResolutions").doc(flagId);
    const eventRef = shipmentRef.collection("events").doc(idempotentId("shipment-review-flag-resolution-event", authorization.uid, shipmentId, idempotencyKey));
    const result = await shipmentRuntime.db.runTransaction(async (transaction) => {
      const [flagSnapshot, existing] = await Promise.all([transaction.get(flagRef), transaction.get(resolutionRef)]);
      if (!flagSnapshot.exists) throw new Error("FLAG_NOT_FOUND");
      if (existing.exists) return { alreadyApplied: true };
      transaction.create(resolutionRef, { flagId, shipmentId, resolution, createdAt: occurredAt, createdBy: { type: "admin", id: authorization.uid }, idempotencyKey });
      transaction.create(eventRef, { eventId: eventRef.id, shipmentId, eventType: "shipment_review_flag_resolved", actor: { type: "admin", id: authorization.uid }, occurredAt, visibility: ["admin"], summary: "An Admin review flag was resolved.", evidenceRefs: [], idempotencyKey });
      return { alreadyApplied: false };
    });
    return NextResponse.json({ success: true, flagId, ...result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "SHIPMENT_NOT_FOUND") return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    if (code === "REVIEW_NOT_ALLOWED") return NextResponse.json({ error: "Only newly submitted shipments can be moved into review." }, { status: 409 });
    if (code === "FLAG_NOT_FOUND") return NextResponse.json({ error: "The selected review flag was not found." }, { status: 404 });
    if (code === "REVIEW_ACTION_NOT_ALLOWED") return NextResponse.json({ error: "This shipment is no longer under review; the action was not recorded." }, { status: 409 });
    console.error("Admin shipment review action failed:", error);
    return NextResponse.json({ error: "Unable to save the shipment review action." }, { status: 503 });
  }
}
