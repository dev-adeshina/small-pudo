import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteCommands } from "../lib/shipment/quote-commands.mjs";
import { buildStagingQuoteFromAuthority } from "../lib/shipment/quote-issuance-builder.mjs";

const issuedAt = "2026-11-27T10:00:00.000Z";
const shipmentRecord = {
  shipmentId: "shipment-1", customerId: "customer-1", status: "Under Review",
  serviceCode: "express",
  origin: { type: "pudo", pudoLocationId: "origin-1" },
  destination: { type: "pudo", pudoLocationId: "destination-1" },
};
function stagingQuote() {
  return buildStagingQuoteFromAuthority({
    shipment: shipmentRecord,
    review: {
      decision: "review_completed", decisionId: "review-1", reviewedBy: "admin-1",
      reviewedAt: "2026-11-27T09:00:00.000Z", openFlagCount: 0, resolvedFlagReferences: [],
    },
    eligibility: {
      eligible: true, outcome: "eligible", recordId: "eligibility-1", serviceCode: "express",
      origin: shipmentRecord.origin, destination: shipmentRecord.destination,
      decidedBy: "operations-1", decidedAt: "2026-11-27T09:10:00.000Z",
      validUntil: "2026-11-28T09:10:00.000Z", evidenceReferences: ["eligibility/eligibility-1"],
    },
    pricing: {
      profileId: "profile-1", profileName: "Express Transport", versionId: "profile-version-1",
      versionNumber: 2, publishedAt: "2026-11-27T09:16:00.000Z",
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
      snapshotReference: "verilyLyftShipmentData/v1/shipments/shipment-1/roadRouteSnapshots/route-1",
      distanceKm: 18.5, recordedAt: "2026-11-27T09:05:00.000Z",
    },
    issuedAt,
  });
}
function fixture({ status = "Under Review", customerId = "customer-1", currentQuote = null, now = issuedAt } = {}) {
  const state = {
    shipment: { ...shipmentRecord, customerId, status, quoteId: currentQuote ? "quote-1" : null },
    currentQuote, lineages: [], revisions: [], events: [], idempotency: new Map(), updates: [],
  };
  const ports = {
    transaction: { run: callback => callback({ id: "tx-1" }) },
    customers: { create: async () => {}, getById: async () => ({ accountStatus: "registered" }) },
    shipments: {
      create: async () => {}, getById: async () => state.shipment,
      getByReference: async () => null,
      update: async (_tx, id, patch) => { assert.equal(id, "shipment-1"); state.updates.push(patch); state.shipment = { ...state.shipment, ...patch }; },
    },
    parcels: { createMany: async () => {}, listByShipment: async () => [], getById: async () => null, update: async () => {} },
    quotes: {
      createLineage: async (_tx, id, value) => state.lineages.push({ id, value }),
      appendRevision: async (_tx, id, value) => { state.revisions.push({ id, value }); state.currentQuote = value; },
      getCurrent: async () => state.currentQuote, withdraw: async () => {},
    },
    payments: { createAttempt: async () => {}, getById: async () => null, getByProviderReference: async () => null, updateAttempt: async () => {} },
    events: { append: async (_tx, event) => state.events.push(event), listByShipment: async () => [] },
    idempotency: {
      get: async (_tx, key) => state.idempotency.get(key) ?? null,
      create: async (_tx, key, value) => state.idempotency.set(key, value),
    },
    references: { reserveUnique: async () => true },
  };
  let id = 0;
  const commands = createQuoteCommands({ ports, idFactory: kind => `${kind}-${++id}`, clock: () => new Date(now) });
  return { state, commands };
}
function acceptedQuote({ revisionId = "revision-1", validUntil = "2026-11-27T10:30:00.000Z" } = {}) {
  return {
    revisionId, revisionNumber: 1, validUntil, currency: "NGN", totalMinor: 143000,
    authoritySnapshot: {
      policy: "verilyft-staging-quote",
      money: { policyId: "verilyft-staging-ngn", currency: "NGN", paymentProvider: "paystack", minorUnitsPerMajor: 100 },
    },
  };
}

test("Admin issues immutable staging quote and records lineage, revision, shipment status and event", async () => {
  const { state, commands } = fixture();
  const result = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "quote-1",
    shipmentId: "shipment-1", quote: stagingQuote(),
  });
  assert.equal(result.status, "Quoted");
  assert.equal(result.revisionNumber, 1);
  assert.equal(result.totalMinor, 143000);
  assert.equal(state.lineages.length, 1);
  assert.equal(state.revisions.length, 1);
  assert.equal(state.shipment.status, "Quoted");
  assert.equal(state.events[0].eventType, "quote_issued");
  assert.equal(state.revisions[0].value.validUntil, "2026-11-27T10:30:00.000Z");
});

test("non-Admin cannot issue a staging quote", async () => {
  const { commands } = fixture();
  await assert.rejects(commands.issueQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "no",
    shipmentId: "shipment-1", quote: stagingQuote(),
  }), error => error.code === "FORBIDDEN_ACTOR");
});

test("customer accepts only their own current unexpired staging quote revision", async () => {
  const currentQuote = acceptedQuote();
  const { state, commands } = fixture({ status: "Quoted", currentQuote });
  const result = await commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "accept-1",
    shipmentId: "shipment-1", quoteRevisionId: "revision-1",
  });
  assert.equal(result.status, "Awaiting Payment");
  assert.equal(state.shipment.acceptedQuoteRevisionId, "revision-1");
  assert.equal(state.events[0].eventType, "quote_accepted");
});

test("customer cannot accept another customer's quote", async () => {
  const { commands } = fixture({
    status: "Quoted", customerId: "someone-else", currentQuote: acceptedQuote(),
  });
  await assert.rejects(commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "accept-foreign",
    shipmentId: "shipment-1", quoteRevisionId: "revision-1",
  }), error => error.code === "FORBIDDEN_OWNER");
});

test("stale and expired quote revisions cannot be accepted", async () => {
  const stale = fixture({ status: "Quoted", currentQuote: acceptedQuote({ revisionId: "current" }) });
  await assert.rejects(stale.commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "stale",
    shipmentId: "shipment-1", quoteRevisionId: "old",
  }), error => error.code === "QUOTE_REVISION_STALE");

  const expired = fixture({ status: "Quoted", currentQuote: acceptedQuote({ revisionId: "expired", validUntil: "2026-11-27T09:59:59.000Z" }) });
  await assert.rejects(expired.commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "expired",
    shipmentId: "shipment-1", quoteRevisionId: "expired",
  }), error => error.code === "QUOTE_EXPIRED");
});

test("legacy quote authority cannot be accepted in staging", async () => {
  const legacy = acceptedQuote();
  legacy.authoritySnapshot.policy = "legacy-commercial-terms";
  const { commands } = fixture({ status: "Quoted", currentQuote: legacy });
  await assert.rejects(commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "legacy",
    shipmentId: "shipment-1", quoteRevisionId: "revision-1",
  }), error => error.code === "QUOTE_NOT_ACCEPTABLE");
});


test("retries with unchanged active authority do not create duplicate quote revisions", async () => {
  const { state, commands } = fixture();
  const first = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "first-issue",
    shipmentId: "shipment-1", quote: stagingQuote(),
  });
  const second = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "retry-with-new-request-key",
    shipmentId: "shipment-1", quote: stagingQuote(),
  });
  assert.equal(first.revisionId, second.revisionId);
  assert.equal(second.alreadyIssued, true);
  assert.equal(state.revisions.length, 1);
});
