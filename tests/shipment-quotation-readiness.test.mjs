import test from "node:test";
import assert from "node:assert/strict";
import { buildShipmentEligibilityRequest, evaluateShipmentQuotationPreflight } from "../lib/shipment/quotation-readiness.mjs";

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
  assert.ok(result.blockers.some((item) => item.includes("staging transport charge")));
  assert.ok(result.blockers.some((item) => item.includes("PUDO operational eligibility")));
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

test("unresolved review flags block preparation while multiple parcels are permitted", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    parcels: [{ parcelId: "one" }, { parcelId: "two" }],
    reviewFlags: [{ flagId: "flag_1", status: "open" }],
  });
  assert.equal(result.openReviewFlagCount, 1);
  assert.equal(result.checks.parcelScope, "passed");
  assert.ok(result.blockers.some((item) => item.includes("unresolved")));
  assert.equal(result.blockers.some((item) => item === "At least one persisted parcel is required before quotation preparation."), false);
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
  assert.equal(result.checks.commercialAuthority, "blocked");
  assert.equal(result.checks.eligibility, "blocked");
});

test("each supported service level is recognised without authorising quotation issuance", () => {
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


test("canonical shipment maps all four endpoint combinations to exact PUDO operational eligibility endpoint identities", () => {
  const cases = [
    {
      serviceType: "pudo_to_pudo",
      origin: { type: "pudo", pudoLocationId: "origin_1" },
      destination: { type: "pudo", pudoLocationId: "destination_1" },
      expected: { originType: "pudo", destinationType: "pudo", originPudoLocationId: "origin_1", destinationPudoLocationId: "destination_1" },
    },
    {
      serviceType: "door_to_pudo",
      origin: { type: "address", city: "Lagos", operationalPudoLocationId: "collection_2" },
      destination: { type: "pudo", pudoLocationId: "destination_2" },
      expected: { originType: "pudo", destinationType: "pudo", originPudoLocationId: "collection_2", destinationPudoLocationId: "destination_2" },
    },
    {
      serviceType: "pudo_to_door",
      origin: { type: "pudo", pudoLocationId: "origin_3" },
      destination: { type: "address", city: "Abuja", operationalPudoLocationId: "delivery_3" },
      expected: { originType: "pudo", destinationType: "pudo", originPudoLocationId: "origin_3", destinationPudoLocationId: "delivery_3" },
    },
    {
      serviceType: "door_to_door",
      origin: { type: "address", city: "Lagos", operationalPudoLocationId: "collection_4" },
      destination: { type: "address", city: "Ibadan", operationalPudoLocationId: "delivery_4" },
      expected: { originType: "pudo", destinationType: "pudo", originPudoLocationId: "collection_4", destinationPudoLocationId: "delivery_4" },
    },
  ];

  for (const item of cases) {
    for (const serviceCode of ["standard", "express", "scheduled"]) {
      const mapped = buildShipmentEligibilityRequest({
        serviceType: item.serviceType,
        serviceCode,
        origin: item.origin,
        destination: item.destination,
      });
      assert.equal(mapped.reason, null);
      assert.deepEqual(mapped.request, { serviceCode, ...item.expected });
    }
  }
});

test("PUDO operational eligibility mapping fails closed when the requested service or exact endpoints are missing or inconsistent", () => {
  const missingService = buildShipmentEligibilityRequest({
    serviceType: "pudo_to_pudo",
    origin: { type: "pudo", pudoLocationId: "origin_1" },
    destination: { type: "pudo", pudoLocationId: "destination_1" },
  });
  assert.equal(missingService.request, null);
  assert.match(missingService.reason, /requested service level/i);

  const mismatchedEndpoints = buildShipmentEligibilityRequest({
    serviceType: "door_to_pudo",
    serviceCode: "standard",
    origin: { type: "pudo", pudoLocationId: "origin_1" },
    destination: { type: "pudo", pudoLocationId: "destination_1" },
  });
  assert.equal(mismatchedEndpoints.request, null);
  assert.match(mismatchedEndpoints.reason, /do not match/i);

  const missingPudoId = buildShipmentEligibilityRequest({
    serviceType: "pudo_to_door",
    serviceCode: "scheduled",
    origin: { type: "pudo" },
    destination: { type: "address", city: "Lagos" },
  });
  assert.equal(missingPudoId.request, null);
  assert.match(missingPudoId.reason, /origin PUDO location ID/i);
});

test("quotation preflight requires current PUDO operational eligibility checks for the exact requested service and endpoints", () => {
  const shipment = {
    ...base.shipment,
    serviceCode: "standard",
    origin: { type: "pudo", pudoLocationId: "origin_1" },
    destination: { type: "pudo", pudoLocationId: "destination_1" },
  };
  const mapping = buildShipmentEligibilityRequest(shipment);
  const blocked = evaluateShipmentQuotationPreflight({
    ...base,
    shipment,
    eligibilityRequest: mapping.request,
    eligibilityEvaluation: {
      eligible: false,
      outcome: "pending_verification",
      reason: "The PUDO endpoints have not passed current operational checks.",
    },
  });
  assert.equal(blocked.checks.eligibility, "blocked");
  assert.equal(blocked.eligibility.request.originPudoLocationId, "origin_1");
  assert.equal(blocked.eligibility.request.destinationPudoLocationId, "destination_1");
  assert.ok(blocked.blockers.some((item) => item.includes("The PUDO endpoints have not passed current operational checks.")));

  const passedEligibility = evaluateShipmentQuotationPreflight({
    ...base,
    shipment,
    eligibilityRequest: mapping.request,
    eligibilityEvaluation: {
      eligible: true,
      outcome: "eligible",
      recordId: "standard__pudo__pudo__origin_1__destination_1",
      evidenceReferences: ["pudoLocationOperations/origin_1"],
    },
  });
  assert.equal(passedEligibility.checks.eligibility, "passed");
  assert.equal(passedEligibility.eligibility.status, "passed");
  assert.equal(passedEligibility.issuanceAllowed, false);
  assert.ok(passedEligibility.blockers.some((item) => item.includes("staging transport charge")));
});

test("conditional PUDO operational eligibility does not pass quotation preflight until conditions are satisfied", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: { ...base.shipment, serviceCode: "express" },
    eligibilityEvaluation: {
      eligible: true,
      outcome: "conditionally_eligible",
      reason: "Conditional eligibility requirements remain.",
      conditions: ["pudoLocationOperations/condition_1"],
    },
  });
  assert.equal(result.checks.eligibility, "blocked");
  assert.equal(result.eligibility.outcome, "conditionally_eligible");
  assert.ok(result.blockers.some((item) => item.includes("Conditional eligibility requirements remain")));
});


