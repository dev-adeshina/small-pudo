/**
 * Read-only M5.3 shipment preflight.
 *
 * This deliberately does not calculate a price, evaluate DEC-047, or authorise
 * quote issuance. It reports canonical shipment/review prerequisites that can
 * be established without inventing a service level or commercial authority.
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

/**
 * @param {{
 *   shipment?: { status?: string, serviceCode?: string, serviceLevel?: string, serviceType?: string },
 *   parcels?: Array<Record<string, unknown>>,
 *   reviewFlags?: Array<{ resolution?: unknown }>,
 *   reviewDecisions?: Array<{ decision?: string, createdAt?: unknown }>
 * }} [input]
 */
export function evaluateShipmentQuotationPreflight({
  shipment,
  parcels = [],
  reviewFlags = [],
  reviewDecisions = [],
} = {}) {
  const blockers = [];
  if (!shipment || typeof shipment !== "object") {
    return Object.freeze({
      status: "blocked",
      issuanceAllowed: false,
      blockers: ["The canonical shipment record is unavailable."],
      checks: Object.freeze({ review: "blocked", parcelScope: "blocked", serviceLevel: "blocked", commercialAuthority: "not_evaluated", eligibility: "not_evaluated" }),
    });
  }

  if (!["Under Review", "Quoted"].includes(shipment.status ?? "")) {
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

  if (parcels.length !== 1) {
    blockers.push("Minimum-launch commercial terms require exactly one parcel per independent shipment.");
  }

  const serviceLevel = typeof shipment.serviceCode === "string"
    ? shipment.serviceCode
    : typeof shipment.serviceLevel === "string" ? shipment.serviceLevel : null;
  if (!["standard", "express", "scheduled"].includes(serviceLevel ?? "")) {
    blockers.push("The canonical shipment does not record an approved service level (Standard, Express or Scheduled).");
  }

  // The commercial and DEC-047 authorities are intentionally not inferred
  // from shipment review state or the four endpoint service types.
  blockers.push("Approved pricing-version and DEC-048 commercial terms have not been bound to this shipment.");
  blockers.push("Exact DEC-047 service/endpoint eligibility has not been evaluated for an identified service level.");

  const reviewPassed = reviewComplete && openFlags.length === 0 &&
    ["Under Review", "Quoted"].includes(shipment.status ?? "");
  const parcelScopePassed = parcels.length === 1;
  const serviceLevelPassed = ["standard", "express", "scheduled"].includes(serviceLevel ?? "");
  return Object.freeze({
    status: "blocked",
    issuanceAllowed: false,
    blockers: Object.freeze(blockers),
    serviceType: typeof shipment.serviceType === "string" ? shipment.serviceType : "unknown",
    serviceLevel,
    parcelCount: parcels.length,
    openReviewFlagCount: openFlags.length,
    checks: Object.freeze({
      review: reviewPassed ? "passed" : "blocked",
      parcelScope: parcelScopePassed ? "passed" : "blocked",
      serviceLevel: serviceLevelPassed ? "passed" : "blocked",
      commercialAuthority: "not_evaluated",
      eligibility: "not_evaluated",
    }),
    explanation: "This is a read-only preparation check. It never issues a quotation or treats review completion as commercial or operational approval.",
  });
}
