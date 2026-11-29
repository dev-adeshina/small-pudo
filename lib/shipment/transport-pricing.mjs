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

export function assertRoadRouteSnapshot(route) {
  if (!route || typeof route !== "object" || Array.isArray(route)) {
    throw new TypeError("A GeoMap road-route result is required; straight-line distance is not accepted.");
  }
  const allowed = new Set(["method", "provider", "providerRouteReference", "distanceMeters", "originEndpointRef", "destinationEndpointRef", "originCoordinates", "destinationCoordinates", "retrievedAt"]);
  if (Object.keys(route).some((key) => !allowed.has(key))) {
    throw new TypeError("GeoMap road-route result contains an unsupported field.");
  }
  if (route.method !== "road_network" || typeof route.provider !== "string" || !route.provider.trim()) {
    throw new TypeError("Only a provider-generated road-network route is accepted.");
  }
  if (typeof route.distanceMeters !== "number" || !Number.isFinite(route.distanceMeters) || route.distanceMeters <= 0) {
    throw new TypeError("GeoMap must return a positive finite road distance in metres.");
  }
  for (const key of ["originEndpointRef", "destinationEndpointRef"]) {
    if (typeof route[key] !== "string" || !route[key].trim()) throw new TypeError("GeoMap route must be bound to exact shipment endpoint references.");
  }
  if (route.originEndpointRef === route.destinationEndpointRef) throw new TypeError("Road-route endpoints must be different.");
  if (typeof route.retrievedAt !== "string" || !Number.isFinite(Date.parse(route.retrievedAt))) {
    throw new TypeError("GeoMap route retrieval timestamp is required.");
  }
  if (route.providerRouteReference !== undefined && (typeof route.providerRouteReference !== "string" || !route.providerRouteReference.trim())) {
    throw new TypeError("Provider route reference must be a non-empty string when supplied.");
  }
  return Object.freeze({ ...route, distanceKm: route.distanceMeters / 1000 });
}

/**
 * Transport charge = (GeoMap road distance × configured rate/km
 * + collection PUDO fee + delivery PUDO fee) × 1.10.
 * A bare number is deliberately rejected: pricing requires a provider
 * road-route snapshot bound to the exact canonical shipment endpoints.
 */
export function calculateTransportCharge({ roadRoute, configuration, originIsPudo = false, destinationIsPudo = false }) {
  const route = assertRoadRouteSnapshot(roadRoute);
  const config = assertTransportPricingConfiguration(configuration);
  const distanceCharge = route.distanceKm * config.ratePerKm;
  const collectionFee = originIsPudo ? config.collectionPudoFee : 0;
  const deliveryFee = destinationIsPudo ? config.deliveryPudoFee : 0;
  const subtotal = distanceCharge + collectionFee + deliveryFee;
  const tenPercent = subtotal * 0.10;
  const total = subtotal + tenPercent;
  if (![distanceCharge, subtotal, tenPercent, total].every(Number.isFinite) || total > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("Calculated transport charge exceeds the supported numeric range.");
  }
  return Object.freeze({
    roadRoute: route,
    roadDistanceKm: route.distanceKm,
    ratePerKm: config.ratePerKm,
    distanceCharge,
    collectionPudoFee: collectionFee,
    deliveryPudoFee: deliveryFee,
    subtotal,
    tenPercent,
    total,
  });
}
