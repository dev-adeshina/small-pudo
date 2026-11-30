import test from "node:test";
import assert from "node:assert/strict";
import {
  OPENROUTESERVICE_GEOCODE_ENDPOINT,
  OPENROUTESERVICE_MATRIX_ENDPOINT,
  rankPudosByRoundTripRoadDistance,
  searchOpenRouteServiceAddressCandidates,
} from "../lib/server/openrouteservice-address-routing.mjs";

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return payload; } };
}

test("geocodes a Nigerian address into selectable candidates without treating a candidate as confirmed", async () => {
  let requested;
  const candidates = await searchOpenRouteServiceAddressCandidates({
    query: "12 Example Street, Surulere, Lagos, Nigeria",
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      requested = { url: String(url), options };
      return response({ features: [
        { geometry: { coordinates: [3.35, 6.5] }, properties: { gid: "osm:address:1", label: "12 Example Street, Lagos, Nigeria", country_a: "NGA", confidence: 0.9, locality: "Lagos", region: "Lagos" } },
        { geometry: { coordinates: [2.1, 6.4] }, properties: { label: "Other country", country_a: "BEN" } },
      ] });
    },
  });
  assert.equal(requested.url.startsWith(OPENROUTESERVICE_GEOCODE_ENDPOINT), true);
  assert.equal(new URL(requested.url).searchParams.get("boundary.country"), "NG");
  assert.equal(requested.options.headers.Authorization, "test-key");
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].coordinates, { longitude: 3.35, latitude: 6.5 });
  assert.equal(candidates[0].source, "openrouteservice_geocoder");
});

test("rejects incomplete address text and does not geocode an unqualified short query", async () => {
  await assert.rejects(
    searchOpenRouteServiceAddressCandidates({ query: "Lagos", apiKey: "test-key", fetchImpl: async () => response({ features: [] }) }),
    /complete street address/,
  );
});

test("ranks eligible PUDOs by outbound plus return road distance, not straight-line distance", async () => {
  const requests = [];
  const ranked = await rankPudosByRoundTripRoadDistance({
    addressCoordinates: { latitude: 6.5, longitude: 3.35 },
    pudos: [
      { locationId: "pudo-b", name: "B", coordinates: { latitude: 6.51, longitude: 3.36 } },
      { locationId: "pudo-a", name: "A", coordinates: { latitude: 6.52, longitude: 3.37 } },
      { locationId: "pudo-c", name: "C", coordinates: { latitude: 6.53, longitude: 3.38 } },
    ],
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), body: JSON.parse(options.body) });
      if (requests.length === 1) return response({ distances: [[1200, 1800, null]] });
      return response({ distances: [[1300], [900], [700]] });
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, OPENROUTESERVICE_MATRIX_ENDPOINT);
  assert.deepEqual(requests[0].body.sources, ["0"]);
  assert.deepEqual(requests[0].body.destinations, ["1", "2", "3"]);
  assert.deepEqual(ranked.map((item) => item.locationId), ["pudo-b", "pudo-a"]);
  assert.equal(ranked[0].outboundDistanceMeters, 1200);
  assert.equal(ranked[0].returnDistanceMeters, 1300);
  assert.equal(ranked[0].roundTripDistanceMeters, 2500);
  assert.equal(ranked[1].roundTripDistanceMeters, 2700);
});

test("rejects matrix calls with invalid endpoints or incomplete responses", async () => {
  await assert.rejects(
    rankPudosByRoundTripRoadDistance({
      addressCoordinates: { latitude: 6, longitude: 3 },
      pudos: [{ locationId: "pudo-1", coordinates: { latitude: 7, longitude: 4 } }],
      apiKey: "test-key",
      fetchImpl: async () => response({ distances: [] }),
    }),
    /complete PUDO road-distance comparisons/,
  );
});

test("requires server-side provider credentials", async () => {
  await assert.rejects(
    searchOpenRouteServiceAddressCandidates({ query: "12 Example Street, Lagos, Nigeria", apiKey: "" }),
    /not configured/,
  );
});
