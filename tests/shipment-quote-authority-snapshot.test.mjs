import test from "node:test";
import assert from "node:assert/strict";
import { createQuoteAuthoritySnapshot } from "../lib/shipment/quote-authority-snapshot.mjs";
import { createQuoteRevisionContract } from "../lib/shipment/contracts.mjs";

function validSnapshot() {
  return {
    serviceCode: "express",
    origin: { type: "address", country: "Nigeria", state: "Lagos", city: "Lagos", addressDescription: "Customer-supplied origin" },
    destination: { type: "pudo", pudoLocationId: "pudo-destination" },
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
      origin: { type: "address" },
      destination: { type: "pudo", pudoLocationId: "pudo-destination" },
      approvedBy: "operations-reviewer", approvedAt: "2026-11-29T10:00:00Z",
      validUntil: "2026-12-01T10:00:00Z", evidenceReferences: ["eligibility/decision-1"],
    },
    pricing: {
      definitionId: "pricing-definition-1", versionId: "pricing-version-4",
      versionNumber: 4, approvedBy: "finance-approver", approvedAt: "2026-11-29T10:05:00Z",
      publishedAt: "2026-11-29T10:06:00Z",
    },
    terms: {
      termsId: "terms-1", serviceCode: "express",
      pricingDefinitionId: "pricing-definition-1", pricingVersionId: "pricing-version-4",
      currency: "NGN", approvedBy: "independent-approver", approvedAt: "2026-11-29T10:07:00Z",
      termsSnapshot: { policyVersion: "approved-record-reference" },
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
      key: "parcelWeight", source: "parcel.declared.weight", value: 2,
      unit: "kg", provenanceReferences: ["shipments/s1/parcels/p1"],
      recordedAt: "2026-11-29T09:00:00Z", recordedBy: "customer-1",
    }],
    issuedAt: "2026-11-29T11:00:00Z",
    validUntil: "2026-11-29T12:00:00Z",
    handoverDeadline: "2026-11-29T12:30:00Z",
  };
}

test("quote authority snapshot freezes exact eligibility, pricing, terms and input provenance", () => {
  const source = validSnapshot();
  const snapshot = createQuoteAuthoritySnapshot(source);
  assert.equal(snapshot.serviceCode, "express");
  assert.equal(snapshot.eligibility.decisionId, "decision-1");
  assert.equal(snapshot.pricing.versionId, "pricing-version-4");
  assert.equal(snapshot.terms.currency, "NGN");
  assert.deepEqual(snapshot.inputs[0].provenanceReferences, ["shipments/s1/parcels/p1"]);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.pricing), true);
  assert.equal(Object.isFrozen(snapshot.money), true);
  assert.equal(Object.isFrozen(snapshot.money.lineItems), true);
  assert.equal(Object.isFrozen(snapshot.money.lineItems[0]), true);
  assert.equal(Object.isFrozen(snapshot.inputs[0]), true);
  assert.equal(Object.isFrozen(snapshot.terms.termsSnapshot), true);
});

test("quote authority snapshot requires completed Admin review and zero open flags", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), review: { ...validSnapshot().review, decision: "information_requested" },
  }), /completed Admin review decision/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), review: { ...validSnapshot().review, openFlagCount: 1 },
  }), /must be zero/);
});

test("quote authority snapshot rejects non-positive or mismatched DEC-047 eligibility", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), eligibility: { ...validSnapshot().eligibility, outcome: "pending" },
  }), /positive exact DEC-047 decision/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), eligibility: { ...validSnapshot().eligibility, serviceCode: "standard" },
  }), /must match the requested service/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), eligibility: {
      ...validSnapshot().eligibility,
      destination: { type: "pudo", pudoLocationId: "different-pudo" },
    },
  }), /exact destination PUDO/);
});

test("quote authority snapshot blocks address endpoints until authoritative operational mapping exists", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(),
    destination: { type: "address", country: "Nigeria", state: "Rivers", city: "Port Harcourt", addressDescription: "Customer-supplied destination" },
    eligibility: {
      ...validSnapshot().eligibility,
      destination: { type: "address", country: "Nigeria", state: "Rivers", city: "Port Harcourt", addressDescription: "Customer-supplied destination" },
    },
  }), /cannot authorise address endpoints before approved address-to-operational-point mapping exists/);
});

