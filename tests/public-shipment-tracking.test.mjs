import test from "node:test";
import assert from "node:assert/strict";
import { isValidPublicShipmentReference, projectPublicShipmentPreview, projectPublicShipmentJourney } from "../lib/shipment/public-tracking.mjs";

const reference = "VLY-20261203-AXJR4A";

test("accepts generated VeriLyft shipment references and rejects malformed input", () => {
  assert.equal(isValidPublicShipmentReference(reference), true);
  assert.equal(isValidPublicShipmentReference("VLY-20261203-AXJR4I"), false);
  assert.equal(isValidPublicShipmentReference("shipment_ca5b242f"), false);
  assert.equal(isValidPublicShipmentReference(""), false);
});

test("projects only the latest allowlisted customer-visible progress label", () => {
  const preview = projectPublicShipmentPreview({
    shipment: { shipmentReference: reference, submittedAt: "2026-12-03T05:00:00.000Z", sender: { email: "private@example.com" } },
    events: [
      { eventType: "shipment_submitted", occurredAt: "2026-12-03T05:00:00.000Z", visibility: ["customer", "recipient"] },
      { eventType: "custody_handover_recorded", occurredAt: "2026-12-03T06:00:00.000Z", visibility: ["customer", "sender", "recipient"] },
      { eventType: "worker_assigned", occurredAt: "2026-12-03T07:00:00.000Z", visibility: ["pudo", "admin"], summary: "Private worker assignment" },
    ],
  });
  assert.deepEqual(preview, {
    shipmentReference: reference,
    latestUpdate: "Shipment movement updated",
    lastUpdatedAt: "2026-12-03T06:00:00.000Z",
  });
  assert.equal(JSON.stringify(preview).includes("private@example.com"), false);
  assert.equal(JSON.stringify(preview).includes("Private worker assignment"), false);
});

test("falls back to submission time when there are no public progress events", () => {
  assert.deepEqual(projectPublicShipmentPreview({
    shipment: { shipmentReference: reference, submittedAt: "2026-12-03T05:00:00.000Z" },
    events: [{ eventType: "worker_assigned", occurredAt: "2026-12-03T06:00:00.000Z", visibility: ["admin", "pudo"] }],
  }), {
    shipmentReference: reference,
    latestUpdate: "Shipment details received",
    lastUpdatedAt: "2026-12-03T05:00:00.000Z",
  });
});

test("does not project records without a valid shipment reference", () => {
  assert.equal(projectPublicShipmentPreview({ shipmentReference: "fake" }), null);
});


test("public recipient journey returns only safe milestones and location context", () => {
  const journey = projectPublicShipmentJourney({
    shipment: {
      shipmentReference: reference,
      sender: { email: "private@example.com", phone: "08000000000" },
      recipient: { email: "recipient@example.com", phone: "08111111111" },
      origin: { type: "pudo", locationName: "Origin PUDO", city: "Lagos", state: "Lagos", address: "private street" },
      destination: { type: "pudo", locationName: "Destination PUDO", city: "Ibadan", state: "Oyo", address: "private destination street" },
      serviceOptions: { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" },
    },
    events: [
      { eventId: "paid", eventType: "payment_verified_booking_confirmed", occurredAt: "2026-12-03T05:00:00.000Z", visibility: ["recipient"] },
      { eventId: "pickup", eventType: "custody_handover_recorded", handoverType: "provider_pickup", occurredAt: "2026-12-03T06:00:00.000Z", visibility: ["recipient"], summary: "worker secret", workerId: "private-worker" },
      { eventId: "internal", eventType: "worker_assigned", occurredAt: "2026-12-03T06:30:00.000Z", visibility: ["pudo", "admin"], summary: "internal" },
      { eventId: "sender-only", eventType: "intake_accepted", occurredAt: "2026-12-03T05:30:00.000Z", visibility: ["sender"] },
    ],
  });

  assert.equal(journey.shipmentReference, reference);
  assert.equal(journey.milestones.find(item => item.id === "confirmed").status, "completed");
  assert.equal(journey.milestones.find(item => item.id === "provider_pickup").status, "completed");
  assert.equal(journey.milestones.find(item => item.id === "in_transit").status, "current");
  const serialized = JSON.stringify(journey);
  for (const privateValue of ["private@example.com", "08111111111", "private street", "worker secret", "private-worker", "sender-only"]) {
    assert.equal(serialized.includes(privateValue), false);
  }
  assert.equal(serialized.includes("Origin PUDO, Lagos, Lagos"), true);
});

test("public recipient journey rejects malformed shipment references", () => {
  assert.equal(projectPublicShipmentJourney({ shipment: { shipmentReference: "not-a-reference" } }), null);
});
