/**
 * Allowlist the operational shipment events that may appear in the
 * authenticated booking customer's tracking timeline. Internal assignment,
 * worker, measurement and evidence details remain PUDO/Admin-only.
 */
const CUSTOMER_PROGRESS_EVENTS = new Set([
  "intake_accepted",
  "intake_held",
  "intake_refused",
  "intake_resolution_recorded",
  "pudo_arrival_recorded",
  "custody_handover_recorded",
  "destination_inspection_recorded",
]);

export function shipmentEventVisibility(eventType, baseVisibility = ["pudo", "admin"]) {
  if (!Array.isArray(baseVisibility) || baseVisibility.some(value => typeof value !== "string")) {
    throw new TypeError("A valid base event visibility list is required.");
  }
  const visibility = [...new Set(baseVisibility)];
  if (CUSTOMER_PROGRESS_EVENTS.has(eventType) && !visibility.includes("customer")) {
    visibility.push("customer");
  }
  return Object.freeze(visibility);
}

export function isCustomerProgressEvent(eventType) {
  return CUSTOMER_PROGRESS_EVENTS.has(eventType);
}
