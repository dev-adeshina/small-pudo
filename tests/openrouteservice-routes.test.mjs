import test from "node:test";
import assert from "node:assert/strict";
import { computeOpenRouteServiceRoadRoute } from "../lib/server/openrouteservice-routes.mjs";

test("OpenRouteService uses driving coordinates and returns provider-bound road distance", async () => {
  let request;
  const result = await computeOpenRouteServiceRoadRoute({
    originCoordinates: { latitude: 6.5, longitude: 3.3 },
    destinationCoordinates: { latitude: 4.8, longitude: 7.0 },
    originEndpointRef: "pudoLocations/origin",
    destinationEndpointRef: "pudoLocations/destination",
    apiKey: "test-key",
    now: () => new Date("2026-11-29T12:00:00.000Z"),
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ features: [{ properties: { summary: { distance: 620123.4 } } }] }) };
    },
  });
  assert.equal(request.url, "https://api.heigit.org/openrouteservice/v2/directions/driving-car");
  assert.equal(request.options.headers.Authorization, "test-key");
  assert.deepEqual(JSON.parse(request.options.body).coordinates, [[3.3, 6.5], [7, 4.8]]);
  assert.equal(result.provider, "openrouteservice_directions");
  assert.equal(result.method, "road_network");
  assert.equal(result.distanceMeters, 620123);
  assert.equal(result.originEndpointRef, "pudoLocations/origin");
  assert.equal(result.destinationEndpointRef, "pudoLocations/destination");
});

test("OpenRouteService rejects missing keys, invalid coordinates and no-route responses", async () => {
  const base = {
    originCoordinates: { latitude: 6.5, longitude: 3.3 },
    destinationCoordinates: { latitude: 4.8, longitude: 7 },
    originEndpointRef: "origin",
    destinationEndpointRef: "destination",
  };
  await assert.rejects(() => computeOpenRouteServiceRoadRoute({ ...base, apiKey: "" }), { code: "OPENROUTESERVICE_NOT_CONFIGURED" });
  await assert.rejects(() => computeOpenRouteServiceRoadRoute({ ...base, originCoordinates: { latitude: 100, longitude: 3 }, apiKey: "x" }), /valid WGS84/);
  await assert.rejects(() => computeOpenRouteServiceRoadRoute({
    ...base, apiKey: "x", fetchImpl: async () => ({ ok: true, json: async () => ({ features: [] }) }),
  }), { code: "OPENROUTESERVICE_NO_ROUTE" });
});
