const EVENT_HANDOVERS = new Set([
  "origin_collection", "origin_collection_arrived", "origin_dispatch",
  "provider_pickup", "provider_received_from_origin_dispatch", "provider_delivery",
  "destination_collection", "destination_collection_received", "destination_inspection_recorded",
  "destination_delivery", "recipient_delivery", "recipient_collection",
]);

const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

function matching(events, predicate) {
  return events.filter(predicate).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))[0] ?? null;
}

/**
 * Translate approved operational events into a customer journey. The helper
 * never treats assignment or dispatch planning as proof of custody.
 * @param {{ shipment: Record<string, any>, events?: Array<{ eventId?: string, eventType: string, handoverType?: string | null, occurredAt: string, summary?: string, [key: string]: any }> }} input
 */
export function projectShipmentMilestones({ shipment, events = [] }) {
  const originEndpoint = shipment?.origin ?? {};
  const destinationEndpoint = shipment?.destination ?? {};
  const origin = originEndpoint.type ?? "";
  const destination = destinationEndpoint.type ?? "";
  const labelLocation = (endpoint, fallback) => {
    const parts = endpoint.type === "pudo"
      ? [endpoint.locationName ?? "PUDO location", endpoint.city, endpoint.state]
      : [endpoint.city, endpoint.state];
    return parts.filter(value => typeof value === "string" && value.trim()).join(", ") || fallback;
  };
  const originPlace = labelLocation(originEndpoint, origin === "address" ? "Sender's address" : "Origin PUDO");
  const destinationPlace = labelLocation(destinationEndpoint, destination === "address" ? "Recipient's address" : "Destination PUDO");
  const options = shipment?.serviceOptions ?? {};
  const originHandover = options.originProviderHandover ?? "provider_pickup";
  const destinationHandover = options.destinationProviderHandover ?? "provider_delivery";
  const visibleEvents = events.filter(event => timestamp(event?.occurredAt));
  const event = (type, handover) => matching(visibleEvents, item =>
    item.eventType === type && (!handover || item.handoverType === handover));
  const handover = type => event("custody_handover_recorded", type);
  const add = (id, title, description, completedBy, extra = {}) => {
    const source = completedBy ?? null;
    milestones.push({
      id, title, description,
      status: extra.attention ? "attention" : source ? "completed" : "upcoming",
      occurredAt: source?.occurredAt ?? null,
      location: extra.location ?? null,
      sourceEventId: source?.eventId ?? null,
      ...extra,
    });
  };

  const milestones = [];
  const submitted = event("shipment_submitted");
  add("submitted", "Shipment details received", "Your shipment details have been received.", submitted);
  const confirmed = event("payment_verified_booking_confirmed");
  add("confirmed", "Shipment confirmed", "Your booking and payment have been confirmed.", confirmed);

  if (origin === "address") {
    const collected = handover("origin_collection");
    add("origin_collection", "Collected from sender", "The parcel has been collected from the sender's address.", collected, { location: originPlace });
    const arrived = event("pudo_arrival_recorded");
    add("origin_arrival", "Arrived at origin PUDO", "The parcel has arrived at the origin PUDO for intake.", arrived, { location: originPlace });
  }

  const intakeAccepted = event("intake_accepted");
  const intakeIssue = matching(visibleEvents, item =>
    ["intake_held", "intake_refused"].includes(item.eventType));
  const intakeResolved = event("intake_resolution_recorded");
  if (intakeIssue && (!intakeResolved || Date.parse(intakeIssue.occurredAt) > Date.parse(intakeResolved.occurredAt)) &&
      (!intakeAccepted || Date.parse(intakeIssue.occurredAt) > Date.parse(intakeAccepted.occurredAt))) {
    add("intake_attention", "Origin PUDO intake needs attention",
      intakeIssue.eventType === "intake_held" ? "The PUDO has placed the parcel on hold." : "The PUDO could not accept the parcel.",
      intakeIssue, { attention: true, location: originPlace });
  } else {
    if (intakeResolved) add("intake_resolved", "Intake issue resolved", "The origin PUDO has recorded a resolution.", intakeResolved);
    add("origin_intake", "Accepted at origin PUDO", "The parcel has passed intake and entered origin PUDO custody.", intakeAccepted, { location: originPlace });
  }

  if (originHandover === "pudo_dispatch") {
    add("origin_dispatch", "Dispatched to transport provider", "The origin PUDO has handed the parcel to its local transport for the provider station.", handover("origin_dispatch"), { location: originPlace });
    add("provider_received", "Received by transport provider", "The independent transport provider has physically received the parcel.", handover("provider_received_from_origin_dispatch"), { location: "Transport provider station" });
  } else {
    add("provider_pickup", "Handed over to transport provider", "The transport provider has physically collected the parcel from the origin PUDO.", handover("provider_pickup"), { location: originPlace });
  }

  const providerStart = originHandover === "pudo_dispatch"
    ? handover("provider_received_from_origin_dispatch")
    : handover("provider_pickup");
  const destinationArrival = destinationHandover === "pudo_collection"
    ? handover("destination_collection")
    : handover("provider_delivery");
  const transitComplete = Boolean(providerStart && destinationArrival);
  const transitStarted = Boolean(providerStart);
  milestones.push({
    id: "in_transit",
    title: "In transit",
    description: transitComplete
      ? "The intercity journey to the destination has been completed."
      : "The parcel is with the transport provider on its intercity journey.",
    status: transitComplete ? "completed" : transitStarted ? "current" : "upcoming",
    occurredAt: providerStart?.occurredAt ?? null,
    location: null,
    sourceEventId: providerStart?.eventId ?? null,
  });

  if (destinationHandover === "pudo_collection") {
    add("destination_station_collection", "Collected from provider station", "The destination PUDO's local transport has collected the parcel from the provider station.", handover("destination_collection"), { location: "Transport provider station" });
    add("destination_pudo", "Received at destination PUDO", "The parcel has been physically received at the destination PUDO.", handover("destination_collection_received"), { location: destinationPlace });
  } else {
    add("destination_pudo", "Received at destination PUDO", "The transport provider has delivered the parcel to the destination PUDO.", handover("provider_delivery"), { location: destinationPlace });
  }

  const inspected = event("destination_inspection_recorded");
  add("destination_inspection", "Destination inspection completed", "The destination PUDO has recorded its parcel inspection.", inspected, { location: destinationPlace });

  if (destination === "address") {
    add("out_for_delivery", "Out for delivery", "The parcel has left the destination PUDO for the recipient.", handover("destination_delivery"), { location: destinationPlace });
    add("recipient_delivery", "Delivered to recipient", "The recipient has acknowledged receipt of the parcel.", handover("recipient_delivery"), { location: destinationPlace });
  } else {
    const readyAt = inspected;
    const recipientCollected = handover("recipient_collection");
    milestones.push({
      id: "ready_for_collection",
      title: "Ready for collection",
      description: "The parcel is at the destination PUDO and available for recipient collection.",
      status: recipientCollected ? "completed" : readyAt ? "current" : "upcoming",
      occurredAt: readyAt?.occurredAt ?? null,
      location: destinationPlace,
      sourceEventId: readyAt?.eventId ?? null,
    });
    add("recipient_collection", "Collected by recipient", "The recipient has acknowledged collection of the parcel.", recipientCollected, { location: destinationPlace });
  }

  const firstOpen = milestones.findIndex(item => item.status === "upcoming");
  if (firstOpen >= 0 && !milestones.some(item => item.status === "attention" || item.status === "current")) {
    milestones[firstOpen].status = "current";
  }
  return Object.freeze(milestones.map(item => Object.freeze(item)));
}

export function isSupportedTrackingHandover(value) {
  return EVENT_HANDOVERS.has(value);
}
