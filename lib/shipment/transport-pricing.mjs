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
  const allowed = new Set(["routingProvider", "ratePerKm", "documentRatePerKm", "parcelRatePerKm", "boxRatePerKm", "weightRatePerKgPerKm", "collectionPudoFee", "deliveryPudoFee"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new TypeError("Transport pricing configuration contains an unsupported field.");
  }
  if (value.routingProvider !== undefined && value.routingProvider !== "openrouteservice" && value.routingProvider !== "google_maps") throw new TypeError("Routing provider must be OpenRouteService or Google Maps.");
  amount(value.ratePerKm, "Rate per kilometre", { allowZero: false });
  amount(value.documentRatePerKm, "Document rate per kilometre");
  amount(value.parcelRatePerKm, "Parcel rate per kilometre");
  amount(value.boxRatePerKm, "Box rate per kilometre");
  amount(value.weightRatePerKgPerKm, "Weight rate per kg per kilometre");
  amount(value.collectionPudoFee, "Collection PUDO fee");
  amount(value.deliveryPudoFee, "Delivery PUDO fee");
  return Object.freeze({
    ...(value.routingProvider === undefined ? {} : { routingProvider: value.routingProvider }),
    ratePerKm: value.ratePerKm,
    documentRatePerKm: value.documentRatePerKm,
    parcelRatePerKm: value.parcelRatePerKm,
    boxRatePerKm: value.boxRatePerKm,
    weightRatePerKgPerKm: value.weightRatePerKgPerKm,
    collectionPudoFee: value.collectionPudoFee,
    deliveryPudoFee: value.deliveryPudoFee,
  });
}

export function assertRoadRouteSnapshot(route) {
  if (!route || typeof route !== "object" || Array.isArray(route)) {
    throw new TypeError("A GeoMap road-route result is required; straight-line distance is not accepted.");
  }
  const allowed = new Set(["method", "provider", "providerRouteReference", "distanceMeters", "distanceKm", "originEndpointRef", "destinationEndpointRef", "originCoordinates", "destinationCoordinates", "retrievedAt", "legs"]);
  if (Object.keys(route).some((key) => !allowed.has(key))) {
    throw new TypeError("GeoMap road-route result contains an unsupported field.");
  }
  if (route.method !== "road_network" || typeof route.provider !== "string" || !route.provider.trim()) {
    throw new TypeError("Only a provider-generated road-network route is accepted.");
  }
  if (typeof route.distanceMeters !== "number" || !Number.isFinite(route.distanceMeters) || route.distanceMeters <= 0) {
    throw new TypeError("GeoMap must return a positive finite road distance in metres.");
  }
  if (route.distanceKm !== undefined &&
      (typeof route.distanceKm !== "number" || !Number.isFinite(route.distanceKm) ||
       Math.abs(route.distanceKm - route.distanceMeters / 1000) > 1e-9)) {
    throw new TypeError("GeoMap kilometre distance must match its provider-generated metre distance.");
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
  if (route.legs !== undefined) {
    if (!Array.isArray(route.legs) || route.legs.length < 1 || route.legs.length > 10) {
      throw new TypeError("A multi-leg road route must contain between 1 and 10 provider-generated legs.");
    }
    const legDistances = route.legs.map((leg) => {
      if (!leg || typeof leg !== "object" || Array.isArray(leg)) throw new TypeError("A road-route leg is invalid.");
      return assertRoadRouteSnapshot(leg).distanceMeters;
    });
    if (legDistances.reduce((sum, distance) => sum + distance, 0) !== route.distanceMeters) {
      throw new TypeError("Aggregate road distance must equal the sum of its provider-generated route legs.");
    }
  }
  return Object.freeze({ ...route, distanceKm: route.distanceMeters / 1000 });
}

/**
 * Transport charge = (base road-distance charge + package-type road-distance
 * charge + weight × kg/km charge + applicable PUDO fees) × 1.10.
 * Package-type and weight rates are additional to the universal base rate.
 */
/**
 * @param {object} input
 * @param {unknown} input.roadRoute
 * @param {unknown} input.configuration
 * @param {Array<{packageType: "document" | "parcel" | "box" | "other", weightKg: number, quantity?: number}>} [input.packages]
 * @param {boolean} [input.originIsPudo]
 * @param {boolean} [input.destinationIsPudo]
 */
export function calculateTransportCharge({ roadRoute, configuration, packages = [], originIsPudo = false, destinationIsPudo = false }) {
  const route = assertRoadRouteSnapshot(roadRoute);
  const config = assertTransportPricingConfiguration(configuration);
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new TypeError("At least one classified package with a measured weight is required for transport pricing.");
  }
  const packageRates = {
    document: config.documentRatePerKm,
    parcel: config.parcelRatePerKm,
    box: config.boxRatePerKm,
    other: 0,
  };
  let packageDistanceCharge = 0;
  let totalWeightKg = 0;
  for (const item of packages) {
    if (!item || !Object.hasOwn(packageRates, item.packageType)) {
      throw new TypeError("Each shipment item must have a supported package type.");
    }
    amount(item.weightKg, "Package weight in kg", { allowZero: false });
    const quantity = item.quantity ?? 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
      throw new TypeError("Package quantity must be a positive whole number.");
    }
    packageDistanceCharge += route.distanceKm * packageRates[item.packageType] * quantity;
    totalWeightKg += item.weightKg * quantity;
  }
  const distanceCharge = route.distanceKm * config.ratePerKm;
  const weightCharge = route.distanceKm * totalWeightKg * config.weightRatePerKgPerKm;
  const collectionFee = originIsPudo ? config.collectionPudoFee : 0;
  const deliveryFee = destinationIsPudo ? config.deliveryPudoFee : 0;
  const subtotal = distanceCharge + packageDistanceCharge + weightCharge + collectionFee + deliveryFee;
  const tenPercent = subtotal * 0.10;
  const total = subtotal + tenPercent;
  if (![distanceCharge, packageDistanceCharge, weightCharge, totalWeightKg, subtotal, tenPercent, total].every(Number.isFinite) || total > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("Calculated transport charge exceeds the supported numeric range.");
  }
  return Object.freeze({
    roadRoute: route,
    roadDistanceKm: route.distanceKm,
    ratePerKm: config.ratePerKm,
    distanceCharge,
    packageDistanceCharge,
    weightRatePerKgPerKm: config.weightRatePerKgPerKm,
    totalWeightKg,
    weightCharge,
    collectionPudoFee: collectionFee,
    deliveryPudoFee: deliveryFee,
    subtotal,
    tenPercent,
    total,
  });
}
