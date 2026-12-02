/**
 * Pure parcel timeline contracts for M6.5/M6.6.
 * Timeline events are append-only. Assignment is never a custody transition.
 */
export const PARCEL_ACTIVITY_TYPES = Object.freeze([
  "worker_assigned",
  "inspection_recorded",
  "intake_accepted",
  "intake_refused",
  "intake_held",
  "intake_resolution_recorded",
  "driver_assigned",
  "custody_transferred_to_driver",
  "destination_received",
]);

const PHYSICAL = new Set([
  "inspection_recorded",
  "intake_accepted",
  "intake_refused",
  "intake_held",
  "custody_transferred_to_driver",
  "destination_received",
]);

function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function validateParcelActivity(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, reason: "A parcel activity record is required." };
  }
  if (!PARCEL_ACTIVITY_TYPES.includes(input.activityType)) {
    return { valid: false, reason: "Select a supported parcel activity." };
  }
  for (const field of ["shipmentId", "parcelId", "locationId", "workerId"]) {
    if (!text(input[field])) return { valid: false, reason: `${field} is required.` };
  }
  if (PHYSICAL.has(input.activityType) &&
      (!Array.isArray(input.photoEvidenceIds) || input.photoEvidenceIds.length === 0 ||
       input.photoEvidenceIds.some(value => !text(value)))) {
    return { valid: false, reason: "At least one parcel photograph is required for this physical-handling activity." };
  }
  if (input.activityType === "inspection_recorded") {
    const measurements = input.measurements ?? {};
    if (!positive(measurements.weight) || !positive(measurements.length) ||
        !positive(measurements.width) || !positive(measurements.height)) {
      return { valid: false, reason: "Actual weight, length, width and height must all be greater than zero." };
    }
    if (!["kg", "g"].includes(measurements.weightUnit) ||
        !["cm", "m"].includes(measurements.dimensionUnit)) {
      return { valid: false, reason: "Select supported measurement units." };
    }
    if (!["good", "damaged", "opened", "tampered"].includes(input.condition)) {
      return { valid: false, reason: "Record the parcel's physical condition." };
    }
    if (!["intact", "damaged", "repacked"].includes(input.packagingCondition)) {
      return { valid: false, reason: "Record the packaging condition." };
    }
    if (!["passed", "failed", "held"].includes(input.inspectionResult)) {
      return { valid: false, reason: "Select an inspection result." };
    }
    const discrepancy = input.contentsMatch !== true || input.visibleDamage === true ||
      input.condition !== "good" || input.packagingCondition !== "intact";
    if (input.inspectionResult === "passed" && discrepancy) {
      return { valid: false, reason: "A parcel with a contents, condition or packaging discrepancy cannot pass inspection. Mark it held or failed." };
    }
    if (input.contentsMatch !== true && !text(input.discrepancy)) {
      return { valid: false, reason: "Explain why the parcel contents do not match the declaration." };
    }
    if ((input.visibleDamage === true || input.condition !== "good" || input.packagingCondition !== "intact") && !text(input.discrepancy)) {
      return { valid: false, reason: "Describe the observed parcel or packaging discrepancy." };
    }
  }
  if (["intake_refused", "intake_held", "intake_resolution_recorded"].includes(input.activityType) && !text(input.reason)) {
    return { valid: false, reason: "A reason is required for an intake refusal, hold or resolution." };
  }
  if (["driver_assigned", "custody_transferred_to_driver"].includes(input.activityType)) {
    if (!text(input.driverWorkerId)) {
      return { valid: false, reason: "Select a registered driver for this parcel." };
    }
  }
  if (input.activityType === "custody_transferred_to_driver") {
    if (input.driverWorkerId === input.workerId) {
      return { valid: false, reason: "The assigned driver and recording worker must be different personnel." };
    }
    if (input.receiverAcknowledged !== true) {
      return { valid: false, reason: "The receiving driver must acknowledge the physical handover." };
    }
  }
  if (input.activityType === "destination_received") {
    if (input.receiverAcknowledged !== true) {
      return { valid: false, reason: "The receiving destination worker must acknowledge receipt." };
    }
  }
  return { valid: true, reason: null };
}

export function custodyTransition(activityType, currentCustodian, context = {}) {
  if (activityType === "intake_accepted") {
    if (!["none", "origin_local_transport"].includes(currentCustodian)) {
      throw new Error("Parcel must be awaiting origin intake or held by its assigned origin collection worker.");
    }
    return "origin_pudo";
  }
  if (activityType === "custody_transferred_to_driver") {
    if (currentCustodian !== "origin_pudo") throw new Error("Only a parcel held by the origin PUDO can be handed to a driver.");
    return "driver";
  }
  if (activityType === "destination_received") {
    if (currentCustodian !== "driver") throw new Error("The parcel must be in the assigned driver's custody before destination receipt.");
    if (!text(context.assignedDriverWorkerId) ||
        context.currentCustodianWorkerId !== context.assignedDriverWorkerId) {
      throw new Error("Only the driver assigned to this parcel may hand it over at the destination PUDO.");
    }
    return "destination_pudo";
  }
  return currentCustodian ?? "none";
}

export function isPhysicalParcelActivity(activityType) {
  return PHYSICAL.has(activityType);
}


/** Only the currently assigned, location-scoped worker may record the next activity. */
export function isAssignedParcelWorker(parcel, workerId, locationId) {
  return Boolean(
    parcel && typeof parcel === "object" &&
    parcel.assignedWorkerId === workerId &&
    parcel.assignedWorkerLocationId === locationId
  );
}
