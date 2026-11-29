const MAX_AMOUNT = 1_000_000_000_000;

function amount(value, label, { allowZero = true } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < (allowZero ? 0 : Number.MIN_VALUE) || value > MAX_AMOUNT) {
    throw new TypeError(label + " must be a finite non-negative amount.");
  }
  return value;
}

export function assertTransportPricingConfiguration(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Transport pricing configuration must be an object.");
  }
  const allowed = new Set(["ratePerKm", "collectionPudoFee", "deliveryPudoFee"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new TypeError("Transport pricing configuration contains an unsupported field.");
  }
  amount(value.ratePerKm, "Rate per kilometre", { allowZero: false });
  amount(value.collectionPudoFee, "Collection PUDO fee");
  amount(value.deliveryPudoFee, "Delivery PUDO fee");
  return Object.freeze({
    ratePerKm: value.ratePerKm,
    collectionPudoFee: value.collectionPudoFee,
    deliveryPudoFee: value.deliveryPudoFee,
  });
}

/**
 * Transport charge = (GeoMap road distance × configured rate/km
 * + collection PUDO fee + delivery PUDO fee) × 1.10.
 * Fees are zero for endpoints that do not use the corresponding PUDO.
 * No currency rounding is performed here; the caller must apply an
 * explicitly configured currency precision policy before creating a quote.
 */
export function calculateTransportCharge({ roadDistanceKm, configuration, collectionPudo = false, deliveryPudo = false }) {
  if (typeof roadDistanceKm !== "number" || !Number.isFinite(roadDistanceKm) || roadDistanceKm <= 0 || roadDistanceKm > 10_000_000) {
    throw new TypeError("GeoMap road distance must be a positive finite number of kilometres.");
  }
  const config = assertTransportPricingConfiguration(configuration);
  const distanceCharge = roadDistanceKm * config.ratePerKm;
  const collectionFee = collectionPudo ? config.collectionPudoFee : 0;
  const deliveryFee = deliveryPudo ? config.deliveryPudoFee : 0;
  const subtotal = distanceCharge + collectionFee + deliveryFee;
  const tenPercent = subtotal * 0.10;
  const total = subtotal + tenPercent;
  if (![distanceCharge, subtotal, tenPercent, total].every(Number.isFinite) || total > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("Calculated transport charge exceeds the supported numeric range.");
  }
  return Object.freeze({ roadDistanceKm, ratePerKm: config.ratePerKm, distanceCharge, collectionPudoFee: collectionFee, deliveryPudoFee: deliveryFee, subtotal, tenPercent, total });
}
