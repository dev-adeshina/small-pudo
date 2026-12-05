import test from "node:test";
import assert from "node:assert/strict";
import { isValidPublicShipmentReference, projectPublicShipmentPreview } from "../lib/shipment/public-tracking.mjs";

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
