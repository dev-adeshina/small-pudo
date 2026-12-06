import { assertRoadRouteSnapshot } from "./transport-pricing.mjs";

const MAX_AMOUNT = 1_000_000_000_000;
const PACKAGE_TYPES = new Set(["parcel", "box", "other"]);

function positive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) {
    throw new TypeError(label + " must be a finite positive number.");
  }
  return value;
}

function nonNegative(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT) {
    throw new TypeError(label + " must be a finite non-negative number.");
  }
  return value;
}

export function assertAddressTransportPricingConfiguration(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Address transport pricing configuration must be an object.");
  }
  const allowed = new Set(["routingProvider", "baseRatePerKm", "packageRatesPerKgPerKm", "volumetricDivisorCm3PerKg"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new TypeError("Address transport pricing configuration contains an unsupported field.");
  }
  if (value.routingProvider !== undefined && value.routingProvider !== "openrouteservice" && value.routingProvider !== "google_maps") {
    throw new TypeError("Routing provider must be OpenRouteService or Google Maps.");
  }
  const baseRatePerKm = positive(value.baseRatePerKm, "Default base rate per kilometre");
  const volumetricDivisorCm3PerKg = positive(value.volumetricDivisorCm3PerKg, "Volumetric divisor");
  const suppliedRates = value.packageRatesPerKgPerKm ?? {};
  if (!suppliedRates || typeof suppliedRates !== "object" || Array.isArray(suppliedRates) ||
      Object.keys(suppliedRates).some((key) => !PACKAGE_TYPES.has(key))) {
    throw new TypeError("Package rates must be configured by supported package type.");
  }
  const packageRatesPerKgPerKm = {};
  for (const [packageType, rate] of Object.entries(suppliedRates)) {
    if (rate !== null && rate !== undefined) packageRatesPerKgPerKm[packageType] = positive(rate, packageType + " rate per kg per kilometre");
  }
  return Object.freeze({
    routingProvider: value.routingProvider ?? "openrouteservice",
    baseRatePerKm,
    packageRatesPerKgPerKm: Object.freeze(packageRatesPerKgPerKm),
    volumetricDivisorCm3PerKg,
  });
}

function dimensionsInCm(dimensions) {
  if (!dimensions || typeof dimensions !== "object") throw new TypeError("Parcel dimensions are required for volumetric pricing.");
  const unit = dimensions.unit ?? "cm";
  if (unit !== "cm" && unit !== "in") throw new TypeError("Parcel dimension unit must be cm or in.");
  const factor = unit === "in" ? 2.54 : 1;
  return Object.freeze({
    length: positive(dimensions.length, "Parcel length") * factor,
    width: positive(dimensions.width, "Parcel width") * factor,
    height: positive(dimensions.height, "Parcel height") * factor,
  });
}

function kilograms(value, unit, label) {
  const amount = positive(value, label);
  if (unit === "kg") return amount;
  if (unit === "g") return amount / 1000;
  throw new TypeError(label + " unit must be kg or g.");
}

/**
 * Documents use the default NGN/km rate without a weight multiplier.
 * Other parcel types use their configured NGN/kg/km rate, falling back to
 * the default rate, multiplied by chargeable weight and road kilometres.
 * Chargeable weight is max(actual weight, volumetric weight).
 *
 * "estimate" may use customer-declared measurements. "final" requires
 * measurements explicitly marked as physically measured after intake.
 */
