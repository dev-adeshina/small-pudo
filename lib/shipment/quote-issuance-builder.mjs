import { createQuoteAuthoritySnapshot } from "./quote-authority-snapshot.mjs";

function fail(code, message) {
  const error = new TypeError(message);
  error.code = code;
  throw error;
}

/**
 * Builds a staging quote solely from server-resolved shipment, live PUDO operational eligibility,
 * published pricing, route and money-policy authorities. No DEC-048 terms,
 * allocation approval or browser-provided amount is accepted.
 */
export function buildStagingQuoteFromAuthority({
  shipment, review, eligibility, pricing, money, route, issuedAt,
}) {
  if (!shipment || !review || !eligibility || !pricing || !money || !route) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", "Shipment, completed review, positive PUDO operational eligibility, published pricing, route and staging money authorities are required.");
  }
  if (eligibility.eligible !== true || eligibility.outcome !== "eligible") {
    fail("QUOTE_ELIGIBILITY_NOT_POSITIVE", "Current positive PUDO operational eligibility is required.");
  }
  if (typeof issuedAt !== "string" || Number.isNaN(Date.parse(issuedAt))) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", "A valid server issue timestamp is required.");
  }
  const validUntil = new Date(Date.parse(issuedAt) + 30 * 60_000).toISOString();
  const routeDistanceKm = route.distanceKm;
  if (typeof routeDistanceKm !== "number" || !Number.isFinite(routeDistanceKm) || routeDistanceKm <= 0) {
    fail("QUOTE_ROUTE_INVALID", "A valid provider-generated road distance is required.");
  }
  const moneySnapshot = {
    policyId: money.policyId,
    policyVersion: money.policyVersion,
    currency: money.currency,
    decimalPlaces: money.decimalPlaces,
    rounding: money.rounding,
    majorUnitTotal: money.majorUnitTotal,
    totalMinor: money.totalMinor,
    minorUnitName: money.minorUnitName,
    minorUnitsPerMajor: money.minorUnitsPerMajor,
    paymentProvider: money.paymentProvider,
  };
  const authoritySnapshot = createQuoteAuthoritySnapshot({
    serviceCode: shipment.serviceCode,
    origin: shipment.origin,
    destination: shipment.destination,
    review,
    eligibility: {
      decisionId: eligibility.recordId,
      outcome: eligibility.outcome,
      serviceCode: shipment.serviceCode,
      origin: eligibility.origin,
      destination: eligibility.destination,
      evaluatedBy: eligibility.evaluatedBy,
      evaluatedAt: eligibility.evaluatedAt,
      validUntil: eligibility.validUntil,
      evidenceReferences: eligibility.evidenceReferences,
    },
    pricing: {
      profileId: pricing.profileId,
      profileName: pricing.profileName,
      versionId: pricing.versionId,
      versionNumber: pricing.versionNumber,
      routeProvider: route.provider,
      routeSnapshotId: route.snapshotId,
      routeSnapshotReference: route.snapshotReference,
      publishedAt: pricing.publishedAt,
      calculation: pricing.calculation,
    },
    money: moneySnapshot,
    inputs: [{
      key: "roadDistanceKm",
      source: "route.distance",
      value: routeDistanceKm,
      unit: "km",
      provenanceReferences: [route.snapshotReference],
      recordedAt: route.recordedAt,
      recordedBy: route.provider,
    }],
    issuedAt,
    validUntil,
  });
  const lineItems = [{
    code: "transport_total",
    description: "Total transport charge (including package, weight, applicable PUDO fees and 10% uplift)",
    amountMinor: money.totalMinor,
  }];
  return Object.freeze({
    currency: "NGN",
    lineItems,
    totalMinor: money.totalMinor,
    pricingInputs: Object.freeze({ roadDistanceKm: routeDistanceKm }),
    pricingVersion: pricing.versionId,
    distanceKm: routeDistanceKm,
    validUntil,
    authoritySnapshot,
  });
}
