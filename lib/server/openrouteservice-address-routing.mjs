const GEOCODE_ENDPOINT = "https://api.heigit.org/pelias/v1/search";
const MATRIX_ENDPOINT = "https://api.heigit.org/openrouteservice/v2/matrix/driving-car";

function providerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function coordinate(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    typeof value.latitude !== "number" || !Number.isFinite(value.latitude) ||
    value.latitude < -90 || value.latitude > 90 ||
    typeof value.longitude !== "number" || !Number.isFinite(value.longitude) ||
    value.longitude < -180 || value.longitude > 180) {
    throw new TypeError(label + " must contain valid WGS84 latitude and longitude.");
  }
  return Object.freeze({ latitude: value.latitude, longitude: value.longitude });
}

function requireApiKey(apiKey) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw providerError("OPENROUTESERVICE_NOT_CONFIGURED", "OpenRouteService is not configured on this server.");
  }
  return apiKey.trim();
}

async function providerJson(response, operation) {
  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");

    console.error("OpenRouteService upstream request failed", {
      operation,
      status: response.status,
      statusText: response.statusText,
      responseBody: responseBody.slice(0, 1000),
    });
    
    throw providerError(
      response.status === 429 ? "OPENROUTESERVICE_RATE_LIMITED" : "OPENROUTESERVICE_" + operation + "_FAILED",
      "OpenRouteService could not complete the " + operation.toLowerCase() + " request."
    );
  }
  try { return await response.json(); }
  catch { throw providerError("OPENROUTESERVICE_INVALID_RESPONSE", "OpenRouteService returned an invalid response."); }
}

/**
 * Search for address candidates in Nigeria. A candidate is not authoritative
 * until the customer explicitly selects and confirms the returned map point.
 */
export async function searchOpenRouteServiceAddressCandidates({
  query, apiKey = process.env.OPENROUTESERVICE_API_KEY, fetchImpl = fetch,
}) {
  if (typeof query !== "string" || query.trim().length < 8 || query.trim().length > 500) {
    throw new TypeError("Enter a complete street address, city and state to locate the address.");
  }
  const key = requireApiKey(apiKey);
  const url = new URL(GEOCODE_ENDPOINT);
  url.searchParams.set("text", query.trim());
  url.searchParams.set("boundary.country", "NG");
  url.searchParams.set("size", "5");
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Authorization: key, Accept: "application/geo+json, application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  const payload = await providerJson(response, "GEOCODE");
  const features = Array.isArray(payload?.features) ? payload.features : [];
  return Object.freeze(features.slice(0, 5).flatMap((feature) => {
    const coordinates = feature?.geometry?.coordinates;
    const properties = feature?.properties && typeof feature.properties === "object" ? feature.properties : {};
    if (!Array.isArray(coordinates) || coordinates.length < 2 ||
      typeof coordinates[0] !== "number" || !Number.isFinite(coordinates[0]) ||
      typeof coordinates[1] !== "number" || !Number.isFinite(coordinates[1])) return [];
    const countryCode = String(properties.country_a ?? properties.country_code ?? "").toUpperCase();
    const countryName = String(properties.country ?? "");
    if (countryCode && countryCode !== "NGA" && countryCode !== "NG") return [];
    if (!countryCode && countryName && countryName.toLowerCase() !== "nigeria") return [];
    const label = typeof properties.label === "string" ? properties.label.trim() : "";
    if (!label || typeof properties.gid !== "string" || !properties.gid.trim()) return [];
    return [Object.freeze({
      candidateId: properties.gid,
      label,
      coordinates: Object.freeze({ longitude: coordinates[0], latitude: coordinates[1] }),
      confidence: typeof properties.confidence === "number" ? properties.confidence : null,
      locality: typeof properties.locality === "string" ? properties.locality : null,
      region: typeof properties.region === "string" ? properties.region : null,
      country: "Nigeria",
      source: "openrouteservice_geocoder",
    })];
  }));
}

/**
 * Compare a customer address with operational PUDO candidates using driving
 * road distances in both directions. This matrix is discovery evidence only;
 * the selected PUDO/address legs must subsequently receive directions routes.
 */
async function googleMatrix({ origins, destinations, apiKey, fetchImpl }) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw providerError("GOOGLE_MAPS_NOT_CONFIGURED", "Google Maps Routes API is not configured on this server.");
  }
  const response = await fetchImpl("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "originIndex,destinationIndex,distanceMeters,condition,status",
    },
    body: JSON.stringify({
      origins: origins.map((point) => ({ waypoint: { location: { latLng: point } } })),
      destinations: destinations.map((point) => ({ waypoint: { location: { latLng: point } } })),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_UNAWARE",
    }),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!response.ok) {
    throw providerError(response.status === 429 ? "GOOGLE_MAPS_RATE_LIMITED" : "GOOGLE_MAPS_MATRIX_FAILED", "Google Maps could not compare the candidate PUDO road distances.");
  }
  const payload = await response.json();
  if (!Array.isArray(payload)) {
    throw providerError("GOOGLE_MAPS_INVALID_MATRIX", "Google Maps returned an invalid PUDO distance matrix.");
  }
  return payload;
}

