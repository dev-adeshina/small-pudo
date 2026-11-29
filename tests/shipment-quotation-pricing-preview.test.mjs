import assert from "node:assert/strict";
import test from "node:test";

import {
  createQuotationPricingPreview,
  roundApprovedPricingTotal,
} from "../lib/shipment/quotation-pricing-preview.mjs";

const terms = {
  status: "approved",
  serviceCode: "standard",
  pricingDefinitionId: "definition_1",
  pricingVersionId: "version_1",
  pricingVersionNumber: 3,
  approvedBy: "independent_owner",
  approvedAt: "2026-11-29T10:00:00.000Z",
  taxTreatment: "not_applicable",
  surchargeTreatment: "not_applicable",
  discountTreatment: "not_applicable",
  feeTreatment: "not_applicable",
  currency: "NGN",
  roundingMode: "half_up",
  decimalPlaces: 2,
  roundingStage: "total_only",
  quoteValidityMinutes: 60,
  handoverWindowMinutes: 30,
};

const configuration = {
  schemaVersion: 1,
  configurationName: "Standard test configuration",
  serviceCode: "standard",
  pricingModel: "calculated",
  inputs: [
    { key: "weight", label: "Declared weight", required: true, valueType: "number", source: "parcel.declared.weight", unit: "kg" },
  ],
  components: [{ key: "base", label: "Base service", expression: { kind: "input", key: "weight" } }],
};

const evaluation = {
  authority: "non_authoritative",
  definitionId: "definition_1",
  versionId: "version_1",
  versionNumber: 3,
  serviceCode: "standard",
  components: [
    { key: "base", label: "Base service", value: 1200.125, unit: "NGN" },
    { key: "handling", label: "Handling", value: 300.125, unit: "NGN" },
  ],
  total: 1500.25,
  unit: "NGN",
};

test("approved total-only rounding supports half-up, half-even, ceil and floor", () => {
  assert.equal(roundApprovedPricingTotal(12.345, terms), 12.35);
  assert.equal(roundApprovedPricingTotal(12.344, terms), 12.34);
  assert.equal(roundApprovedPricingTotal(12.345, { ...terms, roundingMode: "half_even" }), 12.34);
  assert.equal(roundApprovedPricingTotal(12.355, { ...terms, roundingMode: "half_even" }), 12.36);
  assert.equal(roundApprovedPricingTotal(12.341, { ...terms, roundingMode: "ceil" }), 12.35);
  assert.equal(roundApprovedPricingTotal(12.349, { ...terms, roundingMode: "floor" }), 12.34);
});

test("no-rounding terms reject a fractional total", () => {
  assert.throws(
    () => roundApprovedPricingTotal(12.5, { ...terms, roundingMode: "none", decimalPlaces: 0 }),
    /prohibit rounding/i,
  );
  assert.equal(roundApprovedPricingTotal(12, { ...terms, roundingMode: "none", decimalPlaces: 0 }), 12);
});

test("pricing preview binds exact approved pricing version and DEC-048 terms without creating a quote", () => {
  const preview = createQuotationPricingPreview({
    serviceCode: "standard",
    terms,
    evaluation,
    configuration,
    inputValues: { weight: 5 },
    inputProvenance: {
      weight: {
        documentReferences: ["verilyLyftShipmentData/v1/shipments/shipment_1/parcels/parcel_1"],
        recordedBy: "customer_1",
      },
    },
  });
  assert.equal(preview.status, "ready_for_commercial_review");
  assert.equal(preview.authority, "non_authoritative");
  assert.equal(preview.pricingDefinitionId, "definition_1");
  assert.equal(preview.pricingVersionId, "version_1");
  assert.equal(preview.roundedTotal, 1500.25);
  assert.equal(preview.quoteValidityMinutes, 60);
  assert.equal(preview.handoverWindowMinutes, 30);
  assert.equal(preview.termsApprovedAt, "2026-11-29T10:00:00.000Z");
  assert.equal(preview.taxTreatment, "not_applicable");
  assert.deepEqual(preview.pricingInputs, [{
    key: "weight", source: "parcel.declared.weight", unit: "kg", required: true, value: 5,
    provenance: {
      documentReferences: ["verilyLyftShipmentData/v1/shipments/shipment_1/parcels/parcel_1"],
      recordedBy: "customer_1",
    },
  }]);
  assert.equal("totalMinor" in preview, false);
  assert.equal("lineItems" in preview, false);
});

test("pricing preview rejects mismatched service, currency unit and unapproved terms", () => {
  assert.throws(
    () => createQuotationPricingPreview({ serviceCode: "express", terms, evaluation, configuration, inputValues: { weight: 5 } }),
    /approved DEC-048 terms/i,
  );
  assert.throws(
    () => createQuotationPricingPreview({
      serviceCode: "standard",
      terms,
      evaluation: { ...evaluation, unit: "USD" },
      configuration,
      inputValues: { weight: 5 },
    }),
    /match the approved currency/i,
  );
  assert.throws(
    () => createQuotationPricingPreview({
      serviceCode: "standard",
      terms: { ...terms, status: "revoked" },
      evaluation,
      configuration,
      inputValues: { weight: 5 },
    }),
    /approved DEC-048 terms/i,
  );
});

test("pricing preview rejects negative components and totals", () => {
  assert.throws(
    () => createQuotationPricingPreview({
      serviceCode: "standard",
      terms,
      evaluation: { ...evaluation, total: -1 },
      configuration,
      inputValues: { weight: 5 },
    }),
    /cannot be negative/i,
  );
  assert.throws(
    () => createQuotationPricingPreview({
      serviceCode: "standard",
      terms,
      evaluation: {
        ...evaluation,
        components: [{ ...evaluation.components[0], value: -1 }],
      },
      configuration,
      inputValues: { weight: 5 },
    }),
    /component cannot be negative/i,
  );
});
