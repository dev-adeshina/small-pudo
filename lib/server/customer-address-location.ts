import { searchOpenRouteServiceAddressCandidates } from "./openrouteservice-address-routing.mjs";

type CustomerAddressParts = {
  addressDescription: string;
  city: string;
  state: string;
  country: string;
};

export function customerAddressGeocodeQuery(address: CustomerAddressParts) {
  if (address.country.trim().toLowerCase() !== "nigeria") {
    throw new TypeError("Address geocoding currently supports Nigerian addresses only.");
  }
  return [address.addressDescription, address.city, address.state, "Nigeria"]
    .map((part) => part.trim()).filter(Boolean).join(", ");
}

export async function resolveConfirmedCustomerAddressGeo(
  address: CustomerAddressParts,
  candidateId: string,
  customerUid: string,
) {
  if (typeof candidateId !== "string" || !candidateId.trim() || candidateId.length > 300) {
    throw new TypeError("Find and select the exact map location for this address before saving it.");
  }
  const candidates = await searchOpenRouteServiceAddressCandidates({
    query: customerAddressGeocodeQuery(address),
  });
  const selected = candidates.find((candidate: { candidateId: string }) => candidate.candidateId === candidateId);
  if (!selected) {
    throw new TypeError("The selected map location no longer matches this address. Search again and confirm the correct location.");
  }
  return Object.freeze({
    latitude: selected.coordinates.latitude,
    longitude: selected.coordinates.longitude,
    provider: selected.source,
    candidateId: selected.candidateId,
    formattedAddress: selected.label,
    confirmedAt: new Date().toISOString(),
    confirmedBy: customerUid,
  });
}