export async function rankPudosByRoundTripRoadDistance({
  addressCoordinates, pudos, provider = "openrouteservice",
  apiKey = process.env.OPENROUTESERVICE_API_KEY,
  googleMapsApiKey = process.env.GOOGLE_MAPS_ROUTES_API_KEY,
  fetchImpl = fetch,
}) {
  const address = coordinate(addressCoordinates, "Address coordinates");
  if (!Array.isArray(pudos) || pudos.length === 0 || pudos.length > 100) {
    throw new TypeError("Between 1 and 100 eligible PUDO candidates are required.");
  }
  const candidates = pudos.map((pudo, index) => {
    if (!pudo || typeof pudo.locationId !== "string" || !pudo.locationId.trim()) {
      throw new TypeError("Every PUDO candidate must have an exact location ID.");
    }
    return Object.freeze({ ...pudo, coordinates: coordinate(pudo.coordinates, "PUDO " + (index + 1) + " coordinates") });
  });
  const locations = [
    [address.longitude, address.latitude],
    ...candidates.map((pudo) => [pudo.coordinates.longitude, pudo.coordinates.latitude]),
  ];
  let outboundMetersByIndex;
  let inboundMetersByIndex;
  if (provider === "google_maps") {
    const addressPoint = { latitude: address.latitude, longitude: address.longitude };
    const pudoPoints = candidates.map((pudo) => ({ latitude: pudo.coordinates.latitude, longitude: pudo.coordinates.longitude }));
    const [outbound, inbound] = await Promise.all([
      googleMatrix({ origins: [addressPoint], destinations: pudoPoints, apiKey: googleMapsApiKey, fetchImpl }),
      googleMatrix({ origins: pudoPoints, destinations: [addressPoint], apiKey: googleMapsApiKey, fetchImpl }),
    ]);
    outboundMetersByIndex = candidates.map((_, index) =>
      outbound.find((item) => item.originIndex === 0 && item.destinationIndex === index && item.condition === "ROUTE_EXISTS")?.distanceMeters ?? null);
    inboundMetersByIndex = candidates.map((_, index) =>
      inbound.find((item) => item.originIndex === index && item.destinationIndex === 0 && item.condition === "ROUTE_EXISTS")?.distanceMeters ?? null);
  } else if (provider === "openrouteservice") {
    const key = requireApiKey(apiKey);
    const candidateIndexes = candidates.map((_, index) => String(index + 1));
    const requestMatrix = async (sources, destinations) => {
      const response = await fetchImpl(MATRIX_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: key, Accept: "application/json" },
        body: JSON.stringify({ locations, sources, destinations, metrics: ["distance"], units: "m" }),
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      return providerJson(response, "MATRIX");
    };
    const [outbound, inbound] = await Promise.all([
      requestMatrix(["0"], candidateIndexes),
      requestMatrix(candidateIndexes, ["0"]),
    ]);
    const outboundRow = outbound?.distances?.[0];
    const inboundRows = inbound?.distances;
    if (!Array.isArray(outboundRow) || !Array.isArray(inboundRows) || inboundRows.length !== candidates.length) {
      throw providerError("OPENROUTESERVICE_INVALID_MATRIX", "OpenRouteService did not return complete PUDO road-distance comparisons.");
    }
    outboundMetersByIndex = outboundRow;
    inboundMetersByIndex = inboundRows.map((row) => Array.isArray(row) ? row[0] : null);
  } else {
    throw new TypeError("Select OpenRouteService or Google Maps for PUDO road-distance comparison.");
  }
  return Object.freeze(candidates.map((pudo, index) => {
    const outboundMeters = outboundMetersByIndex[index];
    const inboundMeters = inboundMetersByIndex[index];
    const reachable = typeof outboundMeters === "number" && Number.isFinite(outboundMeters) && outboundMeters > 0 &&
      typeof inboundMeters === "number" && Number.isFinite(inboundMeters) && inboundMeters > 0;
    return Object.freeze({
      locationId: pudo.locationId,
      name: typeof pudo.name === "string" ? pudo.name : "",
      outboundDistanceMeters: reachable ? Math.round(outboundMeters) : null,
      returnDistanceMeters: reachable ? Math.round(inboundMeters) : null,
      roundTripDistanceMeters: reachable ? Math.round(outboundMeters + inboundMeters) : null,
      reachable,
    });
  }).filter((item) => item.reachable)
    .sort((left, right) => left.roundTripDistanceMeters - right.roundTripDistanceMeters || left.locationId.localeCompare(right.locationId)));
}

export const OPENROUTESERVICE_GEOCODE_ENDPOINT = GEOCODE_ENDPOINT;
export const OPENROUTESERVICE_MATRIX_ENDPOINT = MATRIX_ENDPOINT;
