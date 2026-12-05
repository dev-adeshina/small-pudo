const ROUTES_ENDPOINT = "https://api.heigit.org/openrouteservice/v2/directions/driving-car/json";

function providerError(code, message) { const error = new Error(message); error.code = code; return error; }
function assertCoordinate(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.latitude !== "number" || !Number.isFinite(value.latitude) || value.latitude < -90 || value.latitude > 90 ||
      typeof value.longitude !== "number" || !Number.isFinite(value.longitude) || value.longitude < -180 || value.longitude > 180) {
    throw new TypeError(label + " must contain valid WGS84 latitude and longitude.");
  }
  return Object.freeze({ latitude: value.latitude, longitude: value.longitude });
}
function assertEndpoints(originEndpointRef, destinationEndpointRef) {
  if (typeof originEndpointRef !== "string" || !originEndpointRef.trim() ||
      typeof destinationEndpointRef !== "string" || !destinationEndpointRef.trim() || originEndpointRef === destinationEndpointRef) {
    throw new TypeError("Distinct exact shipment endpoint references are required.");
  }
}
export async function computeOpenRouteServiceRoadRoute({
  originCoordinates, destinationCoordinates, originEndpointRef, destinationEndpointRef,
  apiKey = process.env.OPENROUTESERVICE_API_KEY, fetchImpl = fetch, now = () => new Date(),
}) {
  const origin = assertCoordinate(originCoordinates, "Origin coordinates");
  const destination = assertCoordinate(destinationCoordinates, "Destination coordinates");
  assertEndpoints(originEndpointRef, destinationEndpointRef);
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw providerError("OPENROUTESERVICE_NOT_CONFIGURED", "OpenRouteService is not configured on this server.");
  }
  const response = await fetchImpl(ROUTES_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey, Accept: "application/json" },
    body: JSON.stringify({ coordinates: [[origin.longitude, origin.latitude], [destination.longitude, destination.latitude]], preference: "recommended", units: "m" }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!response.ok) {
    throw providerError(response.status === 429 ? "OPENROUTESERVICE_RATE_LIMITED" : "OPENROUTESERVICE_ROUTE_FAILED", "OpenRouteService could not calculate a drivable road route for these endpoints.");
  }
  const payload = await response.json();
  // The explicit /json endpoint returns routes[].summary.distance. Retain the
  // GeoJSON shape as a defensive fallback for compatible provider responses.
  const distanceMeters =
    payload?.routes?.[0]?.summary?.distance ??
    payload?.features?.[0]?.properties?.summary?.distance;
  if (typeof distanceMeters !== "number" || !Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    throw providerError("OPENROUTESERVICE_NO_ROUTE", "OpenRouteService returned no valid driving route for these endpoints.");
  }
  return Object.freeze({
    method: "road_network", provider: "openrouteservice_directions",
    distanceMeters: Math.round(distanceMeters),
    originEndpointRef, destinationEndpointRef,
    originCoordinates: origin, destinationCoordinates: destination,
    retrievedAt: now().toISOString(),
  });
}
export const OPENROUTESERVICE_ROUTES_ENDPOINT = ROUTES_ENDPOINT;
