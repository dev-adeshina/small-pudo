/**
 * Allowlist the operational shipment events that may appear in party tracking.
 * Internal assignments, worker identities, measurement details and evidence
 * references remain PUDO/Admin-only.
 */
const PARTY_TRACKING_HANDOVERS = new Set([
  "origin_collection", "origin_collection_arrived", "origin_dispatch",
  "provider_pickup", "provider_received_from_origin_dispatch", "provider_delivery",
  "destination_collection", "destination_collection_received", "destination_inspection_recorded",
  "destination_delivery", "recipient_delivery", "recipient_collection",
]);

const PARTY_PROGRESS_EVENTS = new Set([
  "shipment_submitted",
  "payment_verified_booking_confirmed",
  "intake_accepted",
  "intake_held",
  "intake_refused",
  "intake_resolution_recorded",
  "pudo_arrival_recorded",
  "custody_handover_recorded",
  "destination_inspection_recorded",
]);

function normalizedEmail(value) {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
}

export function shipmentEventVisibility(eventType, baseVisibility = ["pudo", "admin"]) {
  if (!Array.isArray(baseVisibility) || baseVisibility.some(value => typeof value !== "string")) {
    throw new TypeError("A valid base event visibility list is required.");
  }
  const visibility = [...new Set(baseVisibility)];
  if (PARTY_PROGRESS_EVENTS.has(eventType)) {
    for (const role of ["customer", "sender", "recipient"]) {
      if (!visibility.includes(role)) visibility.push(role);
    }
  }
  return Object.freeze(visibility);
}

export function isCustomerProgressEvent(eventType) {
  return PARTY_PROGRESS_EVENTS.has(eventType);
}

/**
 * Party tracking requires an authenticated, verified account. A sender or
 * recipient relationship is established only by an exact match to that
 * account's verified email address; a payer relationship alone grants none.
 */
export function resolveShipmentTrackingAccess({ shipment, userId, verifiedEmail }) {
  if (!shipment || typeof shipment !== "object" || !userId) return Object.freeze([]);
  const roles = [];
  if (shipment.customerId === userId) roles.push("booking_customer");
  const email = normalizedEmail(verifiedEmail);
  if (email) {
    if (normalizedEmail(shipment.sender?.email) === email) roles.push("sender");
    if (normalizedEmail(shipment.recipient?.email) === email) roles.push("recipient");
  }
  return Object.freeze(roles);
}

export function canViewShipmentTrackingEvent(event, accessRoles) {
  if (!event || !Array.isArray(event.visibility) || !Array.isArray(accessRoles)) return false;
  if (accessRoles.includes("booking_customer")) return event.visibility.includes("customer");
  return accessRoles.some(role => ["sender", "recipient"].includes(role) && event.visibility.includes(role));
}

export function projectShipmentTrackingEvent(event, accessRoles) {
  if (!canViewShipmentTrackingEvent(event, accessRoles)) return null;
  if (typeof event.eventType !== "string" || typeof event.summary !== "string" ||
      typeof event.occurredAt !== "string") return null;
  return Object.freeze({
    eventId: typeof event.eventId === "string" ? event.eventId : "",
    eventType: event.eventType,
    occurredAt: event.occurredAt,
    summary: event.summary,
    ...(typeof event.handoverType === "string" && PARTY_TRACKING_HANDOVERS.has(event.handoverType)
      ? { handoverType: event.handoverType }
      : {}),
  });
}
