import test from "node:test";
import assert from "node:assert/strict";
import { calculateLandingRouteEstimate } from "../lib/shipment/landing-route-estimate.mjs";

const route = {
  method: "road_network", provider: "openrouteservice_directions",
  distanceMeters: 100000, originEndpointRef: "origin", destinationEndpointRef: "destination",
  originCoordinates: { latitude: 6.5, longitude: 3.3 },
  destinationCoordinates: { latitude: 7.3, longitude: 3.9 },
  retrievedAt: "2026-12-03T10:00:00.000Z",
};

test("landing document estimate uses the published per-kilometre rate and 10% uplift without PUDO fees", () => {
  const result = calculateLandingRouteEstimate({
    roadRoute: route,
    configuration: { routingProvider: "openrouteservice", baseRatePerKm: 128, packageRatesPerKgPerKm: {}, volumetricDivisorCm3PerKg: 5000 },
    parcel: { packageType: "document" },
  });
  assert.equal(result.distanceKm, 100);
  assert.equal(result.transportBeforeUpliftNgn, 12800);
  assert.equal(result.estimatedTransportNgn, 14080);
  assert.equal(result.includesPudoServiceFees, false);
});

test("landing package estimate uses chargeable weight from actual and volumetric measurements", () => {
  const result = calculateLandingRouteEstimate({
    roadRoute: route,
    configuration: { routingProvider: "openrouteservice", baseRatePerKm: 128, packageRatesPerKgPerKm: { parcel: 5 }, volumetricDivisorCm3PerKg: 5000 },
    parcel: { packageType: "parcel", declaredWeight: 1, weightUnit: "kg", dimensions: { length: 50, width: 40, height: 30, unit: "cm" } },
  });
  assert.equal(result.transportBeforeUpliftNgn, 6000);
  assert.equal(result.estimatedTransportNgn, 6600);
  assert.equal(result.includesPudoServiceFees, false);
});
