import test from "node:test";
import assert from "node:assert/strict";
import { assertRoadRouteSnapshot, assertTransportPricingConfiguration, calculateTransportCharge } from "../lib/shipment/transport-pricing.mjs";

const configuration = { ratePerKm: 500, documentRatePerKm: 20, parcelRatePerKm: 30, boxRatePerKm: 40, weightRatePerKgPerKm: 5, collectionPudoFee: 1000, deliveryPudoFee: 1500 };
const packages = [{ packageType: "parcel", weightKg: 2, quantity: 1 }];
const roadRoute = {
  method: "road_network",
  provider: "staging-test-provider",
  providerRouteReference: "route-test-001",
  distanceMeters: 10_000,
  originEndpointRef: "pudoLocations/origin-1",
  destinationEndpointRef: "pudoLocations/destination-1",
  retrievedAt: "2026-11-29T12:00:00.000Z",
};

test("validates the simple Admin transport pricing configuration", () => {
  assert.deepEqual(assertTransportPricingConfiguration(configuration), configuration);
  assert.throws(() => assertTransportPricingConfiguration({ ...configuration, expression: "distance * rate" }), /unsupported field/);
  assert.throws(() => assertTransportPricingConfiguration({ ...configuration, ratePerKm: 0 }), /non-negative amount/);
});

test("calculates GeoMap road distance plus both PUDO fees and 10% on the whole subtotal", () => {
  const result = calculateTransportCharge({ roadRoute, configuration, packages, originIsPudo: true, destinationIsPudo: true });
  assert.equal(result.roadDistanceKm, 10);
  assert.equal(result.distanceCharge, 5000);
  assert.equal(result.packageDistanceCharge, 300);
  assert.equal(result.weightCharge, 100);
  assert.equal(result.subtotal, 7900);
  assert.equal(result.tenPercent, 790);
  assert.equal(result.total, 8690);
});

test("applies the configured document, parcel and box rates in addition to the base rate", () => {
  const result = calculateTransportCharge({
    roadRoute, configuration,
    packages: [
      { packageType: "document", weightKg: 0.5, quantity: 2 },
      { packageType: "parcel", weightKg: 2, quantity: 1 },
      { packageType: "box", weightKg: 4, quantity: 1 },
    ],
  });
  assert.equal(result.distanceCharge, 5000);
  assert.equal(result.packageDistanceCharge, 1100);
  assert.equal(result.totalWeightKg, 7);
  assert.equal(result.weightCharge, 350);
  assert.equal(result.subtotal, 6450);
  assert.equal(result.total, 7095);
});

test("does not charge a PUDO fee when the corresponding endpoint is an address", () => {
  const result = calculateTransportCharge({ roadRoute, configuration, packages, originIsPudo: false, destinationIsPudo: true });
  assert.equal(result.subtotal, 6900);
  assert.equal(result.total, 7590);
});

test("rejects a bare distance number so straight-line or manual distances cannot enter pricing", () => {
  assert.throws(() => calculateTransportCharge({ roadRoute: 10, configuration, packages }), /GeoMap road-route result is required/);
});

test("rejects a route that is not provider-generated road-network evidence", () => {
  assert.throws(() => assertRoadRouteSnapshot({ ...roadRoute, method: "straight_line" }), /Only a provider-generated road-network route/);
  assert.throws(() => assertRoadRouteSnapshot({ ...roadRoute, method: "manual" }), /Only a provider-generated road-network route/);
});

test("rejects missing, invalid or unbound GeoMap road routes", () => {
  assert.throws(() => calculateTransportCharge({ roadRoute: null, configuration, packages }), /GeoMap road-route result is required/);
  assert.throws(() => calculateTransportCharge({ roadRoute: { ...roadRoute, distanceMeters: 0 }, configuration, packages }), /positive finite road distance/);
  assert.throws(() => calculateTransportCharge({ roadRoute: { ...roadRoute, destinationEndpointRef: "pudoLocations/origin-1" }, configuration, packages }), /must be different/);
  assert.throws(() => calculateTransportCharge({ roadRoute, configuration: null, packages }), /configuration/);
  assert.throws(() => calculateTransportCharge({ roadRoute, configuration, packages: [] }), /at least one classified package/i);
});

test("accepts both supported routing providers and rejects unknown providers", () => {
  assert.equal(assertTransportPricingConfiguration({ ...configuration, routingProvider: "openrouteservice" }).routingProvider, "openrouteservice");
  assert.equal(assertTransportPricingConfiguration({ ...configuration, routingProvider: "google_maps" }).routingProvider, "google_maps");
  assert.throws(() => assertTransportPricingConfiguration({ ...configuration, routingProvider: "unknown" }), /Routing provider/);
});
