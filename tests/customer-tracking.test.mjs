import test from "node:test";
import assert from "node:assert/strict";

import { isCustomerProgressEvent, shipmentEventVisibility } from "../lib/shipment/customer-tracking.mjs";

test("physical intake decisions are visible in customer tracking", () => {
  for (const eventType of ["intake_accepted", "intake_held", "intake_refused", "intake_resolution_recorded"]) {
    assert.equal(isCustomerProgressEvent(eventType), true);
    assert.deepEqual(shipmentEventVisibility(eventType), ["pudo", "admin", "customer"]);
  }
});

test("physical movement progress is visible without exposing internal assignment events", () => {
  for (const eventType of ["pudo_arrival_recorded", "custody_handover_recorded", "destination_inspection_recorded"]) {
    assert.equal(shipmentEventVisibility(eventType).includes("customer"), true);
  }
  for (const eventType of ["movement_worker_assigned", "inspection_recorded", "worker_assigned"]) {
    assert.equal(isCustomerProgressEvent(eventType), false);
    assert.deepEqual(shipmentEventVisibility(eventType), ["pudo", "admin"]);
  }
});

test("visibility is deduplicated and does not mutate its input", () => {
  const base = ["pudo", "admin", "pudo"];
  const result = shipmentEventVisibility("intake_accepted", base);
  assert.deepEqual(result, ["pudo", "admin", "customer"]);
  assert.deepEqual(base, ["pudo", "admin", "pudo"]);
  assert.equal(Object.isFrozen(result), true);
});

test("invalid base visibility is rejected", () => {
  assert.throws(() => shipmentEventVisibility("intake_accepted", "customer"), /visibility list/);
});
