import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteCommands } from "../lib/shipment/quote-commands.mjs";
import { createQuoteAuthoritySnapshot } from "../lib/shipment/quote-authority-snapshot.mjs";

const issuedAt = "2026-11-29T11:00:00.000Z";

function authoritySnapshot() {
  return createQuoteAuthoritySnapshot({
    serviceCode: "express",
    origin: { type: "pudo", pudoLocationId: "pudo-origin" },
    destination: { type: "pudo", pudoLocationId: "pudo-1" },
    review: {
      decisionId: "review-decision-1",
      decision: "review_completed",
      reviewedBy: "admin-reviewer",
      reviewedAt: "2026-11-29T09:55:00Z",
      openFlagCount: 0,
      resolvedFlagReferences: ["shipmentReviewFlagResolutions/flag-resolution-1"],
    },
    eligibility: {
      decisionId: "decision-1", outcome: "eligible", serviceCode: "express",
      origin: { type: "pudo", pudoLocationId: "pudo-origin" }, destination: { type: "pudo", pudoLocationId: "pudo-1" },
      approvedBy: "operations-1", approvedAt: "2026-11-29T09:00:00Z",
      validUntil: "2026-11-30T09:00:00Z", evidenceReferences: ["eligibility/decision-1"],
    },
    pricing: {
      definitionId: "definition-1", versionId: "version-1", approvedBy: "finance-1",
      approvedAt: "2026-11-29T09:10:00Z", publishedAt: "2026-11-29T09:11:00Z",
    },
    terms: {
      termsId: "terms-1", serviceCode: "express", pricingDefinitionId: "definition-1",
      pricingVersionId: "version-1", currency: "NGN", approvedBy: "independent-1",
      approvedAt: "2026-11-29T09:12:00Z",
    },
    money: {
      currency: "NGN", decimalPlaces: 2, totalMinor: 100,
      lineItems: [{ code: "service", description: "Approved service charge", amountMinor: 100 }],
      allocationPolicyId: "minor-unit-allocation-policy-1",
      allocationPolicyVersion: "v1",
      approvedBy: "finance-approver",
      approvedAt: "2026-11-29T10:08:00Z",
      approvalReferences: ["commercialMoneyAllocationApprovals/approval-1"],
    },
    inputs: [{
      key: "parcelWeight", source: "parcel.declared.weight", value: 2, unit: "kg",
      provenanceReferences: ["parcels/p1"], recordedAt: "2026-11-29T08:00:00Z", recordedBy: "customer-1",
    }],
    issuedAt, validUntil: "2026-11-29T12:00:00Z", handoverDeadline: "2026-11-29T12:30:00Z",
  });
}

function fixture() {
  const shipment = {
    serviceCode: "express", status: "Under Review", customerId: "customer-1",
    origin: { type: "pudo", pudoLocationId: "pudo-origin" },
    destination: { type: "pudo", pudoLocationId: "pudo-1" },
  };
  const records = new Map();
  const events = [];
  const revisions = [];
  const ports = {
    transaction: { run: callback => callback({}) },
    idempotency: {
      get: async (_tx, key) => records.get(key),
      create: async (_tx, key, value) => records.set(key, value),
    },
    shipments: {
      create: async () => {},
      getById: async () => shipment,
      getByReference: async () => null,
      update: async (_tx, _id, patch) => Object.assign(shipment, patch),
    },
    quotes: {
      createLineage: async () => {},
      appendRevision: async (_tx, _id, revision) => revisions.push(revision),
      getCurrent: async () => null,
      withdraw: async () => {},
    },
    customers: { create: async () => {}, getById: async () => null },
    parcels: { createMany: async () => {}, listByShipment: async () => [], getById: async () => null, update: async () => {} },
    payments: { createAttempt: async () => {}, getById: async () => null, getByProviderReference: async () => null, updateAttempt: async () => {} },
    events: { append: async (_tx, event) => events.push(event), listByShipment: async () => events },
    references: { reserveUnique: async () => true },
  };
  let sequence = 0;
  const commands = createQuoteCommands({
    ports, clock: () => new Date(issuedAt), idFactory: prefix => `${prefix}-${++sequence}`,
  });
  return { commands, shipment, revisions, events };
}

