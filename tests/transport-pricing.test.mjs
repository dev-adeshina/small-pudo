import test from "node:test";
import assert from "node:assert/strict";
import { assertTransportPricingConfiguration, calculateTransportCharge } from "../lib/shipment/transport-pricing.mjs";

const configuration = { ratePerKm: 500, collectionPudoFee: 1000, deliveryPudoFee: 1500 };

test("validates the simple Admin transport pricing configuration", () => {
  assert.deepEqual(assertTransportPricingConfiguration(configuration), configuration);
  assert.throws(() => assertTransportPricingConfiguration({ ...configuration, expression: "distance * rate" }), /unsupported field/);
  assert.throws(() => assertTransportPricingConfiguration({ ...configuration, ratePerKm: 0 }), /non-negative amount/);
});

test("calculates road-distance charge plus both PUDO fees and 10% on the whole subtotal", () => {
  const result = calculateTransportCharge({ roadDistanceKm: 10, configuration, collectionPudo: true, deliveryPudo: true });
  assert.equal(result.distanceCharge, 5000);
  assert.equal(result.subtotal, 7500);
  assert.equal(result.tenPercent, 750);
  assert.equal(result.total, 8250);
});

test("does not charge a PUDO fee when the endpoint is an address", () => {
  const result = calculateTransportCharge({ roadDistanceKm: 10, configuration, collectionPudo: false, deliveryPudo: true });
  assert.equal(result.subtotal, 6500);
  assert.equal(result.total, 7150);
});

test("rejects missing or invalid GeoMap road distance", () => {
  assert.throws(() => calculateTransportCharge({ roadDistanceKm: 0, configuration }), /positive finite/);
  assert.throws(() => calculateTransportCharge({ roadDistanceKm: 10, configuration: null }), /configuration/);
});
