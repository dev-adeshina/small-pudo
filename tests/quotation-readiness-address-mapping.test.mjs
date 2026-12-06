import test from "node:test";
import assert from "node:assert/strict";
import { buildShipmentEligibilityRequest } from "../lib/shipment/quotation-readiness.mjs";

test("maps Address-to-PUDO collection to an explicit operational collection PUDO without changing the customer endpoint", () => {
  const result = buildShipmentEligibilityRequest({
    serviceType: "door_to_pudo",
    serviceCode: "standard",
    origin: { type: "address", addressId: "address-1", operationalPudoLocationId: "collection-pudo" },
    destination: { type: "pudo", pudoLocationId: "destination-pudo" },
  });
  assert.equal(result.reason, null);
  assert.deepEqual(result.request, {
    serviceCode: "standard",
    originType: "pudo",
    destinationType: "pudo",
    originPudoLocationId: "collection-pudo",
    destinationPudoLocationId: "destination-pudo",
  });
});

test("keeps address eligibility blocked until an explicit operational PUDO mapping exists", () => {
  const result = buildShipmentEligibilityRequest({
    serviceType: "door_to_pudo",
    serviceCode: "standard",
    origin: { type: "address", addressId: "address-1" },
    destination: { type: "pudo", pudoLocationId: "destination-pudo" },
  });
  assert.equal(result.request, null);
  assert.match(result.reason, /operational collection PUDO mapping/);
});

test("does not treat an address endpoint as a PUDO merely because it has a saved address ID", () => {
  const result = buildShipmentEligibilityRequest({
    serviceType: "door_to_pudo",
    serviceCode: "standard",
    origin: { type: "address", addressId: "address-1", geo: { latitude: 6.5, longitude: 3.35 } },
    destination: { type: "pudo", pudoLocationId: "destination-pudo" },
  });
  assert.equal(result.request, null);
  assert.match(result.reason, /operational collection PUDO mapping/);
});
