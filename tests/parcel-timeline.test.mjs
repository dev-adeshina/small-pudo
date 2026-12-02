import test from "node:test";
import assert from "node:assert/strict";
import { custodyTransition, isAssignedParcelWorker, validateParcelActivity } from "../lib/shipment/parcel-timeline.mjs";

const base = {
  shipmentId: "shipment-1",
  parcelId: "parcel-1",
  locationId: "pudo-1",
  workerId: "worker-1",
  photoEvidenceIds: ["evidence-1"],
};

test("inspection requires photos, actual dimensions, weight and condition", () => {
  const result = validateParcelActivity({
    ...base,
    activityType: "inspection_recorded",
    measurements: { weight: 2.4, weightUnit: "kg", length: 30, width: 20, height: 10, dimensionUnit: "cm" },
    condition: "good",
    packagingCondition: "intact",
    inspectionResult: "passed",
    contentsMatch: true,
    visibleDamage: false,
    discrepancy: "",
  });
  assert.equal(result.valid, true);
  assert.equal(validateParcelActivity({ ...base, activityType: "inspection_recorded", photoEvidenceIds: [] }).valid, false);
  assert.equal(validateParcelActivity({ ...base, activityType: "inspection_recorded", measurements: { weight: 1, weightUnit: "kg", length: 1, width: 1, height: 1, dimensionUnit: "cm" }, condition: "damaged", packagingCondition: "intact", inspectionResult: "passed", contentsMatch: true, visibleDamage: true, discrepancy: "Parcel damaged" }).valid, false);
});

test("physical intake decisions require photographs and refusal/hold reasons", () => {
  assert.equal(validateParcelActivity({ ...base, activityType: "intake_accepted" }).valid, true);
  assert.equal(validateParcelActivity({ ...base, activityType: "intake_refused" }).valid, false);
  assert.equal(validateParcelActivity({ ...base, activityType: "intake_held", reason: "Packaging discrepancy" }).valid, true);
  assert.equal(validateParcelActivity({ ...base, activityType: "intake_resolution_recorded", reason: "Admin confirmed corrected packaging" }).valid, true);
});

test("dispatch assignment does not require photos or transfer custody", () => {
  assert.equal(validateParcelActivity({ ...base, activityType: "driver_assigned", driverWorkerId: "driver-2", photoEvidenceIds: [] }).valid, true);
  assert.equal(custodyTransition("driver_assigned", "origin_pudo"), "origin_pudo");
});

test("custody moves only on accepted intake, acknowledged driver handover and destination receipt", () => {
  assert.equal(custodyTransition("intake_accepted", "none"), "origin_pudo");
  assert.equal(custodyTransition("intake_accepted", "origin_local_transport"), "origin_pudo");
  assert.throws(() => custodyTransition("intake_accepted", "intercity_transport_provider"));
  assert.equal(custodyTransition("custody_transferred_to_driver", "origin_pudo"), "driver");
  assert.equal(custodyTransition("destination_received", "driver", {
    assignedDriverWorkerId: "driver-2",
    currentCustodianWorkerId: "driver-2",
  }), "destination_pudo");
  assert.throws(() => custodyTransition("destination_received", "driver", {
    assignedDriverWorkerId: "driver-2",
    currentCustodianWorkerId: "driver-3",
  }));
  assert.throws(() => custodyTransition("destination_received", "origin_pudo"));
  assert.equal(validateParcelActivity({
    ...base, activityType: "custody_transferred_to_driver",
    driverWorkerId: "driver-2", receiverAcknowledged: true,
  }).valid, true);
});

test("a registered worker can be assigned to a parcel as a non-custody timeline event", () => {
  assert.equal(validateParcelActivity({ ...base, activityType: "worker_assigned", photoEvidenceIds: [] }).valid, true);
  assert.equal(custodyTransition("worker_assigned", "none"), "none");
});


test("parcel activities require the worker explicitly assigned at that PUDO", () => {
  const parcel = { assignedWorkerId: "worker-1", assignedWorkerLocationId: "pudo-1" };
  assert.equal(isAssignedParcelWorker(parcel, "worker-1", "pudo-1"), true);
  assert.equal(isAssignedParcelWorker(parcel, "worker-2", "pudo-1"), false);
  assert.equal(isAssignedParcelWorker(parcel, "worker-1", "pudo-2"), false);
});
