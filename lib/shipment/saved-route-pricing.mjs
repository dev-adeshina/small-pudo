import { calculateAddressTransportCharge, assertAddressTransportPricingConfiguration } from "./address-transport-pricing.mjs";

function row(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function buildAddressPricingParcels(input, pricingBasis) {
  if (!Array.isArray(input) || input.length === 0) throw new TypeError("At least one shipment parcel is required.");
  return input.map(({ parcelId, data }, index) => {
    const packageType = data.packageType;
    if (!["document", "parcel", "box", "other"].includes(String(packageType))) {
      throw new TypeError("Parcel " + (index + 1) + " needs a supported package classification.");
    }
    const quantity = Number(data.quantity ?? 1);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
      throw new TypeError("Parcel " + (index + 1) + " needs a valid whole-number quantity.");
    }
    if (pricingBasis === "final") {
      const measured = row(data.intakeMeasurements);
      const review = row(data.measurementReview);
      const measuredBy = row(measured.measuredBy);
      if (review.status !== "closed" || !review.lockedAt ||
          typeof measured.measuredAt !== "string" || !measuredBy.id ||
          !Array.isArray(measured.photoEvidenceRefs) || measured.photoEvidenceRefs.length === 0 ||
          typeof measured.measuredWeight !== "number" || !Number.isFinite(measured.measuredWeight) || measured.measuredWeight <= 0 ||
          !measured.dimensions || typeof measured.dimensions !== "object") {
        throw new TypeError("Final pricing requires locked physical parcel measurements, worker attribution, timestamp and parcel photo evidence.");
      }
      if (packageType === "document") return { parcelId, packageType, quantity, measurementBasis: "measured" };
      return {
        parcelId, packageType, quantity, measurementBasis: "measured",
        actualWeight: measured.measuredWeight, weightUnit: measured.weightUnit,
        dimensions: measured.dimensions,
      };
    }
    if (packageType === "document") return { parcelId, packageType, quantity, measurementBasis: "declared" };
    return {
      parcelId, packageType, quantity, measurementBasis: "declared",
      declaredWeight: data.declaredWeight,
      weightUnit: data.weightUnit ?? "kg",
      dimensions: { ...row(data.dimensions), unit: row(data.dimensions).unit ?? "cm" },
    };
  });
}

export function validatePudoServiceFeeSnapshot(currentValue, savedValue, locationId, feeType, expectedPartnerUid) {
  const current = row(currentValue);
  const saved = row(savedValue);
  const amountField = feeType === "collection" ? "collectionFeeNgn" : "receivingFeeNgn";
  const currentAmount = current[amountField];
  const currentVersion = current.version;
  const optionalFeeFields = ["originAddressCollectionFeeNgn", "originDispatchFeeNgn", "destinationProviderCollectionFeeNgn", "destinationAddressDeliveryFeeNgn"];
  const optionalFeesMatch = optionalFeeFields.every((field) => {
    const currentValue = current[field] ?? 0;
    const savedValue = saved[field] ?? 0;
    return typeof currentValue === "number" && Number.isFinite(currentValue) && currentValue >= 0 &&
      typeof savedValue === "number" && savedValue === currentValue;
  });
  if (current.currency !== "NGN" || current.configuredByType !== "pudo_partner" ||
      typeof expectedPartnerUid !== "string" || !expectedPartnerUid.trim() || current.configuredBy !== expectedPartnerUid ||
      saved.locationId !== locationId || saved.feeType !== feeType ||
      saved.currency !== "NGN" || saved.configuredBy !== current.configuredBy ||
      saved.configuredByType !== "pudo_partner" || !optionalFeesMatch || typeof saved.amountNgn !== "number" ||
      typeof currentAmount !== "number" || !Number.isFinite(currentAmount) || currentAmount < 0 || saved.amountNgn !== currentAmount ||
      !Number.isSafeInteger(currentVersion) || saved.version !== currentVersion || Number(currentVersion) < 1) {
    throw new TypeError("The " + feeType + " service-fee snapshot for PUDO " + locationId + " is missing or stale. Recalculate the route using current partner fees.");
  }
  return { amountNgn: currentAmount, version: Number(currentVersion) };
}

export function calculateSavedAddressRouteCharge({
  route, pricing, configuration, parcels, originFee, destinationFee, serviceOptions,
}) {
  const savedPricing = row(pricing);
  const transportRoute = row(savedPricing.transportRoute);
  if (!transportRoute.method || !savedPricing.pudoServiceFeeSnapshot) {
    throw new TypeError("The saved route does not contain the complete transport and partner-fee pricing snapshot.");
  }
  const selectedOptions = {
    originProviderHandover: serviceOptions?.originProviderHandover ?? "provider_pickup",
    destinationProviderHandover: serviceOptions?.destinationProviderHandover ?? "provider_delivery",
  };
  if (!["provider_pickup", "pudo_dispatch"].includes(selectedOptions.originProviderHandover) ||
      !["provider_delivery", "pudo_collection"].includes(selectedOptions.destinationProviderHandover) ||
      JSON.stringify(savedPricing.serviceOptions ?? { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" }) !== JSON.stringify(selectedOptions)) {
    throw new TypeError("The saved route does not match the shipment's selected provider handover arrangements. Recalculate the route.");
  }
  const config = assertAddressTransportPricingConfiguration(configuration);
  if (JSON.stringify(savedPricing.packageRatesPerKgPerKm ?? {}) !== JSON.stringify(config.packageRatesPerKgPerKm) ||
      savedPricing.baseRatePerKm !== config.baseRatePerKm ||
      savedPricing.volumetricDivisorCm3PerKg !== config.volumetricDivisorCm3PerKg) {
    throw new TypeError("The saved Admin rate configuration does not match the currently published pricing version. Recalculate the route.");
  }
  const charge = calculateAddressTransportCharge({
    roadRoute: route,
    transportRoadRoute: transportRoute,
    configuration: config,
    parcels,
    originCollectionFee: originFee,
    destinationReceivingFee: destinationFee,
    originAddressCollectionFee: savedPricing.originAddressCollectionFee ?? 0,
    originDispatchFee: selectedOptions.originProviderHandover === "pudo_dispatch" ? savedPricing.originDispatchFee ?? 0 : 0,
    destinationProviderCollectionFee: selectedOptions.destinationProviderHandover === "pudo_collection" ? savedPricing.destinationProviderCollectionFee ?? 0 : 0,
    destinationAddressDeliveryFee: savedPricing.destinationAddressDeliveryFee ?? 0,
    upliftRate: 0.10,
    pricingBasis: savedPricing.pricingBasis === "final" ? "final" : "estimate",
  });
  const numericFields = ["baseRatePerKm", "volumetricDivisorCm3PerKg", "transportDistanceKm", "centralTransportTotal",
    "originCollectionFee", "destinationReceivingFee", "originAddressCollectionFee", "originDispatchFee",
    "destinationProviderCollectionFee", "destinationAddressDeliveryFee", "optionalPudoServiceFeesTotal",
    "subtotal", "upliftRate", "upliftAmount", "total"];
  for (const field of numericFields) {
    const expected = field === "transportDistanceKm" ? charge.transportDistanceKm : charge[field];
    if (typeof savedPricing[field] !== "number" || savedPricing[field] !== expected) {
      throw new TypeError("The saved route pricing field " + field + " no longer matches its current authorities. Recalculate the route.");
    }
  }
  if (JSON.stringify(savedPricing.parcelCharges) !== JSON.stringify(charge.parcelCharges)) {
    throw new TypeError("Saved parcel charges no longer match the shipment's current parcel measurements. Recalculate the route.");
  }
  return charge;
}