export function calculateAddressTransportCharge({ roadRoute, transportRoadRoute = roadRoute, configuration, parcels, originCollectionFee = 0, destinationReceivingFee = 0, originAddressCollectionFee = 0, originDispatchFee = 0, destinationProviderCollectionFee = 0, destinationAddressDeliveryFee = 0, upliftRate = 0.10, pricingBasis = "estimate" }) {
  const route = assertRoadRouteSnapshot(roadRoute);
  const transportRoute = assertRoadRouteSnapshot(transportRoadRoute);
  const config = assertAddressTransportPricingConfiguration(configuration);
  if (pricingBasis !== "estimate" && pricingBasis !== "final") {
    throw new TypeError("Pricing basis must be estimate or final.");
  }
  if (!Array.isArray(parcels) || parcels.length === 0 || parcels.length > 20) {
    throw new TypeError("At least one parcel is required for transport pricing.");
  }

  const originFee = nonNegative(originCollectionFee, "Origin PUDO collection service fee");
  const destinationFee = nonNegative(destinationReceivingFee, "Destination PUDO receiving service fee");
  const originAddressCollection = nonNegative(originAddressCollectionFee, "Optional origin address collection fee");
  const originDispatch = nonNegative(originDispatchFee, "Optional origin PUDO dispatch fee");
  const destinationProviderCollection = nonNegative(destinationProviderCollectionFee, "Optional destination provider-station collection fee");
  const destinationAddressDelivery = nonNegative(destinationAddressDeliveryFee, "Optional destination address delivery fee");
  if (typeof upliftRate !== "number" || !Number.isFinite(upliftRate) || upliftRate < 0 || upliftRate > 1) {
    throw new TypeError("The customer pricing uplift must be between 0 and 1.");
  }

  const parcelCharges = parcels.map((parcel, index) => {
    if (!parcel || typeof parcel !== "object") throw new TypeError(`Parcel ${index + 1} is invalid.`);
    const packageType = parcel.packageType;
    if (packageType !== "document" && !PACKAGE_TYPES.has(packageType)) {
      throw new TypeError(`Parcel ${index + 1} has an unsupported package type.`);
    }
    const quantity = parcel.quantity ?? 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
      throw new TypeError(`Parcel ${index + 1} quantity must be a positive whole number.`);
    }
    if (pricingBasis === "final" && parcel.measurementBasis !== "measured") {
      throw new TypeError(`Parcel ${index + 1} must have physically inspected measurements before final pricing.`);
    }
    if (packageType === "document") {
      const ratePerKm = config.baseRatePerKm;
      const amount = ratePerKm * transportRoute.distanceKm;
      return Object.freeze({
        parcelId: parcel.parcelId ?? null, packageType, quantity,
        ratePerKm, chargeableWeightKg: null, actualWeightKg: null, volumetricWeightKg: null,
        distanceKm: transportRoute.distanceKm, amount,
        measurementBasis: parcel.measurementBasis ?? "declared",
      });
    }

    const actualWeightKg = kilograms(parcel.actualWeight ?? parcel.declaredWeight, parcel.weightUnit ?? "kg", `Parcel ${index + 1} actual weight`);
    const dimensions = dimensionsInCm(parcel.dimensions);
    const volumetricWeightKg = (dimensions.length * dimensions.width * dimensions.height) / config.volumetricDivisorCm3PerKg;
    const chargeableWeightKg = Math.max(actualWeightKg, volumetricWeightKg);
    const ratePerKgPerKm = config.packageRatesPerKgPerKm[packageType] ?? config.baseRatePerKm;
    const amount = ratePerKgPerKm * chargeableWeightKg * transportRoute.distanceKm;
    if (!Number.isFinite(amount) || amount > Number.MAX_SAFE_INTEGER) {
      throw new TypeError(`Parcel ${index + 1} transport charge exceeds the supported numeric range.`);
    }
    return Object.freeze({
      parcelId: parcel.parcelId ?? null, packageType, quantity,
      ratePerKgPerKm, actualWeightKg, volumetricWeightKg, chargeableWeightKg,
      distanceKm: transportRoute.distanceKm, amount,
      measurementBasis: parcel.measurementBasis ?? "declared",
    });
  });
  const centralTransportTotal = parcelCharges.reduce((sum, parcel) => sum + parcel.amount, 0);
  const optionalPudoServiceFeesTotal = originAddressCollection + originDispatch + destinationProviderCollection + destinationAddressDelivery;
  const subtotal = centralTransportTotal + originFee + destinationFee + optionalPudoServiceFeesTotal;
  const upliftAmount = subtotal * upliftRate;
  const total = subtotal + upliftAmount;
  if (![centralTransportTotal, subtotal, upliftAmount, total].every(Number.isFinite) || total > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("Calculated customer transport charge exceeds the supported numeric range.");
  }
  return Object.freeze({
    roadRoute: route,
    roadDistanceKm: route.distanceKm,
    transportRoadRoute: transportRoute,
    transportDistanceKm: transportRoute.distanceKm,
    pricingBasis,
    currency: "NGN",
    baseRatePerKm: config.baseRatePerKm,
    volumetricDivisorCm3PerKg: config.volumetricDivisorCm3PerKg,
    parcelCharges: Object.freeze(parcelCharges),
    centralTransportTotal,
    originCollectionFee: originFee,
    destinationReceivingFee: destinationFee,
    originAddressCollectionFee: originAddressCollection,
    originDispatchFee: originDispatch,
    destinationProviderCollectionFee: destinationProviderCollection,
    destinationAddressDeliveryFee: destinationAddressDelivery,
    optionalPudoServiceFeesTotal,
    subtotal,
    upliftRate,
    upliftPercent: upliftRate * 100,
    upliftAmount,
    total,
  });
}
