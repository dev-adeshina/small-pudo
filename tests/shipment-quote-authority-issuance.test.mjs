import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteCommands } from "../lib/shipment/quote-commands.mjs";
import { buildStagingQuoteFromAuthority } from "../lib/shipment/quote-issuance-builder.mjs";

const issuedAt = "2026-11-29T11:00:00.000Z";
const shipment = {
  shipmentId: "s1", serviceCode: "express", status: "Under Review", customerId: "customer-1",
  origin: { type: "pudo", pudoLocationId: "pudo-origin" },
  destination: { type: "pudo", pudoLocationId: "pudo-1" },
};
function quote() {
  return buildStagingQuoteFromAuthority({
    shipment,
    review: { decision: "review_completed", decisionId: "review-1", reviewedBy: "admin-1", reviewedAt: "2026-11-29T09:55:00.000Z", openFlagCount: 0, resolvedFlagReferences: [] },
    eligibility: {
      eligible: true, outcome: "eligible", recordId: "eligibility-1", serviceCode: "express",
      origin: shipment.origin, destination: shipment.destination, evaluatedBy: "pudo-availability-evaluator",
      evaluatedAt: "2026-11-29T09:00:00.000Z", validUntil: "2026-11-30T09:00:00.000Z",
      evidenceReferences: ["eligibility/decision-1"],
    },
    pricing: {
      profileId: "profile-1", profileName: "Express pricing", versionId: "version-1",
      versionNumber: 1, routeProvider: "google_maps_routes_v2", routeSnapshotId: "route-1",
      routeSnapshotReference: "shipments/s1/roadRouteSnapshots/route-1",
      publishedAt: "2026-11-29T09:11:00.000Z", calculation: { total: 1 },
    },
    money: {
      policyId: "verilyft-staging-ngn", policyVersion: 1, currency: "NGN", decimalPlaces: 2,
      rounding: "half_up", majorUnitTotal: 100, totalMinor: 10000, minorUnitName: "kobo",
      minorUnitsPerMajor: 100, paymentProvider: "paystack",
    },
    route: {
      provider: "google_maps_routes_v2", snapshotId: "route-1",
      snapshotReference: "shipments/s1/roadRouteSnapshots/route-1",
      distanceKm: 2, recordedAt: "2026-11-29T10:00:00.000Z",
    },
    inputs: [{
      key: "roadDistanceKm", source: "route.distance", value: 2, unit: "km",
      provenanceReferences: ["shipments/s1/roadRouteSnapshots/route-1"],
      recordedAt: "2026-11-29T10:00:00.000Z", recordedBy: "google_maps_routes_v2",
    }],
    issuedAt,
    validUntil: "2026-11-29T11:30:00.000Z",
  });
}
function fixture() {
  const state = { shipment: { ...shipment }, records: new Map(), revisions: [], events: [] };
  const ports = {
    transaction: { run: callback => callback({}) },
    idempotency: { get: async (_tx, key) => state.records.get(key), create: async (_tx, key, value) => state.records.set(key, value) },
    shipments: {
      create: async () => {}, getById: async () => state.shipment, getByReference: async () => null,
      update: async (_tx, _id, patch) => Object.assign(state.shipment, patch),
    },
    quotes: {
      createLineage: async () => {}, appendRevision: async (_tx, _id, revision) => state.revisions.push(revision),
      getCurrent: async () => null, withdraw: async () => {},
    },
    customers: { create: async () => {}, getById: async () => null },
    parcels: { createMany: async () => {}, listByShipment: async () => [], getById: async () => null, update: async () => {} },
    payments: { createAttempt: async () => {}, getById: async () => null, getByProviderReference: async () => null, updateAttempt: async () => {} },
    events: { append: async (_tx, event) => state.events.push(event), listByShipment: async () => state.events },
    references: { reserveUnique: async () => true },
  };
  let sequence = 0;
  const commands = createQuoteCommands({ ports, clock: () => new Date(issuedAt), idFactory: prefix => `${prefix}-${++sequence}` });
  return { state, commands };
}

test("server authority factory executes inside quote write transaction and persists staging snapshot", async () => {
  const { state, commands } = fixture();
  let factoryContext;
  const result = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "quote-1", shipmentId: "s1",
    quote: async context => {
      factoryContext = context;
      assert.equal(context.shipment, state.shipment);
      assert.equal(context.issuedAt, issuedAt);
      assert.ok(context.tx);
      return quote();
    },
  });
  assert.ok(factoryContext);
  assert.equal(result.status, "Quoted");
  assert.equal(state.revisions.length, 1);
  assert.equal(state.revisions[0].authoritySnapshot.policy, "verilyft-staging-quote");
  assert.equal(state.events[0].eventType, "quote_issued");
});

test("incomplete server authority factory fails closed", async () => {
  const { commands, state } = fixture();
  await assert.rejects(commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "incomplete", shipmentId: "s1",
    quote: async () => ({ currency: "NGN", totalMinor: 1 }),
  }), error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_REQUIRED");
  assert.equal(state.revisions.length, 0);
});

test("quote issuance rejects authority for different shipment endpoints", async () => {
  const { commands, state } = fixture();
  const mismatched = quote();
  const altered = { ...mismatched, authoritySnapshot: { ...mismatched.authoritySnapshot, destination: { type: "pudo", pudoLocationId: "other" } } };
  await assert.rejects(commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "mismatch", shipmentId: "s1", quote: altered,
  }), error => error.code === "QUOTE_AUTHORITY_SHIPMENT_MISMATCH");
  assert.equal(state.revisions.length, 0);
});