test("quote authority snapshot requires pricing terms to bind to the exact approved version", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), terms: { ...validSnapshot().terms, pricingVersionId: "older-version" },
  }), /exact approved pricing definition and version/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), terms: { ...validSnapshot().terms, serviceCode: "standard" },
  }), /must match the requested service/);
});

test("quote authority snapshot requires attributable trusted input provenance and separate deadlines", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), inputs: [{ ...validSnapshot().inputs[0], provenanceReferences: [] }],
  }), /must contain at least one reference/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), inputs: [validSnapshot().inputs[0], validSnapshot().inputs[0]],
  }), /must be unique/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), handoverDeadline: "2026-11-29T10:30:00Z",
  }), /must be later than issuedAt/);
});

test("quote authority snapshot requires pricing publication before issuance", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(),
    pricing: { ...validSnapshot().pricing, publishedAt: "2026-11-29T12:00:00Z" },
  }), /must predate or coincide with quotation issuance/);
});

test("quote authority snapshot requires an independently approved minor-unit allocation record", () => {
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), money: { ...validSnapshot().money, totalMinor: 99 },
  }), /must equal the exact sum of approved minor-unit line items/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), money: { ...validSnapshot().money, allocationPolicyId: "" },
  }), /money.allocationPolicyId is required/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), money: { ...validSnapshot().money, decimalPlaces: undefined },
  }), /money.decimalPlaces must be a non-negative integer explicitly captured by the approved allocation record/);
  assert.throws(() => createQuoteAuthoritySnapshot({
    ...validSnapshot(), money: { ...validSnapshot().money, approvedAt: "2026-11-29T12:00:00Z" },
  }), /must predate or coincide with quotation issuance/);
});

test("quote revision contract rejects calculation inputs or amounts outside the authority snapshot", () => {
  const authoritySnapshot = createQuoteAuthoritySnapshot(validSnapshot());
  const base = {
    revisionId: "revision-1", revisionNumber: 1, shipmentId: "shipment-1",
    currency: "NGN", lineItems: [{ code: "service", description: "Approved service charge", amountMinor: 100 }],
    totalMinor: 100, pricingInputs: { parcelWeight: 2 }, pricingVersion: "pricing-version-4",
    authoritySnapshot, issuedBy: { type: "admin", id: "admin-1" },
    issuedAt: "2026-11-29T11:00:00Z", validUntil: "2026-11-29T12:00:00Z",
  };
  assert.throws(() => createQuoteRevisionContract({
    ...base, pricingInputs: { parcelWeight: 3 },
  }), /pricingInputs must match the captured trusted input values/);
  assert.throws(() => createQuoteRevisionContract({
    ...base, lineItems: [{ code: "other", description: "Unapproved", amountMinor: 100 }],
  }), /lineItems must match the captured approved minor-unit allocation/);
  assert.throws(() => createQuoteRevisionContract({
    ...base, issuedAt: "2026-11-29T11:01:00Z",
  }), /issuedAt must match the captured quotation authority snapshot/);
});

test("canonical quote revision preserves the immutable authority snapshot", () => {
  const authoritySnapshot = createQuoteAuthoritySnapshot(validSnapshot());
  const revision = createQuoteRevisionContract({
    revisionId: "revision-1", revisionNumber: 1, shipmentId: "shipment-1",
    currency: "NGN", lineItems: [{ code: "service", description: "Approved service charge", amountMinor: 100 }],
    totalMinor: 100, pricingInputs: { parcelWeight: 2 }, pricingVersion: "pricing-version-4",
    authoritySnapshot, issuedBy: { type: "admin", id: "admin-1" },
    issuedAt: "2026-11-29T11:00:00Z", validUntil: "2026-11-29T12:00:00Z",
  });
  assert.equal(revision.authoritySnapshot.eligibility.decisionId, "decision-1");
  assert.equal(revision.authoritySnapshot.terms.currency, "NGN");
  assert.equal(revision.authoritySnapshot.money.totalMinor, 100);
  assert.equal(revision.authoritySnapshot.money.allocationPolicyVersion, "v1");
  assert.equal(Object.isFrozen(revision.authoritySnapshot), true);
});
