import test from "node:test";
import assert from "node:assert/strict";

import { buildIssuableQuoteFromAuthority } from "../lib/shipment/quote-issuance-builder.mjs";

const issuedAt = "2026-11-29T12:00:00.000Z";

function fixture(overrides = {}) {
  const shipment = {
    serviceCode: "express",
    status: "Under Review",
    origin: { type: "pudo", pudoLocationId: "origin-1" },
    destination: { type: "pudo", pudoLocationId: "destination-1" },
  };
  const review = {
    decisionId: "review-1",
    decision: "review_completed",
    reviewedBy: "admin-reviewer",
    reviewedAt: "2026-11-29T10:00:00.000Z",
    openFlagCount: 0,
    resolvedFlagReferences: [],
  };
  const eligibility = {
    eligible: true,
    outcome: "eligible",
    recordId: "eligibility-1",
    decidedBy: "operations-approver",
    decidedAt: "2026-11-29T10:15:00.000Z",
    validUntil: "2026-11-30T10:15:00.000Z",
    evidenceReferences: ["commercialServiceEndpointEligibility/eligibility-1"],
  };
  const terms = {
    serviceCode: "express",
    pricingDefinitionId: "pricing-1",
    pricingVersionId: "version-3",
    pricingApprovedBy: "pricing-approver",
    pricingApprovedAt: "2026-11-29T10:20:00.000Z",
    pricingPublishedAt: "2026-11-29T10:25:00.000Z",
    approvedBy: "terms-approver",
    approvedAt: "2026-11-29T10:30:00.000Z",
    currency: "NGN",
    decimalPlaces: 2,
    roundingMode: "half_up",
    roundingStage: "total_only",
    taxTreatment: "included_in_components",
    surchargeTreatment: "not_applicable",
    discountTreatment: "not_applicable",
    feeTreatment: "not_applicable",
    quoteValidityMinutes: 60,
    handoverWindowMinutes: 30,
  };
  const pricingPreview = {
    status: "ready_for_commercial_review",
    authority: "non_authoritative",
    serviceCode: "express",
    pricingDefinitionId: "pricing-1",
    pricingVersionId: "version-3",
    pricingInputs: [
      {
        key: "parcelWeight",
        source: "parcel.declared.weight",
        value: 2,
        unit: "kg",
        required: true,
        provenance: {
          documentReferences: ["verilyftShipmentData/v1/parcels/parcel-1"],
          recordedAt: "2026-11-29T09:00:00.000Z",
          recordedBy: "customer-1",
        },
      },
      {
        key: "optionalDimension",
        source: "parcel.optional.dimension",
        value: null,
        unit: "cm",
        required: false,
        provenance: null,
      },
    ],
  };
  const moneyAllocation = {
    currency: "NGN",
    decimalPlaces: 2,
    totalMinor: 12500,
    lineItems: [{ code: "delivery", description: "Approved delivery charge", amountMinor: 12500 }],
    allocationPolicyId: "allocation-policy-1",
    allocationPolicyVersion: "v2",
    approvedBy: "independent-allocation-approver",
    approvedAt: "2026-11-29T11:00:00.000Z",
    approvalReferences: ["commercialMoneyAllocationApprovals/approval-1"],
  };
  return {
    shipment, review, eligibility, terms, termsId: "commercialServiceCommercialApprovals/express",
    pricingPreview, moneyAllocation, issuedAt, ...overrides,
  };
}

test("builds an immutable quote payload from separately resolved authorities", () => {
  const quote = buildIssuableQuoteFromAuthority(fixture());

  assert.equal(quote.currency, "NGN");
  assert.equal(quote.totalMinor, 12500);
  assert.equal(quote.pricingVersion, "version-3");
  assert.equal(quote.validUntil, "2026-11-29T13:00:00.000Z");
  assert.equal(quote.authoritySnapshot.handoverDeadline, "2026-11-29T12:30:00.000Z");
  assert.equal(quote.authoritySnapshot.money.approvedBy, "independent-allocation-approver");
  assert.deepEqual(quote.pricingInputs, { parcelWeight: 2 });
  assert.equal(Object.isFrozen(quote.authoritySnapshot), true);
});

test("normalizes Firestore-style timestamps before creating the immutable snapshot", () => {
  const timestamp = value => ({ toDate: () => new Date(value) });
  const input = fixture();
  input.review.reviewedAt = timestamp("2026-11-29T10:00:00.000Z");
  input.eligibility.decidedAt = timestamp("2026-11-29T10:15:00.000Z");
  input.eligibility.validUntil = timestamp("2026-11-30T10:15:00.000Z");
  input.terms.pricingApprovedAt = timestamp("2026-11-29T10:20:00.000Z");
  input.terms.pricingPublishedAt = timestamp("2026-11-29T10:25:00.000Z");
  input.terms.approvedAt = timestamp("2026-11-29T10:30:00.000Z");
  input.moneyAllocation.approvedAt = timestamp("2026-11-29T11:00:00.000Z");
  input.pricingPreview.pricingInputs[0].provenance.recordedAt = timestamp("2026-11-29T09:00:00.000Z");

  const quote = buildIssuableQuoteFromAuthority(input);
  assert.equal(quote.authoritySnapshot.review.reviewedAt, "2026-11-29T10:00:00.000Z");
  assert.equal(quote.authoritySnapshot.eligibility.approvedAt, "2026-11-29T10:15:00.000Z");
  assert.equal(quote.authoritySnapshot.money.approvedAt, "2026-11-29T11:00:00.000Z");
});

test("does not derive payable minor units from a rounded pricing preview", () => {
  const input = fixture({ moneyAllocation: null });
  assert.throws(
    () => buildIssuableQuoteFromAuthority(input),
    error => error.code === "QUOTE_AUTHORITY_INCOMPLETE",
  );
});

test("rejects allocation precision that differs from approved DEC-048 precision", () => {
  const input = fixture({
    moneyAllocation: { ...fixture().moneyAllocation, decimalPlaces: 0 },
  });
  assert.throws(
    () => buildIssuableQuoteFromAuthority(input),
    error => error.code === "QUOTE_MONEY_PRECISION_MISMATCH",
  );
});

test("rejects non-positive eligibility and missing calculation provenance", () => {
  assert.throws(
    () => buildIssuableQuoteFromAuthority(fixture({
      eligibility: { ...fixture().eligibility, outcome: "conditionally_eligible" },
    })),
    error => error.code === "QUOTE_ELIGIBILITY_NOT_POSITIVE",
  );

  const input = fixture();
  input.pricingPreview.pricingInputs[0].provenance = null;
  assert.throws(
    () => buildIssuableQuoteFromAuthority(input),
    error => error.code === "QUOTE_INPUT_PROVENANCE_MISSING",
  );
});
