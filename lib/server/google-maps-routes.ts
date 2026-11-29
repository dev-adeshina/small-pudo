const ROUTES_ENDPOINT = "https://routes.googleapis.com/directions/v2:computeRoutes";

function providerError(code: string, message: string): Error & { code: string } {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assertCoordinate(value: unknown, label: string): { latitude: number; longitude: number } {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.latitude !== "number" || !Number.isFinite(value.latitude) ||
      value.latitude < -90 || value.latitude > 90 ||
      typeof value.longitude !== "number" || !Number.isFinite(value.longitude) ||
      value.longitude < -180 || value.longitude > 180) {
    throw new TypeError(label + " must contain valid WGS84 latitude and longitude.");
  }
  return Object.freeze({ latitude: value.latitude, longitude: value.longitude });
}

/**
 * Server-only Google Maps Routes API adapter.
 * Never accepts addresses, place IDs or client-supplied route distances:
 * callers must resolve exact authoritative endpoint coordinates first.
 */
export async function computeGoogleRoadRoute({
  originCoordinates,
  destinationCoordinates,
  originEndpointRef,
  destinationEndpointRef,
  apiKey = process.env.GOOGLE_MAPS_ROUTES_API_KEY,
  fetchImpl = fetch,
  now = () => new Date(),
}: {
  originCoordinates: unknown;
  destinationCoordinates: unknown;
  originEndpointRef: string;
  destinationEndpointRef: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}) {
  const origin = assertCoordinate(originCoordinates, "Origin coordinates");
  const destination = assertCoordinate(destinationCoordinates, "Destination coordinates");
  if (typeof originEndpointRef !== "string" || !originEndpointRef.trim() ||
      typeof destinationEndpointRef !== "string" || !destinationEndpointRef.trim() ||
      originEndpointRef === destinationEndpointRef) {
    throw new TypeError("Distinct exact shipment endpoint references are required.");
  }
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw providerError("GOOGLE_MAPS_NOT_CONFIGURED", "Google Maps Routes API is not configured on this server.");
  }

  const response = await fetchImpl(ROUTES_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "routes.distanceMeters",
    },
    body: JSON.stringify({
      origin: { location: { latLng: origin } },
      destination: { location: { latLng: destination } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_UNAWARE",
      computeAlternativeRoutes: false,
      languageCode: "en",
      regionCode: "NG",
      units: "METRIC",
    }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });

  if (!response.ok) {
    throw providerError(response.status === 429 ? "GOOGLE_MAPS_RATE_LIMITED" : "GOOGLE_MAPS_ROUTE_FAILED", "Google Maps could not calculate a drivable road route for these endpoints.");
  }

  const payload = await response.json();
  const route = Array.isArray(payload?.routes) ? payload.routes[0] : null;
  if (!route || !Number.isSafeInteger(route.distanceMeters) || route.distanceMeters <= 0) {
    throw providerError("GOOGLE_MAPS_NO_ROUTE", "Google Maps returned no valid driving route for these endpoints.");
  }

  return Object.freeze({
    method: "road_network",
    provider: "google_maps_routes_v2",
    distanceMeters: route.distanceMeters,
    originEndpointRef,
    destinationEndpointRef,
    originCoordinates: origin,
    destinationCoordinates: destination,
    retrievedAt: now().toISOString(),
  });
}

export const GOOGLE_MAPS_ROUTES_ENDPOINT = ROUTES_ENDPOINT;
