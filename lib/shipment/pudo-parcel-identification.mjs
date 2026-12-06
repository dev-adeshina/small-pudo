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
  const originPudoId = shipment.origin?.type === "pudo"
    ? shipment.origin?.pudoLocationId
    : shipment.origin?.operationalPudoLocationId;
  if (typeof originPudoId !== "string" || originPudoId !== locationId) {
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


/** Each parcel in an incoming identification must have its own fresh photo set. */
export function validateIdentificationPhotoMap(parcelIds, evidenceByParcel) {
  if (!Array.isArray(parcelIds) || parcelIds.length === 0 ||
      !evidenceByParcel || typeof evidenceByParcel !== "object" || Array.isArray(evidenceByParcel)) {
    return { valid: false, reason: "A photograph set is required for every parcel." };
  }
  const expected = parcelIds.map(String).sort();
  const supplied = Object.keys(evidenceByParcel).sort();
  if (expected.join("|") !== supplied.join("|")) {
    return { valid: false, reason: "Upload parcel photographs for every parcel before recording identification." };
  }
  const allIds = [];
  for (const parcelId of expected) {
    const ids = evidenceByParcel[parcelId];
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8 ||
        ids.some(id => typeof id !== "string" || !id.trim()) ||
        new Set(ids).size !== ids.length) {
      return { valid: false, reason: "Each parcel requires between one and eight unique photographs." };
    }
    allIds.push(...ids);
  }
  if (new Set(allIds).size !== allIds.length) {
    return { valid: false, reason: "A photograph cannot be reused for multiple parcels." };
  }
  return { valid: true, reason: null, evidenceIds: allIds };
}
