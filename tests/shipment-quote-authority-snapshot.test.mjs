import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteAuthoritySnapshot } from "../lib/shipment/quote-authority-snapshot.mjs";
import { createQuoteRevisionContract } from "../lib/shipment/contracts.mjs";

function validSnapshot(overrides = {}) {
  const issuedAt = "2026-11-29T11:00:00.000Z";
  return {
    serviceCode: "express",
    origin: { type: "pudo", pudoLocationId: "pudo-origin" },
    destination: { type: "pudo", pudoLocationId: "pudo-destination" },
    review: {
      decisionId: "review-decision-1", decision: "review_completed", reviewedBy: "admin-reviewer",
      reviewedAt: "2026-11-29T09:55:00.000Z", openFlagCount: 0, resolvedFlagReferences: [],
    },
    eligibility: {
      decisionId: "decision-1", outcome: "eligible", serviceCode: "express",
      origin: { type: "pudo", pudoLocationId: "pudo-origin" },
      destination: { type: "pudo", pudoLocationId: "pudo-destination" },
      evaluatedBy: "pudo-availability-evaluator", evaluatedAt: "2026-11-29T10:00:00.000Z",
      validUntil: "2026-12-01T10:00:00.000Z", evidenceReferences: ["eligibility/decision-1"],
    },
    pricing: {
      profileId: "profile-1", profileName: "Express pricing", versionId: "pricing-version-4",
      versionNumber: 4, routeProvider: "google_maps_routes_v2", routeSnapshotId: "route-1",
      routeSnapshotReference: "shipments/s1/roadRouteSnapshots/route-1",
      publishedAt: "2026-11-29T10:06:00.000Z",
      calculation: { distanceCharge: 1000, subtotal: 1000, tenPercent: 100, total: 1100, serviceOptions: { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" } },
    },
    money: {
      policyId: "verilyft-staging-ngn", policyVersion: 1, currency: "NGN",
      decimalPlaces: 2, rounding: "half_up", majorUnitTotal: 1100,
      totalMinor: 110000, minorUnitName: "kobo", minorUnitsPerMajor: 100,
      paymentProvider: "paystack",
    },
    inputs: [{
      key: "roadDistanceKm", source: "route.distance", value: 18.5, unit: "km",
      provenanceReferences: ["shipments/s1/roadRouteSnapshots/route-1"],
      recordedAt: "2026-11-29T10:30:00.000Z", recordedBy: "google_maps_routes_v2",
    }],
    issuedAt,
    validUntil: "2026-11-29T11:30:00.000Z",
    ...overrides,
  };
}

test("staging quote authority freezes exact review, DEC-047, pricing, route and NGN money policy", () => {
  const snapshot = createQuoteAuthoritySnapshot(validSnapshot());
  assert.equal(snapshot.policy, "verilyft-staging-quote");
  assert.equal(snapshot.eligibility.decisionId, "decision-1");
  assert.equal(snapshot.pricing.versionId, "pricing-version-4");
  assert.equal(snapshot.pricing.calculation.serviceOptions.originProviderHandover, "provider_pickup");
  assert.equal(snapshot.pricing.serviceOptions.destinationProviderHandover, "provider_delivery");
  assert.equal(snapshot.money.currency, "NGN");
  assert.equal(snapshot.money.totalMinor, 110000);
  assert.equal(snapshot.money.paymentProvider, "paystack");
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.pricing), true);
  assert.equal(Object.isFrozen(snapshot.money), true);
  assert.equal(Object.isFrozen(snapshot.inputs[0]), true);
});

test("staging quote authority requires completed review and zero open flags", () => {
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    review: { ...validSnapshot().review, decision: "information_requested" },
  })), /completed with zero open flags/);
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    review: { ...validSnapshot().review, openFlagCount: 1 },
  })), /completed with zero open flags/);
});

test("staging quote authority requires exact positive DEC-047 endpoint eligibility", () => {
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    eligibility: { ...validSnapshot().eligibility, outcome: "pending" },
  })), /positive PUDO operational evaluation/);
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    eligibility: { ...validSnapshot().eligibility, destination: { type: "pudo", pudoLocationId: "other" } },
  })), /positive PUDO operational evaluation/);
});

