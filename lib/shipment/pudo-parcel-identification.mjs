/**
 * Readiness rules for matching a booked parcel to its origin PUDO.
 * Identification is not physical intake, custody acceptance or dispatch.
 */
export function evaluateIncomingPudoShipment(shipment, locationId) {
  if (!shipment || typeof shipment !== "object") {
    return { eligible: false, status: 404, reason: "The shipment no longer exists." };
  }
  if (shipment.status !== "Confirmed" || shipment.paymentStatus !== "successful" || !shipment.bookingConfirmedAt) {
    return {
      eligible: false,
      status: 409,
      reason: "Only confirmed, successfully paid shipments can be identified for PUDO intake.",
    };
  }
  if (shipment.origin?.type !== "pudo" || shipment.origin?.pudoLocationId !== locationId) {
    return {
      eligible: false,
      status: 403,
      reason: "This shipment is not booked for handover at the selected origin PUDO location.",
    };
  }
  return { eligible: true, status: 200, reason: null };
}

export function parcelReferenceMatches(parcel, reference, shipmentId) {
  return Boolean(
    parcel &&
    typeof parcel === "object" &&
    parcel.shipmentId === shipmentId &&
    parcel.parcelReference === reference
  );
}
