import test from "node:test";
import assert from "node:assert/strict";
import { computeGoogleRoadRoute, GOOGLE_MAPS_ROUTES_ENDPOINT } from "../lib/server/google-maps-routes.mjs";

const originCoordinates = { latitude: 6.5432, longitude: 3.3841 };
const destinationCoordinates = { latitude: 4.830316, longitude: 7.0035639 };
const base = {
  originCoordinates,
  destinationCoordinates,
  originEndpointRef: "pudoLocations/origin-123",
  destinationEndpointRef: "pudoLocations/destination-456",
  apiKey: "test-server-key",
  now: () => new Date("2026-11-29T12:00:00.000Z"),
};

test("Google Routes request returns a road-network snapshot bound to exact endpoints", async () => {
  let requestedUrl;
  let requestedOptions;
  const result = await computeGoogleRoadRoute({
    ...base,
    fetchImpl: async (url, options) => {
      requestedUrl = url;
      requestedOptions = options;
      return { ok: true, json: async () => ({ routes: [{ distanceMeters: 620000 }] }) };
    },
  });

  assert.equal(requestedUrl, GOOGLE_MAPS_ROUTES_ENDPOINT);
  assert.equal(requestedOptions.method, "POST");
  assert.equal(requestedOptions.headers["X-Goog-Api-Key"], "test-server-key");
  assert.equal(requestedOptions.headers["X-Goog-FieldMask"], "routes.distanceMeters");
  const body = JSON.parse(requestedOptions.body);
  assert.equal(body.travelMode, "DRIVE");
  assert.equal(body.routingPreference, "TRAFFIC_UNAWARE");
  assert.deepEqual(body.origin.location.latLng, originCoordinates);
  assert.deepEqual(body.destination.location.latLng, destinationCoordinates);
  assert.deepEqual(result, {
    method: "road_network",
    provider: "google_maps_routes_v2",
    distanceMeters: 620000,
    originEndpointRef: "pudoLocations/origin-123",
    destinationEndpointRef: "pudoLocations/destination-456",
    originCoordinates,
    destinationCoordinates,
    retrievedAt: "2026-11-29T12:00:00.000Z",
  });
});

test("Google Routes refuses to run without a server API key", async () => {
  await assert.rejects(
    computeGoogleRoadRoute({ ...base, apiKey: "" }),
    (error) => error.code === "GOOGLE_MAPS_NOT_CONFIGURED",
  );
});

test("Google Routes rejects invalid coordinates before making a request", async () => {
  let called = false;
  await assert.rejects(
    computeGoogleRoadRoute({
      ...base,
      originCoordinates: { latitude: 91, longitude: 3 },
      fetchImpl: async () => { called = true; },
    }),
    /valid WGS84/,
  );
  assert.equal(called, false);
});

test("Google Routes fails closed when Google returns no route", async () => {
  await assert.rejects(
    computeGoogleRoadRoute({
      ...base,
      fetchImpl: async () => ({ ok: true, json: async () => ({ routes: [] }) }),
    }),
    (error) => error.code === "GOOGLE_MAPS_NO_ROUTE",
  );
});

test("Google Routes maps quota failures to a controlled error", async () => {
  await assert.rejects(
    computeGoogleRoadRoute({
      ...base,
      fetchImpl: async () => ({ ok: false, status: 429 }),
    }),
    (error) => error.code === "GOOGLE_MAPS_RATE_LIMITED",
  );
});

test("Google Routes rejects an unbound or identical endpoint pair", async () => {
  await assert.rejects(
    computeGoogleRoadRoute({ ...base, destinationEndpointRef: base.originEndpointRef }),
    /Distinct exact shipment endpoint references/,
  );
});
