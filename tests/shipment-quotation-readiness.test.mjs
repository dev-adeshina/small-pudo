import test from "node:test";
import assert from "node:assert/strict";
import { evaluateShipmentQuotationPreflight } from "../lib/shipment/quotation-readiness.mjs";

const base = {
  shipment: { status: "Under Review", serviceType: "pudo_to_pudo" },
  parcels: [{ parcelId: "parcel_1" }],
  reviewFlags: [],
  reviewDecisions: [{ decision: "review_completed", createdAt: "2026-11-29T10:00:00.000Z" }],
};

test("preflight blocks issuance even when Admin review is complete and parcel scope is valid", () => {
  const result = evaluateShipmentQuotationPreflight(base);
  assert.equal(result.issuanceAllowed, false);
  assert.equal(result.checks.review, "passed");
  assert.equal(result.checks.parcelScope, "passed");
  assert.equal(result.checks.serviceLevel, "blocked");
  assert.ok(result.blockers.some((item) => item.includes("service level")));
  assert.ok(result.blockers.some((item) => item.includes("DEC-048")));
  assert.ok(result.blockers.some((item) => item.includes("DEC-047")));
});

test("latest review decision takes precedence over an earlier completed decision", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    reviewDecisions: [
      { decision: "review_completed", createdAt: "2026-11-29T10:00:00.000Z" },
      { decision: "information_requested", createdAt: "2026-11-29T11:00:00.000Z" },
    ],
  });
  assert.equal(result.checks.review, "blocked");
  assert.ok(result.blockers.some((item) => item.includes("review-completed")));
});

test("unresolved review flags and multi-parcel shipments remain blocked", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    parcels: [{ parcelId: "one" }, { parcelId: "two" }],
    reviewFlags: [{ flagId: "flag_1", status: "open" }],
  });
  assert.equal(result.openReviewFlagCount, 1);
  assert.equal(result.checks.parcelScope, "blocked");
  assert.ok(result.blockers.some((item) => item.includes("unresolved")));
  assert.ok(result.blockers.some((item) => item.includes("exactly one parcel")));
});

test("resolved flags and one explicit service level pass only their local checks", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: { ...base.shipment, serviceCode: "standard" },
    reviewFlags: [{ flagId: "flag_1", resolution: { resolution: "Corrected" } }],
  });
  assert.equal(result.checks.review, "passed");
  assert.equal(result.checks.serviceLevel, "passed");
  assert.equal(result.issuanceAllowed, false);
  assert.equal(result.checks.commercialAuthority, "not_evaluated");
  assert.equal(result.checks.eligibility, "not_evaluated");
});

test("each DEC-046 service level is recognised without authorising quotation issuance", () => {
  for (const serviceCode of ["standard", "express", "scheduled"]) {
    const result = evaluateShipmentQuotationPreflight({
      ...base,
      shipment: { ...base.shipment, serviceCode },
    });
    assert.equal(result.serviceLevel, serviceCode);
    assert.equal(result.checks.serviceLevel, "passed");
    assert.equal(result.issuanceAllowed, false);
  }
});

test("a shipment outside review cannot pass preflight", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: { ...base.shipment, status: "Submitted" },
  });
  assert.equal(result.checks.review, "blocked");
  assert.equal(result.issuanceAllowed, false);
});
