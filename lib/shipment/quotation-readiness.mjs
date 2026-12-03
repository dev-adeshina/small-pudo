/**
 * Read-only M5.3 shipment preflight.
 *
 * PUDO operational eligibility is evaluated for the exact requested service level and the two
 * persisted shipment endpoints. This module maps canonical shipment records
 * into the existing current PUDO operating configuration; it never approves
 * eligibility or authorises quotation issuance.
 */
function timestamp(value) {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date ? date.getTime() : 0;
  }
  return 0;
}

const SERVICE_CODES = new Set(["standard", "express", "scheduled"]);
const ENDPOINT_TYPES_BY_SERVICE = Object.freeze({
  pudo_to_pudo: ["pudo", "pudo"],
  door_to_pudo: ["address", "pudo"],
  pudo_to_door: ["pudo", "address"],
  door_to_door: ["address", "address"],
});

/**
 * Resolve the canonical shipment into the exact PUDO operational eligibility key.
 * The caller must pass this request to the server-side readiness store.
 *
 * @param {Record<string, unknown>} [shipment]
 * @returns {{ request: null, reason: string } | { request: {
 *   serviceCode: "standard" | "express" | "scheduled",
 *   originType: "address" | "pudo",
 *   destinationType: "address" | "pudo",
 *   originPudoLocationId?: string,
 *   destinationPudoLocationId?: string
 * }, reason: null }}
 */
export function buildShipmentEligibilityRequest(shipment = {}) {
  const serviceCode = typeof shipment.serviceCode === "string"
    ? shipment.serviceCode
    : typeof shipment.serviceLevel === "string" ? shipment.serviceLevel : "";
  if (serviceCode !== "standard" && serviceCode !== "express" && serviceCode !== "scheduled") {
    return { request: null, reason: "A recognised requested service level is required before PUDO operational eligibility can be evaluated." };
  }

  const serviceType = typeof shipment.serviceType === "string" ? shipment.serviceType : "";
  const expected = ENDPOINT_TYPES_BY_SERVICE[serviceType];
  if (!expected) {
    return { request: null, reason: "The shipment endpoint service type is unsupported for PUDO operational eligibility evaluation." };
  }
  const origin = shipment.origin;
  const destination = shipment.destination;
  if (!origin || typeof origin !== "object" || Array.isArray(origin) ||
      !destination || typeof destination !== "object" || Array.isArray(destination)) {
    return { request: null, reason: "The shipment's exact origin and destination records are required for PUDO operational eligibility evaluation." };
  }
  const originType = origin.type;
  const destinationType = destination.type;
  if ((originType !== "address" && originType !== "pudo") ||
      (destinationType !== "address" && destinationType !== "pudo") ||
      originType !== expected[0] || destinationType !== expected[1]) {
    return { request: null, reason: "The stored origin and destination endpoint types do not match the shipment service type." };
  }

  const originOperationalPudoId = originType === "pudo"
    ? origin.pudoLocationId
    : origin.operationalPudoLocationId;
  const destinationOperationalPudoId = destinationType === "pudo"
    ? destination.pudoLocationId
    : destination.operationalPudoLocationId;
  if (typeof originOperationalPudoId !== "string" || !originOperationalPudoId.trim()) {
    return {
      request: null,
      reason: originType === "pudo"
        ? "The origin PUDO location ID is required for operational eligibility."
        : "The address origin has no confirmed operational collection PUDO mapping.",
    };
  }
  if (typeof destinationOperationalPudoId !== "string" || !destinationOperationalPudoId.trim()) {
    return {
      request: null,
      reason: destinationType === "pudo"
        ? "The destination PUDO location ID is required for operational eligibility."
        : "The address destination has no confirmed operational delivery PUDO mapping.",
    };
  }
  if (originOperationalPudoId === destinationOperationalPudoId) {
    return { request: null, reason: "The operational origin and destination PUDOs must be different." };
  }
  const request = {
    serviceCode,
    originType: "pudo",
    destinationType: "pudo",
    originPudoLocationId: originOperationalPudoId,
    destinationPudoLocationId: destinationOperationalPudoId,
  };
  return { request: Object.freeze(request), reason: null };
}

