/**
 * Public landing-page tracking preview.
 *
 * This deliberately exposes a tiny projection only. Full shipment tracking
 * remains behind the verified customer account APIs.
 */
/** @type {Readonly<Record<string, string>>} */
const PUBLIC_EVENT_LABELS = Object.freeze({
  shipment_submitted: "Shipment details received",
  payment_verified_booking_confirmed: "Booking confirmed",
  intake_accepted: "Accepted at origin PUDO",
  intake_held: "Shipment awaiting review",
  intake_refused: "Intake could not be completed",
  intake_resolution_recorded: "Intake review updated",
  pudo_arrival_recorded: "Arrived at a PUDO",
  custody_handover_recorded: "Shipment movement updated",
  destination_inspection_recorded: "Destination inspection completed",
});

export function isValidPublicShipmentReference(value) {
  return typeof value === "string" &&
    /^VLY-\d{8}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/i.test(value.trim());
}

/**
 * @param {{ shipment: Record<string, unknown> | null | undefined, events?: Array<Record<string, unknown>> }} input
 */
export function projectPublicShipmentPreview({ shipment, events = [] }) {
  if (!shipment || typeof shipment !== "object") return null;
  const reference = typeof shipment.shipmentReference === "string" ? shipment.shipmentReference : "";
  if (!isValidPublicShipmentReference(reference)) return null;

  const latest = (Array.isArray(events) ? events : [])
    .filter(event =>
      event && typeof event === "object" &&
      typeof event.eventType === "string" && Object.hasOwn(PUBLIC_EVENT_LABELS, event.eventType) &&
      Array.isArray(event.visibility) &&
      ["customer", "sender", "recipient"].some(role => event.visibility.includes(role)) &&
      typeof event.occurredAt === "string" && !Number.isNaN(Date.parse(event.occurredAt))
    )
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0];

  const fallbackDate = typeof shipment.submittedAt === "string" ? shipment.submittedAt :
    typeof shipment.createdAt === "string" ? shipment.createdAt : null;

  return Object.freeze({
    shipmentReference: reference,
    latestUpdate: latest ? PUBLIC_EVENT_LABELS[latest.eventType] : "Shipment details received",
    lastUpdatedAt: latest?.occurredAt ?? fallbackDate,
  });
}
