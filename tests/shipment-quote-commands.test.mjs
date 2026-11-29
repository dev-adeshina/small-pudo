import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteCommands } from "../lib/shipment/quote-commands.mjs";
import { createQuoteAuthoritySnapshot } from "../lib/shipment/quote-authority-snapshot.mjs";

function fixture({ status = "Under Review", customerId = "customer-1", currentQuote = null, now = "2026-11-27T10:00:00.000Z" } = {}) {
  const state = {
    shipment: { shipmentId: "shipment-1", customerId, status, quoteId: currentQuote ? "quote-1" : null, serviceCode: "express", origin: { type: "pudo", pudoLocationId: "origin-1" }, destination: { type: "pudo", pudoLocationId: "destination-1" } },
    currentQuote,
    lineages: [], revisions: [], events: [], idempotency: new Map(), updates: [],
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
      getCurrent: async () => state.currentQuote,
      withdraw: async () => {},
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

const issuedAt = "2026-11-27T10:00:00.000Z";
const quoteInput = {
  currency: "NGN",
  lineItems: [{ code: "base", description: "Base delivery", amountMinor: 50000 }],
  totalMinor: 50000,
  distanceKm: 18.5,
  pricingInputs: { ratePerKmMinor: 2500, fuelAdjustmentMinor: 5000, routeDistanceKm: 18.5 },
  pricingVersion: "DEC-048-v1",
  validUntil: "2026-11-27T11:00:00.000Z",
  authoritySnapshot: createQuoteAuthoritySnapshot({
    serviceCode: "express",
    origin: { type: "pudo", pudoLocationId: "origin-1" },
    destination: { type: "pudo", pudoLocationId: "destination-1" },
    review: {
      decisionId: "review-1", decision: "review_completed", reviewedBy: "reviewer-1",
      reviewedAt: "2026-11-27T09:00:00.000Z", openFlagCount: 0, resolvedFlagReferences: [],
    },
    eligibility: {
      decisionId: "eligibility-1", outcome: "eligible", serviceCode: "express",
      origin: { type: "pudo", pudoLocationId: "origin-1" },
      destination: { type: "pudo", pudoLocationId: "destination-1" },
      approvedBy: "operations-1", approvedAt: "2026-11-27T09:10:00.000Z",
      validUntil: "2026-11-28T09:10:00.000Z", evidenceReferences: ["eligibility/eligibility-1"],
    },
    pricing: {
      definitionId: "definition-1", versionId: "DEC-048-v1", approvedBy: "finance-1",
      approvedAt: "2026-11-27T09:15:00.000Z", publishedAt: "2026-11-27T09:16:00.000Z",
    },
    terms: {
      termsId: "terms-1", serviceCode: "express", pricingDefinitionId: "definition-1",
      pricingVersionId: "DEC-048-v1", currency: "NGN", approvedBy: "terms-approver",
      approvedAt: "2026-11-27T09:20:00.000Z",
    },
    money: {
      currency: "NGN", decimalPlaces: 2, totalMinor: 50000,
      lineItems: [{ code: "base", description: "Base delivery", amountMinor: 50000 }],
      allocationPolicyId: "allocation-1", allocationPolicyVersion: "v1",
      approvedBy: "allocation-approver", approvedAt: "2026-11-27T09:30:00.000Z",
      approvalReferences: ["commercialMoneyAllocationApprovals/approval-1"],
    },
    inputs: [
      { key: "ratePerKmMinor", source: "commercial.pricing.rate", value: 2500, unit: "NGN/km", provenanceReferences: ["pricingDefinitions/definition-1"], recordedAt: "2026-11-27T09:15:00.000Z", recordedBy: "finance-1" },
      { key: "fuelAdjustmentMinor", source: "commercial.pricing.adjustment", value: 5000, unit: "NGN", provenanceReferences: ["pricingDefinitions/definition-1"], recordedAt: "2026-11-27T09:15:00.000Z", recordedBy: "finance-1" },
      { key: "routeDistanceKm", source: "route.distance", value: 18.5, unit: "km", provenanceReferences: ["commercialRouteDistanceEvidence/route-1", "commercialRouteDistanceReviews/route-1"], recordedAt: "2026-11-27T09:05:00.000Z", recordedBy: "operations-2" },
    ],
    issuedAt, validUntil: "2026-11-27T11:00:00.000Z", handoverDeadline: "2026-11-27T11:30:00.000Z",
  }),
};

test("Admin issues first quote and atomically records lineage, revision, shipment status and event", async () => {
  const { state, commands } = fixture();
  const result = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "quote-1",
    shipmentId: "shipment-1", quote: quoteInput,
  });
  assert.equal(result.status, "Quoted");
  assert.equal(result.revisionNumber, 1);
  assert.equal(state.lineages.length, 1);
  assert.equal(state.revisions.length, 1);
  assert.equal(state.shipment.status, "Quoted");
  assert.equal(state.events[0].eventType, "quote_issued");
  assert.equal(state.revisions[0].value.distanceKm, quoteInput.distanceKm);
  assert.deepEqual(state.revisions[0].value.pricingInputs, quoteInput.pricingInputs);
});

test("non-Admin cannot issue a quote", async () => {
  const { commands } = fixture();
  await assert.rejects(commands.issueQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "no",
    shipmentId: "shipment-1", quote: quoteInput,
  }), error => error.code === "FORBIDDEN_ACTOR");
});

test("customer can accept only their own current unexpired quote revision", async () => {
  const currentQuote = { revisionId: "revision-1", revisionNumber: 1, validUntil: "2026-11-27T11:00:00.000Z" };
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
    status: "Quoted", customerId: "someone-else",
    currentQuote: { revisionId: "revision-1", validUntil: "2026-11-27T11:00:00.000Z" },
  });
  await assert.rejects(commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "accept-foreign",
    shipmentId: "shipment-1", quoteRevisionId: "revision-1",
  }), error => error.code === "FORBIDDEN_OWNER");
});

test("stale and expired quote revisions cannot be accepted", async () => {
  const stale = fixture({ status: "Quoted", currentQuote: { revisionId: "current", validUntil: "2026-11-27T11:00:00.000Z" } });
  await assert.rejects(stale.commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "stale",
    shipmentId: "shipment-1", quoteRevisionId: "old",
  }), error => error.code === "QUOTE_REVISION_STALE");

  const expired = fixture({ status: "Quoted", currentQuote: { revisionId: "expired", validUntil: "2026-11-27T09:59:59.000Z" } });
  await assert.rejects(expired.commands.acceptQuote({
    actor: { type: "customer", id: "customer-1" }, idempotencyKey: "expired",
    shipmentId: "shipment-1", quoteRevisionId: "expired",
  }), error => error.code === "QUOTE_EXPIRED");
});
