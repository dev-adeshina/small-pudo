import test from "node:test";
import assert from "node:assert/strict";
import { buildStagingQuoteFromAuthority } from "../lib/shipment/quote-issuance-builder.mjs";

const issuedAt = "2026-11-29T12:00:00.000Z";
function fixture(overrides = {}) {
  const shipment = {
    serviceCode: "express", origin: { type: "pudo", pudoLocationId: "origin-1" },
    destination: { type: "pudo", pudoLocationId: "destination-1" },
  };
  return {
    shipment,
    review: {
      decision: "review_completed", decisionId: "review-1", reviewedBy: "admin-reviewer",
      reviewedAt: "2026-11-29T10:00:00.000Z", openFlagCount: 0, resolvedFlagReferences: [],
    },
    eligibility: {
      eligible: true, outcome: "eligible", recordId: "eligibility-1", serviceCode: "express",
      origin: shipment.origin, destination: shipment.destination,
      decidedBy: "operations-approver", decidedAt: "2026-11-29T10:15:00.000Z",
      validUntil: "2026-11-30T10:15:00.000Z", evidenceReferences: ["eligibility/decision-1"],
    },
    pricing: {
      profileId: "profile-1", profileName: "Express transport", versionId: "version-3",
      versionNumber: 3, publishedAt: "2026-11-29T10:25:00.000Z",
      calculation: { distanceCharge: 1000, packageDistanceCharge: 200, weightCharge: 100, subtotal: 1300, tenPercent: 130, total: 1430 },
    },
    money: {
      policyId: "verilyft-staging-ngn", policyVersion: 1, currency: "NGN",
      decimalPlaces: 2, rounding: "half_up", majorUnitTotal: 1430,
      totalMinor: 143000, minorUnitName: "kobo", minorUnitsPerMajor: 100,
      paymentProvider: "paystack",
    },
    route: {
      provider: "google_maps_routes_v2", snapshotId: "route-1",
      snapshotReference: "shipments/s1/roadRouteSnapshots/route-1",
      distanceKm: 18.5, recordedAt: "2026-11-29T11:00:00.000Z",
    },
    issuedAt,
    ...overrides,
  };
}

test("builds staging quote from exact operational, route, pricing and NGN authorities", () => {
  const quote = buildStagingQuoteFromAuthority(fixture());
  assert.equal(quote.currency, "NGN");
  assert.equal(quote.totalMinor, 143000);
  assert.equal(quote.pricingVersion, "version-3");
  assert.equal(quote.validUntil, "2026-11-29T12:30:00.000Z");
  assert.equal(quote.authoritySnapshot.money.paymentProvider, "paystack");
  assert.deepEqual(quote.pricingInputs, { roadDistanceKm: 18.5 });
  assert.equal(Object.isFrozen(quote.authoritySnapshot), true);
});

test("does not issue a quote from conditional or negative eligibility", () => {
  assert.throws(() => buildStagingQuoteFromAuthority(fixture({
    eligibility: { ...fixture().eligibility, outcome: "conditionally_eligible" },
  })), error => error.code === "QUOTE_ELIGIBILITY_NOT_POSITIVE");
});

test("requires a provider-generated road distance", () => {
  assert.throws(() => buildStagingQuoteFromAuthority(fixture({
    route: { ...fixture().route, distanceKm: null },
  })), error => error.code === "QUOTE_ROUTE_INVALID");
});

test("rejects incomplete authority", () => {
  assert.throws(() => buildStagingQuoteFromAuthority(fixture({ money: null })), error => error.code === "QUOTE_AUTHORITY_INCOMPLETE");
});