test("approved pricing preview can pass preparation but never authorises quotation issuance", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: {
      ...base.shipment,
      serviceCode: "standard",
      origin: { type: "pudo", pudoLocationId: "origin_1" },
      destination: { type: "pudo", pudoLocationId: "destination_1" },
    },
    eligibilityRequest: {
      serviceCode: "standard",
      originType: "pudo",
      destinationType: "pudo",
      originPudoLocationId: "origin_1",
      destinationPudoLocationId: "destination_1",
    },
    eligibilityEvaluation: {
      eligible: true,
      outcome: "eligible",
      recordId: "standard__pudo__pudo__origin_1__destination_1",
      evidenceReferences: ["pudoLocationOperations/origin_1"],
    },
    pricingPreview: {
      status: "ready_for_commercial_review",
      authority: "non_authoritative",
      pricingDefinitionId: "pricing_definition_1",
      pricingVersionId: "pricing_version_1",
      roundedTotal: 1500,
      currency: "NGN",
      blockers: [],
    },
  });
  assert.equal(result.checks.commercialAuthority, "preview_ready");
  assert.equal(result.pricing.status, "ready_for_commercial_review");
  assert.equal(result.issuanceAllowed, false);
  assert.equal(result.preparationAllowed, true);
  assert.equal(result.status, "preparation_ready");
  assert.equal(result.blockers.length, 0);
  assert.match(result.issuanceNotice, /does not initialise payment/i);
  assert.equal(result.issuanceAllowed, false);
  assert.ok(result.blockers.every((item) => !item.includes("minor-unit allocation policy")));
});

test("missing staging GeoMap calculation remains an explicit blocker", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: { ...base.shipment, serviceCode: "express" },
    pricingPreview: {
      status: "blocked",
      blockers: ["The staging transport charge has not been calculated from the exact Google Maps road route and current Admin pricing configuration."],
    },
  });
  assert.equal(result.checks.commercialAuthority, "blocked");
  assert.ok(result.blockers.some((item) => item.includes("staging transport charge")));
  assert.equal(result.issuanceAllowed, false);
});


test("pricing preview cannot pass readiness without review, parcel and exact PUDO operational eligibility gates", () => {
  const result = evaluateShipmentQuotationPreflight({
    ...base,
    shipment: { ...base.shipment, serviceCode: "standard" },
    pricingPreview: {
      status: "ready_for_commercial_review",
      authority: "non_authoritative",
      blockers: [],
    },
  });
  assert.equal(result.checks.commercialAuthority, "blocked");
  assert.equal(result.issuanceAllowed, false);
});
