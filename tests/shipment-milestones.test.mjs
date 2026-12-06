import test from "node:test";
import assert from "node:assert/strict";
import { projectShipmentMilestones } from "../lib/shipment/shipment-milestones.mjs";

const at = (eventType, handoverType, occurredAt) => ({
  eventId: eventType + (handoverType ? ":" + handoverType : ""),
  eventType, handoverType, occurredAt,
});

test("PUDO to PUDO provider pickup journey uses confirmed physical milestones", () => {
  const milestones = projectShipmentMilestones({
    shipment: { serviceType: "pudo_to_pudo", origin: { type: "pudo" }, destination: { type: "pudo" } },
    events: [
      at("shipment_submitted", null, "2026-12-01T07:30:00.000Z"),
      at("payment_verified_booking_confirmed", null, "2026-12-01T08:00:00.000Z"),
      at("intake_accepted", null, "2026-12-01T09:00:00.000Z"),
      at("custody_handover_recorded", "provider_pickup", "2026-12-01T10:00:00.000Z"),
      at("custody_handover_recorded", "provider_delivery", "2026-12-02T08:00:00.000Z"),
      at("destination_inspection_recorded", "destination_inspection_recorded", "2026-12-02T09:00:00.000Z"),
    ],
  });
  assert.deepEqual(milestones.map(item => item.id), [
    "submitted", "confirmed", "origin_intake", "provider_pickup", "in_transit",
    "destination_pudo", "destination_inspection", "ready_for_collection", "recipient_collection",
  ]);
  assert.equal(milestones.find(item => item.id === "in_transit").status, "completed");
  assert.equal(milestones.find(item => item.id === "ready_for_collection").status, "current");
  assert.equal(milestones.find(item => item.id === "recipient_collection").status, "upcoming");
});

test("PUDO dispatch journey does not claim provider handover until provider receipt", () => {
  const milestones = projectShipmentMilestones({
    shipment: {
      serviceType: "pudo_to_pudo", origin: { type: "pudo" }, destination: { type: "pudo" },
      serviceOptions: { originProviderHandover: "pudo_dispatch", destinationProviderHandover: "provider_delivery" },
    },
    events: [
      at("shipment_submitted", null, "2026-12-01T07:30:00.000Z"),
      at("payment_verified_booking_confirmed", null, "2026-12-01T08:00:00.000Z"),
      at("intake_accepted", null, "2026-12-01T09:00:00.000Z"),
      at("custody_handover_recorded", "origin_dispatch", "2026-12-01T10:00:00.000Z"),
    ],
  });
  assert.equal(milestones.find(item => item.id === "origin_dispatch").status, "completed");
  assert.equal(milestones.find(item => item.id === "provider_received").status, "current");
  assert.equal(milestones.find(item => item.id === "in_transit").status, "upcoming");
});

test("address to address journey includes local collection and final delivery", () => {
  const milestones = projectShipmentMilestones({
    shipment: {
      serviceType: "door_to_door", origin: { type: "address" }, destination: { type: "address" },
    },
    events: [
      at("payment_verified_booking_confirmed", null, "2026-12-01T08:00:00.000Z"),
      at("custody_handover_recorded", "origin_collection", "2026-12-01T08:30:00.000Z"),
      at("pudo_arrival_recorded", "origin_collection_arrived", "2026-12-01T09:00:00.000Z"),
      at("intake_accepted", null, "2026-12-01T09:30:00.000Z"),
      at("custody_handover_recorded", "provider_pickup", "2026-12-01T10:00:00.000Z"),
      at("custody_handover_recorded", "provider_delivery", "2026-12-02T08:00:00.000Z"),
      at("destination_inspection_recorded", "destination_inspection_recorded", "2026-12-02T08:30:00.000Z"),
      at("custody_handover_recorded", "destination_delivery", "2026-12-02T09:00:00.000Z"),
      at("custody_handover_recorded", "recipient_delivery", "2026-12-02T10:00:00.000Z"),
    ],
  });
  assert.ok(milestones.some(item => item.id === "origin_collection" && item.status === "completed"));
  assert.ok(milestones.some(item => item.id === "out_for_delivery" && item.status === "completed"));
  assert.equal(milestones.at(-1).id, "recipient_delivery");
  assert.equal(milestones.at(-1).status, "completed");
});

test("destination station collection is shown only when selected", () => {
  const milestones = projectShipmentMilestones({
    shipment: {
      serviceType: "pudo_to_pudo", origin: { type: "pudo" }, destination: { type: "pudo" },
      serviceOptions: { originProviderHandover: "provider_pickup", destinationProviderHandover: "pudo_collection" },
    },
  });
  assert.ok(milestones.some(item => item.id === "destination_station_collection"));
});

test("held or refused origin intake is shown as attention, not successful intake", () => {
  const milestones = projectShipmentMilestones({
    shipment: { serviceType: "pudo_to_pudo", origin: { type: "pudo" }, destination: { type: "pudo" } },
    events: [
      at("payment_verified_booking_confirmed", null, "2026-12-01T08:00:00.000Z"),
      at("intake_held", null, "2026-12-01T09:00:00.000Z"),
    ],
  });
  assert.equal(milestones.find(item => item.id === "intake_attention").status, "attention");
  assert.equal(milestones.some(item => item.id === "origin_intake"), false);
});