/**
 * @param {{
 *   shipment?: Record<string, unknown>,
 *   parcels?: Array<Record<string, unknown>>,
 *   reviewFlags?: Array<Record<string, unknown>>,
 *   reviewDecisions?: Array<Record<string, unknown>>,
 *   eligibilityRequest?: Record<string, unknown> | null,
 *   eligibilityEvaluation?: Record<string, unknown> | null,
 *   eligibilityMappingError?: string | null,
 *   pricingPreview?: Record<string, unknown> | null
 * }} [input]
 */
export function evaluateShipmentQuotationPreflight({
  shipment,
  parcels = [],
  reviewFlags = [],
  reviewDecisions = [],
  eligibilityRequest = null,
  eligibilityEvaluation = null,
  eligibilityMappingError = null,
  pricingPreview = null,
} = {}) {
  const blockers = [];
  if (!shipment || typeof shipment !== "object") {
    return Object.freeze({
      status: "blocked",
      issuanceAllowed: false,
      blockers: ["The canonical shipment record is unavailable."],
      checks: Object.freeze({ review: "blocked", parcelScope: "blocked", serviceLevel: "blocked", commercialAuthority: "not_evaluated", eligibility: "blocked" }),
    });
  }

  const shipmentStatus = typeof shipment.status === "string" ? shipment.status : "";
  if (!["Under Review", "Quoted"].includes(shipmentStatus)) {
    blockers.push("The shipment must be in Admin review before quotation preparation.");
  }

  const latestDecision = [...reviewDecisions]
    .filter((item) => item && typeof item === "object")
    .sort((left, right) => timestamp(right.createdAt) - timestamp(left.createdAt))[0];
  const reviewComplete = latestDecision?.decision === "review_completed";
  if (!reviewComplete) blockers.push("A current Admin review-completed decision has not been recorded.");

  const openFlags = reviewFlags.filter((flag) =>
    flag && typeof flag === "object" && !flag.resolution
  );
  if (openFlags.length) blockers.push(`${openFlags.length} Admin review issue(s) remain unresolved.`);

  if (parcels.length < 1) {
    blockers.push("At least one persisted parcel is required before quotation preparation.");
  }

  const serviceLevel = typeof shipment.serviceCode === "string"
    ? shipment.serviceCode
    : typeof shipment.serviceLevel === "string" ? shipment.serviceLevel : null;
  const serviceLevelPassed = SERVICE_CODES.has(serviceLevel ?? "");
  if (!serviceLevelPassed) {
    blockers.push("The canonical shipment does not record a requested service level (Standard, Express or Scheduled).");
  }

  const eligibilityPassed = eligibilityEvaluation?.eligible === true &&
    eligibilityEvaluation?.outcome === "eligible";
  let eligibilityReason = "";
  if (eligibilityPassed) {
    eligibilityReason = "Both exact PUDO endpoints passed current approval, activation, availability and configured-capacity checks.";
  } else if (eligibilityEvaluation?.outcome === "conditionally_eligible") {
    eligibilityReason = typeof eligibilityEvaluation.reason === "string" && eligibilityEvaluation.reason
      ? eligibilityEvaluation.reason
      : "PUDO operational eligibility is conditional; its conditions must be separately satisfied before quotation.";
  } else if (typeof eligibilityEvaluation?.reason === "string" && eligibilityEvaluation.reason) {
    eligibilityReason = eligibilityEvaluation.reason;
  } else if (typeof eligibilityMappingError === "string" && eligibilityMappingError) {
    eligibilityReason = eligibilityMappingError;
  } else {
    eligibilityReason = "Exact PUDO operational eligibility has not been evaluated.";
  }
  if (!eligibilityPassed) {
    blockers.push("PUDO operational eligibility is blocked: " + eligibilityReason);
  }

  const pricingPreviewReady = pricingPreview?.status === "ready_for_commercial_review" &&
    pricingPreview?.authority === "non_authoritative" &&
    eligibilityPassed && reviewComplete && openFlags.length === 0 &&
    ["Under Review", "Quoted"].includes(shipmentStatus) &&
    parcels.length > 0 && serviceLevelPassed;
  const pricingBlockers = Array.isArray(pricingPreview?.blockers)
    ? pricingPreview.blockers.filter((item) => typeof item === "string" && item.trim())
    : [];
  if (!pricingPreviewReady) {
    blockers.push(...(pricingBlockers.length
      ? pricingBlockers.map((item) => "Pricing preparation is blocked: " + item)
      : ["The staging transport charge is not ready. Admin must calculate it from the exact provider-generated road route, final physically inspected parcel measurements and active Admin pricing version."]));
  }
  // Preparation is a non-payable Admin record. It must not be blocked by
  // the separate customer-payable quote command or imply that this preflight
  // itself authorises issuance.
  const reviewPassed = reviewComplete && openFlags.length === 0 &&
    ["Under Review", "Quoted"].includes(shipmentStatus);
  const parcelScopePassed = parcels.length > 0;
  const preparationAllowed = reviewPassed && parcelScopePassed &&
    serviceLevelPassed && eligibilityPassed && pricingPreviewReady;
  return Object.freeze({
    status: preparationAllowed ? "preparation_ready" : "blocked",
    preparationAllowed,
    issuanceAllowed: false,
    issuanceNotice: "This read-only check prepares no customer-payable quotation and does not initialise payment. Any later quote issuance must revalidate the current shipment, review, PUDO, route and pricing authorities.",
    blockers: Object.freeze(blockers),
    serviceType: typeof shipment.serviceType === "string" ? shipment.serviceType : "unknown",
    serviceLevel,
    parcelCount: parcels.length,
    openReviewFlagCount: openFlags.length,
    pricing: pricingPreview ? Object.freeze(pricingPreview) : Object.freeze({
      status: "blocked",
      blockers: Object.freeze(["The staging transport charge has not been calculated from a current Google Maps road-route snapshot and Admin pricing configuration."]),
    }),
    eligibility: Object.freeze({
      status: eligibilityPassed ? "passed" : "blocked",
      request: eligibilityRequest,
      outcome: typeof eligibilityEvaluation?.outcome === "string" ? eligibilityEvaluation.outcome : "pending_verification",
      reason: eligibilityReason,
      recordId: typeof eligibilityEvaluation?.recordId === "string" ? eligibilityEvaluation.recordId : null,
      evidenceReferences: Array.isArray(eligibilityEvaluation?.evidenceReferences) ? eligibilityEvaluation.evidenceReferences : [],
      conditions: Array.isArray(eligibilityEvaluation?.conditions) ? eligibilityEvaluation.conditions : [],
    }),
    checks: Object.freeze({
      review: reviewPassed ? "passed" : "blocked",
      parcelScope: parcelScopePassed ? "passed" : "blocked",
      serviceLevel: serviceLevelPassed ? "passed" : "blocked",
      commercialAuthority: pricingPreviewReady ? "preview_ready" : "blocked",
      eligibility: eligibilityPassed ? "passed" : "blocked",
    }),
    explanation: "This is a read-only staging preparation check. Address endpoints remain customer addresses and are linked to explicit operational PUDO mappings for collection or delivery eligibility. Operational PUDOs are checked against current Admin approval, activation, required capabilities, opening schedules and configured action capacity. Configured limits do not represent live remaining capacity. Final transport pricing uses provider-generated road-route legs, physically inspected parcel measurements and the active Admin pricing version. It never issues a quotation or treats review completion as commercial approval.",
  });
}
