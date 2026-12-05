import test from "node:test";
import assert from "node:assert/strict";

import {
  canViewShipmentTrackingEvent,
  isCustomerProgressEvent,
  projectShipmentTrackingEvent,
  resolveShipmentTrackingAccess,
  shipmentEventVisibility,
} from "../lib/shipment/customer-tracking.mjs";

test("physical intake decisions are visible to booking customer, sender and recipient", () => {
  for (const eventType of ["intake_accepted", "intake_held", "intake_refused", "intake_resolution_recorded"]) {
    assert.equal(isCustomerProgressEvent(eventType), true);
    assert.deepEqual(shipmentEventVisibility(eventType), ["pudo", "admin", "customer", "sender", "recipient"]);
  }
});

test("physical movement progress is visible without exposing internal assignment events", () => {
  for (const eventType of ["pudo_arrival_recorded", "custody_handover_recorded", "destination_inspection_recorded"]) {
    assert.equal(shipmentEventVisibility(eventType).includes("customer"), true);
    assert.equal(shipmentEventVisibility(eventType).includes("sender"), true);
    assert.equal(shipmentEventVisibility(eventType).includes("recipient"), true);
  }
  for (const eventType of ["movement_worker_assigned", "inspection_recorded", "worker_assigned"]) {
    assert.equal(isCustomerProgressEvent(eventType), false);
    assert.deepEqual(shipmentEventVisibility(eventType), ["pudo", "admin"]);
  }
});

test("visibility is deduplicated and does not mutate its input", () => {
  const base = ["pudo", "admin", "pudo"];
  const result = shipmentEventVisibility("intake_accepted", base);
  assert.deepEqual(result, ["pudo", "admin", "customer", "sender", "recipient"]);
  assert.deepEqual(base, ["pudo", "admin", "pudo"]);
  assert.equal(Object.isFrozen(result), true);
});

test("only verified-email sender/recipient relationships grant party tracking", () => {
  const shipment = {
    customerId: "booking-user",
    sender: { email: "Sender@Example.com" },
    recipient: { email: "recipient@example.com" },
  };
  assert.deepEqual(resolveShipmentTrackingAccess({ shipment, userId: "booking-user", verifiedEmail: "other@example.com" }), ["booking_customer"]);
  assert.deepEqual(resolveShipmentTrackingAccess({ shipment, userId: "sender-user", verifiedEmail: "sender@example.com" }), ["sender"]);
  assert.deepEqual(resolveShipmentTrackingAccess({ shipment, userId: "recipient-user", verifiedEmail: "RECIPIENT@example.com" }), ["recipient"]);
  assert.deepEqual(resolveShipmentTrackingAccess({ shipment, userId: "payer-user", verifiedEmail: "payer@example.com" }), []);
  assert.deepEqual(resolveShipmentTrackingAccess({ shipment, userId: "sender-user", verifiedEmail: null }), []);
});

test("party event projection is allowlisted and strips internal event fields", () => {
  const event = {
    eventId: "event-1", eventType: "custody_handover_recorded",
    occurredAt: "2026-12-03T06:18:14.000Z", summary: "Parcel received at destination PUDO.",
    visibility: ["pudo", "admin", "sender", "recipient"],
    providerRepresentativeName: "Private operational field",
    photoEvidenceIds: ["private-photo-id"],
  };
  assert.equal(canViewShipmentTrackingEvent(event, ["recipient"]), true);
  assert.deepEqual(projectShipmentTrackingEvent(event, ["recipient"]), {
    eventId: "event-1", eventType: "custody_handover_recorded",
    occurredAt: "2026-12-03T06:18:14.000Z", summary: "Parcel received at destination PUDO.",
  });
  assert.equal(projectShipmentTrackingEvent(event, ["booking_customer"]), null);
});

test("invalid base visibility is rejected", () => {
  assert.throws(() => shipmentEventVisibility("intake_accepted", "customer"), /visibility list/);
});
