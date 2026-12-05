/**
 * Pre-payment parcel inspection is a narrowly-scoped pricing prerequisite.
 * It is not incoming intake, custody acceptance, dispatch or booking confirmation.
 */
export function evaluatePrepaymentInspection(shipment, locationId, activityType = "inspection_recorded") {
  if (!shipment || typeof shipment !== "object") {
    return { eligible: false, status: 404, reason: "The shipment was not found." };
  }
  if (!["worker_assigned", "inspection_recorded"].includes(activityType)) {
    return { eligible: false, status: 409, reason: "Only worker assignment and physical inspection are permitted before payment." };
  }
  if (shipment.status !== "Under Review" ||
      shipment.quoteId ||
      shipment.acceptedQuoteRevisionId ||
      shipment.bookingConfirmedAt ||
      shipment.paymentStatus === "successful") {
    return { eligible: false, status: 409, reason: "Pre-payment inspection is available only while the shipment is awaiting quotation and has not been accepted or paid." };
  }
  const origin = shipment.origin;
  if (!origin || origin.type !== "pudo" || origin.pudoLocationId !== locationId) {
    return { eligible: false, status: 403, reason: "Pre-payment inspection is available only at the shipment's exact booked origin PUDO." };
  }
  return { eligible: true, status: 200, reason: null };
}
