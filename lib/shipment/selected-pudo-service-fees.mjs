const SERVICE_TYPES = new Set(["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"]);

export function resolveSelectedPudoServiceFees({ serviceType, serviceOptions = {}, originFees = {}, destinationFees = {} }) {
  if (!SERVICE_TYPES.has(serviceType)) throw new TypeError("A supported shipment service type is required to resolve PUDO service fees.");
  if (!serviceOptions || typeof serviceOptions !== "object" || Array.isArray(serviceOptions) ||
      Object.keys(serviceOptions).some(key => !["originProviderHandover", "destinationProviderHandover"].includes(key))) {
    throw new TypeError("The shipment contains unsupported provider handover options.");
  }
  const originProviderHandover = serviceOptions.originProviderHandover ?? "provider_pickup";
  const destinationProviderHandover = serviceOptions.destinationProviderHandover ?? "provider_delivery";
  if (!["provider_pickup", "pudo_dispatch"].includes(originProviderHandover) ||
      !["provider_delivery", "pudo_collection"].includes(destinationProviderHandover)) {
    throw new TypeError("The shipment contains an unsupported provider handover selection.");
  }
  const addressOrigin = serviceType === "door_to_pudo" || serviceType === "door_to_door";
  const addressDestination = serviceType === "pudo_to_door" || serviceType === "door_to_door";
  return Object.freeze({
    serviceOptions: Object.freeze({ originProviderHandover, destinationProviderHandover }),
    originAddressCollectionFee: addressOrigin ? Number(originFees.originAddressCollectionFeeNgn ?? 0) : 0,
    originDispatchFee: originProviderHandover === "pudo_dispatch" ? Number(originFees.originDispatchFeeNgn ?? 0) : 0,
    destinationProviderCollectionFee: destinationProviderHandover === "pudo_collection" ? Number(destinationFees.destinationProviderCollectionFeeNgn ?? 0) : 0,
    destinationAddressDeliveryFee: addressDestination ? Number(destinationFees.destinationAddressDeliveryFeeNgn ?? 0) : 0,
  });
}
