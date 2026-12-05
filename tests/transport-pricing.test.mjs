import test from "node:test";
import assert from "node:assert/strict";
import { assertAddressTransportPricingConfiguration, calculateAddressTransportCharge } from "../lib/shipment/address-transport-pricing.mjs";

const configuration = {
  routingProvider: "google_maps",
  baseRatePerKm: 500,
  packageRatesPerKgPerKm: { parcel: 700, box: 850 },
  volumetricDivisorCm3PerKg: 5000,
};
const roadRoute = {
  method: "road_network",
  provider: "google_maps_routes_v2",
  distanceMeters: 10_000,
  originEndpointRef: "pudoLocations/origin-1",
  destinationEndpointRef: "pudoLocations/destination-1",
  retrievedAt: "2026-11-29T12:00:00.000Z",
};

test("validates the current parcel-based Admin pricing configuration", () => {
  assert.deepEqual(assertAddressTransportPricingConfiguration(configuration), configuration);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, ratePerKm: 500 }), /unsupported field/);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, baseRatePerKm: 0 }), /positive number/);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, volumetricDivisorCm3PerKg: 0 }), /positive number/);
});

test("prices documents using the default rate per billable road kilometre", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ parcelId: "document-1", packageType: "document", declaredWeight: 2, weightUnit: "kg" }],
  });
  assert.equal(result.centralTransportTotal, 5000);
  assert.equal(result.parcelCharges[0].chargeableWeightKg, null);
  assert.equal(result.subtotal, 5000);
  assert.equal(result.total, 5500);
});

test("prices packages using package rate, chargeable weight and road kilometres", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{
      parcelId: "parcel-1", packageType: "parcel", declaredWeight: 2, weightUnit: "kg",
      dimensions: { length: 20, width: 20, height: 20, unit: "cm" },
    }],
  });
  assert.equal(result.centralTransportTotal, 14_000);
  assert.equal(result.parcelCharges[0].chargeableWeightKg, 2);
  assert.equal(result.total, 15_400);
});

test("adds partner collection and receiving fees before applying the single 10 percent uplift", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ packageType: "document" }],
    originCollectionFee: 1000,
    destinationReceivingFee: 1500,
  });
  assert.equal(result.centralTransportTotal, 5000);
  assert.equal(result.subtotal, 7500);
  assert.equal(result.upliftAmount, 750);
  assert.equal(result.total, 8250);
});

test("rejects straight-line routes and packages without physical dimensions", () => {
  assert.throws(() => calculateAddressTransportCharge({
    roadRoute: { ...roadRoute, method: "straight_line" }, configuration,
    parcels: [{ packageType: "document" }],
  }), /road-network/);
  assert.throws(() => calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ packageType: "parcel", declaredWeight: 2, weightUnit: "kg" }],
  }), /dimensions are required/);
});
