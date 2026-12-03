import { projectShipmentMilestones } from "./shipment-milestones.mjs";

/**
 * Public landing-page tracking preview.
 *
 * The public recipient view exposes only milestone labels, timestamps and
 * broad location labels. Private shipment and party details remain protected.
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


const PUBLIC_RECIPIENT_HANDOVERS = new Set([
  "origin_collection", "origin_collection_arrived", "origin_dispatch",
  "provider_pickup", "provider_received_from_origin_dispatch", "provider_delivery",
  "destination_collection", "destination_collection_received",
  "destination_delivery", "recipient_delivery", "recipient_collection",
]);

const PUBLIC_RECIPIENT_EVENTS = new Set([
  "payment_verified_booking_confirmed", "intake_accepted", "intake_held",
  "intake_refused", "intake_resolution_recorded", "pudo_arrival_recorded",
  "custody_handover_recorded", "destination_inspection_recorded",
]);

/**
 * Public tracking is a narrow recipient view. A reference grants access only
 * to milestone labels, timestamps and broad operational location labels.
 * @param {{ shipment: Record<string, any>, events?: Array<Record<string, any>> }} input
 */
export function projectPublicShipmentJourney({ shipment, events = [] }) {
  if (!shipment || typeof shipment !== "object" ||
      !isValidPublicShipmentReference(shipment.shipmentReference)) return null;

  const recipientEvents = (Array.isArray(events) ? events : [])
    .filter(event =>
      event && PUBLIC_RECIPIENT_EVENTS.has(event.eventType) &&
      Array.isArray(event.visibility) && event.visibility.includes("recipient") &&
      typeof event.occurredAt === "string" && !Number.isNaN(Date.parse(event.occurredAt))
    )
    .map(event => ({
      eventId: typeof event.eventId === "string" ? event.eventId : "",
      eventType: event.eventType,
      occurredAt: event.occurredAt,
      ...(event.eventType === "custody_handover_recorded" &&
          PUBLIC_RECIPIENT_HANDOVERS.has(event.handoverType)
        ? { handoverType: event.handoverType }
        : {}),
    }));

  const safeEndpoint = endpoint => ({
    type: endpoint?.type === "address" ? "address" : "pudo",
    ...(typeof endpoint?.type === "string" && endpoint.type === "pudo" &&
        typeof endpoint.locationName === "string" ? { locationName: endpoint.locationName } : {}),
    ...(typeof endpoint?.city === "string" ? { city: endpoint.city } : {}),
    ...(typeof endpoint?.state === "string" ? { state: endpoint.state } : {}),
  });

  const safeShipment = {
    origin: safeEndpoint(shipment.origin),
    destination: safeEndpoint(shipment.destination),
    serviceOptions: {
      originProviderHandover: shipment.serviceOptions?.originProviderHandover,
      destinationProviderHandover: shipment.serviceOptions?.destinationProviderHandover,
    },
  };

  const milestones = projectShipmentMilestones({ shipment: safeShipment, events: recipientEvents });
  return Object.freeze({
    shipmentReference: shipment.shipmentReference,
    milestones,
  });
}
