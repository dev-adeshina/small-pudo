/**
 * Canonical physical movement and custody rules for PUDO shipment operations.
 *
 * Local collection/delivery are optional. The intercity provider is a distinct
 * custodian from PUDO-owned local transport personnel. Assignments never
 * change custody; only an acknowledged physical handover does.
 */
export const PARCEL_CUSTODY_STATES = Object.freeze([
  "none",
  "origin_local_transport",
  "origin_pudo",
  "origin_dispatch_transport",
  "intercity_transport_provider",
  "destination_collection_transport",
  "destination_pudo",
  "destination_delivery_transport",
  "recipient",
]);

export const PARCEL_HANDOVER_TYPES = Object.freeze([
  "origin_collection",
  "origin_collection_arrived",
  "origin_dispatch",
  "provider_pickup",
  "provider_received_from_origin_dispatch",
  "provider_delivery",
  "destination_collection",
  "destination_collection_received",
  "destination_inspection_recorded",
  "destination_delivery",
  "recipient_delivery",
  "recipient_collection",
]);

const transitions = Object.freeze({
  origin_collection: { from: "none", to: "origin_local_transport", service: ["door_to_pudo", "door_to_door"], receiver: "worker" },
  origin_collection_arrived: { from: "origin_local_transport", to: "origin_local_transport", service: ["door_to_pudo", "door_to_door"], receiver: "pudo" },
  origin_dispatch: { from: "origin_pudo", to: "origin_dispatch_transport", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "worker" },
  provider_pickup: { from: "origin_pudo", to: "intercity_transport_provider", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "provider" },
  provider_received_from_origin_dispatch: { from: "origin_dispatch_transport", to: "intercity_transport_provider", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "provider" },
  provider_delivery: { from: "intercity_transport_provider", to: "destination_pudo", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "pudo" },
  destination_collection: { from: "intercity_transport_provider", to: "destination_collection_transport", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "worker" },
  destination_collection_received: { from: "destination_collection_transport", to: "destination_pudo", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "pudo" },
  destination_inspection_recorded: { from: "destination_pudo", to: "destination_pudo", service: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"], receiver: "pudo" },
  destination_delivery: { from: "destination_pudo", to: "destination_delivery_transport", service: ["pudo_to_door", "door_to_door"], receiver: "worker" },
  recipient_delivery: { from: "destination_delivery_transport", to: "recipient", service: ["pudo_to_door", "door_to_door"], receiver: "recipient" },
  recipient_collection: { from: "destination_pudo", to: "recipient", service: ["pudo_to_pudo", "door_to_pudo"], receiver: "recipient" },
});

export function getParcelHandoverRule(handoverType) {
  return transitions[handoverType] ?? null;
}

export function isSelectedProviderHandover({ handoverType, serviceOptions = {} }) {
  if (!serviceOptions || typeof serviceOptions !== "object" || Array.isArray(serviceOptions) ||
      Object.keys(serviceOptions).some(key => !["originProviderHandover", "destinationProviderHandover"].includes(key))) return false;
  const origin = serviceOptions.originProviderHandover ?? "provider_pickup";
  const destination = serviceOptions.destinationProviderHandover ?? "provider_delivery";
  if (!["provider_pickup", "pudo_dispatch"].includes(origin) ||
      !["provider_delivery", "pudo_collection"].includes(destination)) return false;
  if (handoverType === "origin_dispatch" || handoverType === "provider_received_from_origin_dispatch") return origin === "pudo_dispatch";
  if (handoverType === "provider_pickup") return origin === "provider_pickup";
  if (handoverType === "destination_collection" || handoverType === "destination_collection_received") return destination === "pudo_collection";
  if (handoverType === "provider_delivery") return destination === "provider_delivery";
  return true;
}

export function transitionParcelCustody({ handoverType, currentCustody, serviceType }) {
  const rule = getParcelHandoverRule(handoverType);
  if (!rule) throw new TypeError("Select a supported physical parcel handover.");
  if (!rule.service.includes(serviceType)) {
    throw new TypeError("This physical handover is not part of the selected shipment service.");
  }
  if (currentCustody !== rule.from) {
    throw new TypeError("The parcel is not currently held by the party required for this handover.");
  }
  return rule.to;
}

export function isOptionalLocalService(serviceType, service) {
  const allowed = {
    origin_collection: ["door_to_pudo", "door_to_door"],
    origin_dispatch: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"],
    destination_collection: ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"],
    destination_delivery: ["pudo_to_door", "door_to_door"],
  };
  return Boolean(allowed[service]?.includes(serviceType));
}