function quoteInput(snapshot = authoritySnapshot()) {
  return {
    currency: "NGN",
    lineItems: [{ code: "service", description: "Approved service charge", amountMinor: 100 }],
    totalMinor: 100,
    pricingInputs: { parcelWeight: 2 },
    pricingVersion: "version-1",
    validUntil: "2026-11-29T12:00:00.000Z",
    authoritySnapshot: snapshot,
  };
}

test("server authority factory runs inside the quote write transaction against the locked shipment", async () => {
  const { commands, shipment, revisions, events } = fixture();
  let factoryContext;
  const result = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" },
    idempotencyKey: "transactional-authority",
    shipmentId: "s1",
    quote: async context => {
      factoryContext = context;
      assert.equal(context.shipment, shipment);
      assert.equal(context.issuedAt, issuedAt);
      assert.ok(context.tx);
      return quoteInput();
    },
  });
  assert.ok(factoryContext);
  assert.equal(result.status, "Quoted");
  assert.equal(revisions.length, 1);
  assert.equal(events.length, 1);
});

test("server authority factory cannot return an incomplete quote", async () => {
  const { commands, revisions } = fixture();
  await assert.rejects(
    commands.issueQuote({
      actor: { type: "admin", id: "admin-1" },
      idempotencyKey: "incomplete-authority-factory",
      shipmentId: "s1",
      quote: async () => ({ currency: "NGN", totalMinor: 1 }),
    }),
    error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_REQUIRED",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance fails closed without an immutable authority snapshot", async () => {
  const { commands } = fixture();
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-1", shipmentId: "s1", quote: { ...quoteInput(), authoritySnapshot: null } }),
    error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_REQUIRED",
  );
});

test("quote issuance cannot begin from the initial Submitted state", async () => {
  const { commands, shipment, revisions } = fixture();
  shipment.status = "Submitted";
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-submitted", shipmentId: "s1", quote: quoteInput() }),
    error => error.code === "QUOTE_NOT_ALLOWED",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance rejects authority snapshots for different shipment endpoints", async () => {
  const { commands, revisions } = fixture();
  const snapshot = authoritySnapshot();
  const mismatched = createQuoteAuthoritySnapshot({
    ...snapshot,
    destination: { type: "pudo", pudoLocationId: "other-pudo" },
    eligibility: {
      ...snapshot.eligibility,
      destination: { type: "pudo", pudoLocationId: "other-pudo" },
    },
  });
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-2", shipmentId: "s1", quote: quoteInput(mismatched) }),
    error => error.code === "QUOTE_AUTHORITY_SHIPMENT_MISMATCH",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance rejects payable amounts that differ from approved minor-unit allocation", async () => {
  const { commands, revisions } = fixture();
  const quote = quoteInput();
  quote.totalMinor = 101;
  quote.lineItems = [{ code: "service", description: "Approved service charge", amountMinor: 101 }];
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-amount", shipmentId: "s1", quote }),
    error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_MISMATCH",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance rejects substituted line items even when the payable total is unchanged", async () => {
  const { commands, revisions } = fixture();
  const quote = quoteInput();
  quote.lineItems = [{ code: "different", description: "Unapproved line", amountMinor: 100 }];
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-line", shipmentId: "s1", quote }),
    error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_MISMATCH",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance rejects calculation inputs that differ from captured source provenance", async () => {
  const { commands, revisions } = fixture();
  const quote = quoteInput();
  quote.pricingInputs = { parcelWeight: 3 };
  await assert.rejects(
    commands.issueQuote({ actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-inputs", shipmentId: "s1", quote }),
    error => error.code === "QUOTE_AUTHORITY_SNAPSHOT_MISMATCH",
  );
  assert.equal(revisions.length, 0);
});

test("quote issuance stores the exact immutable authority snapshot in its revision", async () => {
  const { commands, shipment, revisions, events } = fixture();
  const result = await commands.issueQuote({
    actor: { type: "admin", id: "admin-1" }, idempotencyKey: "key-3", shipmentId: "s1", quote: quoteInput(),
  });
  assert.equal(result.status, "Quoted");
  assert.equal(shipment.status, "Quoted");
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].authoritySnapshot.eligibility.decisionId, "decision-1");
  assert.equal(revisions[0].authoritySnapshot.pricing.versionId, "version-1");
  assert.equal(events[0].eventType, "quote_issued");
});