test("staging quote authority preserves address endpoints and exact operational PUDO mapping evidence", () => {
  const origin = {
    type: "address", addressId: "sender-address", country: "Nigeria", state: "Lagos",
    city: "Surulere", addressDescription: "12 Example Street", operationalPudoLocationId: "pudo-origin",
    geo: { latitude: 6.5, longitude: 3.35, candidateId: "geo-origin", provider: "openrouteservice_geocoder", formattedAddress: "12 Example Street, Lagos" },
    operationalPudoSelection: { locationId: "pudo-origin", provider: "openrouteservice", outboundDistanceMeters: 1200, returnDistanceMeters: 1300, roundTripDistanceMeters: 2500, selectedAt: "2026-11-29T10:01:00.000Z", evidenceReferences: ["pudoLocations/pudo-origin"] },
  };
  const destination = {
    type: "address", addressId: "recipient-address", country: "Nigeria", state: "Oyo",
    city: "Ibadan", addressDescription: "8 Sample Road", operationalPudoLocationId: "pudo-destination",
    geo: { latitude: 7.3, longitude: 3.9, candidateId: "geo-destination", provider: "openrouteservice_geocoder", formattedAddress: "8 Sample Road, Ibadan" },
    operationalPudoSelection: { locationId: "pudo-destination", provider: "openrouteservice", outboundDistanceMeters: 2100, returnDistanceMeters: 2200, roundTripDistanceMeters: 4300, selectedAt: "2026-11-29T10:02:00.000Z", evidenceReferences: ["pudoLocations/pudo-destination"] },
  };
  const base = validSnapshot();
  const snapshot = createQuoteAuthoritySnapshot({
    ...base, origin, destination,
    eligibility: { ...base.eligibility, origin: { type: "pudo", pudoLocationId: "pudo-origin" }, destination: { type: "pudo", pudoLocationId: "pudo-destination" } },
  });
  assert.equal(snapshot.origin.type, "address");
  assert.equal(snapshot.origin.addressId, "sender-address");
  assert.equal(snapshot.origin.operationalPudoLocationId, "pudo-origin");
  assert.equal(snapshot.destination.type, "address");
  assert.equal(snapshot.destination.operationalPudoLocationId, "pudo-destination");
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...base, destination: { type: "address", addressId: "unmapped", country: "Nigeria", state: "Lagos", city: "Lagos", addressDescription: "No mapping" },
  }), /operationalPudoLocationId is required/);
});

test("staging quote authority rejects non-NGN or non-Paystack money policies", () => {
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    money: { ...validSnapshot().money, currency: "USD" },
  })), /approved staging NGN\/Paystack/);
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    money: { ...validSnapshot().money, paymentProvider: "other" },
  })), /approved staging NGN\/Paystack/);
});

test("staging quote authority rejects eligibility evaluated after issuance, even by one millisecond", () => {
  const base = validSnapshot();
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...base,
    eligibility: {
      ...base.eligibility,
      evaluatedAt: "2026-11-29T11:00:00.001Z",
    },
  }), /approvals must predate or coincide with quote issuance/);
});

test("staging quote authority requires exactly 30-minute validity", () => {
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    validUntil: "2026-11-29T11:31:00.000Z",
  })), /exactly 30 minutes/);
});

test("staging quote authority requires trusted input provenance", () => {
  assert.throws(() => createQuoteAuthoritySnapshot(validSnapshot({
    inputs: [{ ...validSnapshot().inputs[0], provenanceReferences: [] }],
  })), /at least one reference/);
});

test("quote revision contract preserves staging authority and exact integer kobo total", () => {
  const authoritySnapshot = createQuoteAuthoritySnapshot(validSnapshot());
  const revision = createQuoteRevisionContract({
    revisionId: "revision-1", revisionNumber: 1, shipmentId: "shipment-1",
    currency: "NGN",
    lineItems: [{ code: "transport_total", description: "Total transport charge", amountMinor: 110000 }],
    totalMinor: 110000, distanceKm: 18.5, pricingInputs: { roadDistanceKm: 18.5 },
    pricingVersion: "pricing-version-4", authoritySnapshot,
    issuedBy: { type: "admin", id: "admin-1" },
    issuedAt: "2026-11-29T11:00:00.000Z", validUntil: "2026-11-29T11:30:00.000Z",
  });
  assert.equal(revision.authoritySnapshot.policy, "verilyft-staging-quote");
  assert.equal(revision.authoritySnapshot.money.totalMinor, 110000);
  assert.equal(revision.validUntil, "2026-11-29T11:30:00.000Z");
});
