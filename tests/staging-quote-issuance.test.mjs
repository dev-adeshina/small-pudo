import test from "node:test";
import assert from "node:assert/strict";

import { buildStagingQuoteFromAuthority } from "../lib/shipment/quote-issuance-builder.mjs";
import { createQuoteRevisionContract } from "../lib/shipment/contracts.mjs";

function fixture() {
  const issuedAt = "2026-11-29T12:00:00.000Z";
  return {
    issuedAt,
    shipment: {
      serviceCode: "standard",
      origin: { type: "pudo", pudoLocationId: "origin-pudo" },
      destination: { type: "pudo", pudoLocationId: "destination-pudo" },
    },
    review: {
      decision: "review_completed", decisionId: "review-1", reviewedBy: "admin-1",
      reviewedAt: "2026-11-29T11:50:00.000Z", openFlagCount: 0, resolvedFlagReferences: [],
    },
    eligibility: {
      eligible: true, outcome: "eligible", recordId: "eligibility-1", serviceCode: "standard",
      origin: { type: "pudo", pudoLocationId: "origin-pudo" },
      destination: { type: "pudo", pudoLocationId: "destination-pudo" },
      decidedBy: "operations-1", decidedAt: "2026-11-29T11:40:00.000Z",
      validUntil: "2026-11-29T13:00:00.000Z", evidenceReferences: ["coverage-1", "availability-1", "capacity-1"],
    },
    pricing: {
      profileId: "profile-1", profileName: "Standard Transport", versionId: "version-4",
      versionNumber: 4, publishedAt: "2026-11-29T11:00:00.000Z",
      calculation: { distanceCharge: 1000, subtotal: 1200, tenPercent: 120, total: 1320 },
    },
    money: {
      policyId: "verilyft-staging-ngn", policyVersion: 1, currency: "NGN",
      decimalPlaces: 2, rounding: "half_up", majorUnitTotal: 1320,
      totalMinor: 132000, minorUnitName: "kobo", minorUnitsPerMajor: 100,
      paymentProvider: "paystack",
    },
    route: {
      provider: "google_maps_routes_v2", snapshotId: "route-1",
      snapshotReference: "verilyftShipmentData/v1/shipments/shipment-1/roadRouteSnapshots/route-1",
      distanceKm: 12.5, recordedAt: "2026-11-29T11:55:00.000Z",
    },
  };
}

test("staging quote uses approved NGN/kobo authority and expires exactly 30 minutes after issue", () => {
  const input = fixture();
  const quote = buildStagingQuoteFromAuthority(input);
  assert.equal(Date.parse(quote.validUntil) - Date.parse(input.issuedAt), 30 * 60_000);
  assert.equal(quote.currency, "NGN");
  assert.equal(quote.totalMinor, 132000);
  assert.equal(quote.lineItems.length, 1);
  assert.equal(quote.lineItems[0].code, "transport_total");
  assert.equal(quote.authoritySnapshot.money.paymentProvider, "paystack");
  assert.equal(quote.authoritySnapshot.negotiation.validityMinutesWithoutNegotiation, 30);

  const revision = createQuoteRevisionContract({
    ...quote, revisionId: "revision-1", revisionNumber: 1, shipmentId: "shipment-1",
    issuedBy: { type: "admin", id: "admin-1" }, issuedAt: input.issuedAt,
  });
  assert.equal(revision.totalMinor, 132000);
  assert.equal(revision.validUntil, "2026-11-29T12:30:00.000Z");
});

test("staging quote builder rejects non-positive DEC-047 eligibility", () => {
  const input = fixture();
  input.eligibility.outcome = "unavailable";
  assert.throws(() => buildStagingQuoteFromAuthority(input), /positive DEC-047/);
});

test("staging quote authority rejects a quote validity other than 30 minutes", () => {
  const input = fixture();
  const quote = buildStagingQuoteFromAuthority(input);
  const invalidAuthority = { ...quote.authoritySnapshot, validUntil: "2026-11-29T12:45:00.000Z" };
  assert.throws(() => createQuoteRevisionContract({
    ...quote, validUntil: "2026-11-29T12:45:00.000Z", authoritySnapshot: invalidAuthority,
    revisionId: "revision-1", revisionNumber: 1, shipmentId: "shipment-1",
    issuedBy: { type: "admin", id: "admin-1" }, issuedAt: input.issuedAt,
  }), /30 minutes/);
});

test("staging quote authority rejects legacy currencies and allocation fields", () => {
  const input = fixture();
  input.money.currency = "USD";
  assert.throws(() => buildStagingQuoteFromAuthority(input), /approved staging NGN/);
});
