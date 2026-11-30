import test from "node:test";
import assert from "node:assert/strict";
import { assertAddressTransportPricingConfiguration, calculateAddressTransportCharge } from "../lib/shipment/address-transport-pricing.mjs";

const configuration = {
  routingProvider: "openrouteservice",
  baseRatePerKm: 50,
  packageRatesPerKgPerKm: { box: 55 },
  volumetricDivisorCm3PerKg: 5000,
};
const roadRoute = {
  method: "road_network", provider: "openrouteservice_directions", distanceMeters: 127146,
  originEndpointRef: "pudoLocations/origin-1", destinationEndpointRef: "pudoLocations/destination-1",
  retrievedAt: "2026-11-30T21:26:22.999Z",
};

test("validates Admin-configurable base, package and volumetric rates", () => {
  assert.deepEqual(assertAddressTransportPricingConfiguration(configuration), configuration);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, unknown: 1 }), /unsupported field/);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, baseRatePerKm: 0 }), /positive number/);
  assert.throws(() => assertAddressTransportPricingConfiguration({ ...configuration, volumetricDivisorCm3PerKg: -1 }), /positive number/);
});

test("prices documents at default base rate per road kilometre without weight multiplication", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ parcelId: "doc-1", packageType: "document", declaredWeight: 2, weightUnit: "kg", quantity: 1 }],
  });
  assert.equal(result.parcelCharges[0].amount, 6357.3);
  assert.equal(result.parcelCharges[0].chargeableWeightKg, null);
  assert.equal(result.total, 6993.03);
});

test("package-specific rate replaces the default and multiplies chargeable weight by road km", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ parcelId: "box-1", packageType: "box", declaredWeight: 2, weightUnit: "kg", dimensions: { length: 20, width: 20, height: 20, unit: "cm" } }],
  });
  assert.equal(result.parcelCharges[0].ratePerKgPerKm, 55);
  assert.equal(result.parcelCharges[0].actualWeightKg, 2);
  assert.equal(result.parcelCharges[0].volumetricWeightKg, 1.6);
  assert.equal(result.parcelCharges[0].chargeableWeightKg, 2);
  assert.equal(result.total, 15384.666);
});

test("does not multiply an inspected parcel charge by the item quantity inside that parcel", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ packageType: "box", declaredWeight: 2, weightUnit: "kg", dimensions: { length: 20, width: 20, height: 20, unit: "cm" }, quantity: 5 }],
  });
  assert.equal(result.parcelCharges[0].quantity, 5);
  assert.equal(result.total, 15384.666);
});

test("uses volumetric weight when it exceeds actual weight and normalizes inches to centimetres", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ packageType: "box", declaredWeight: 1, weightUnit: "kg", dimensions: { length: 20, width: 20, height: 20, unit: "in" } }],
  });
  assert.equal(result.parcelCharges[0].volumetricWeightKg, 26.2193024);
  assert.equal(result.parcelCharges[0].chargeableWeightKg, 26.2193024);
});

test("falls back to default base rate for packages without an override", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [{ packageType: "parcel", declaredWeight: 2, weightUnit: "kg", dimensions: { length: 10, width: 10, height: 10, unit: "cm" } }],
  });
  assert.equal(result.parcelCharges[0].ratePerKgPerKm, 50);
  assert.equal(result.total, 13986.06);
});

test("calculates each parcel independently and sums all parcel charges", () => {
  const result = calculateAddressTransportCharge({
    roadRoute, configuration,
    parcels: [
      { parcelId: "doc", packageType: "document" },
      { parcelId: "box", packageType: "box", declaredWeight: 2, weightUnit: "kg", dimensions: { length: 10, width: 10, height: 10, unit: "cm" } },
    ],
  });
  assert.equal(result.parcelCharges.length, 2);
  assert.equal(result.total, 22377.696);
});

test("allows declared measurements for estimates but rejects them for final pricing", () => {
  const parcels = [{ packageType: "box", declaredWeight: 2, weightUnit: "kg", dimensions: { length: 10, width: 10, height: 10, unit: "cm" }, measurementBasis: "declared" }];
  assert.equal(calculateAddressTransportCharge({ roadRoute, configuration, parcels, pricingBasis: "estimate" }).pricingBasis, "estimate");
  assert.throws(() => calculateAddressTransportCharge({ roadRoute, configuration, parcels, pricingBasis: "final" }), /physically inspected measurements/);
  assert.equal(calculateAddressTransportCharge({ roadRoute, configuration, parcels: [{ ...parcels[0], measurementBasis: "measured", actualWeight: 1.5 }], pricingBasis: "final" }).pricingBasis, "final");
});

test("prices Address-to-PUDO transport only on the inter-PUDO leg while retaining collection legs as evidence", () => {
  const legs = [
    { ...roadRoute, distanceMeters: 1800, originEndpointRef: "pudoLocations/collection", destinationEndpointRef: "addressBook/sender" },
    { ...roadRoute, distanceMeters: 1900, originEndpointRef: "addressBook/sender", destinationEndpointRef: "pudoLocations/collection" },
    { ...roadRoute, distanceMeters: 4200, originEndpointRef: "pudoLocations/collection", destinationEndpointRef: "pudoLocations/destination" },
  ];
  const aggregate = {
    ...roadRoute,
    distanceMeters: 7900,
    originEndpointRef: "addressBook/sender",
    destinationEndpointRef: "pudoLocations/destination",
    legs,
  };
  const result = calculateAddressTransportCharge({
    roadRoute: aggregate,
    transportRoadRoute: legs[2],
    configuration,
    parcels: [{ packageType: "document" }],
  });
  assert.equal(result.roadDistanceKm, 7.9);
  assert.equal(result.transportDistanceKm, 4.2);
  assert.equal(result.transportRoadRoute.originEndpointRef, "pudoLocations/collection");
  assert.equal(result.transportRoadRoute.destinationEndpointRef, "pudoLocations/destination");
  assert.equal(result.total, 231);
});

test("rejects invalid road distance and missing package dimensions", () => {
  assert.throws(() => calculateAddressTransportCharge({ roadRoute: { ...roadRoute, distanceMeters: 0 }, configuration, parcels: [{ packageType: "document" }] }), /positive finite road distance/);
  assert.throws(() => calculateAddressTransportCharge({ roadRoute, configuration, parcels: [{ packageType: "box", declaredWeight: 1 }] }), /dimensions are required/);
});


test("includes no PUDO service fee unless explicitly supplied, but applies the 10 percent customer uplift", () => {
  const result = calculateAddressTransportCharge({
    roadRoute,
    configuration,
    parcels: [{ packageType: "document" }],
  });
  assert.equal(result.centralTransportTotal, 6357.3);
  assert.equal(result.subtotal, 6357.3);
  assert.equal(result.upliftAmount, 635.73);
  assert.equal(result.total, 6993.03);
  assert.equal(Object.hasOwn(result, "collectionPudoFee"), false);
  assert.equal(Object.hasOwn(result, "deliveryPudoFee"), false);
});

test("revalidates a saved inter-PUDO route snapshot including its derived kilometre field", () => {
  const result = calculateAddressTransportCharge({
    roadRoute,
    transportRoadRoute: { ...roadRoute, distanceKm: roadRoute.distanceMeters / 1000 },
    configuration,
    parcels: [{ packageType: "document" }],
  });
  assert.equal(result.transportDistanceKm, 127.146);
});


test("adds origin collection and destination receiving fees before applying the 10 percent uplift", () => {
  const result = calculateAddressTransportCharge({
    roadRoute,
    configuration,
    parcels: [{ packageType: "document" }],
    originCollectionFee: 950,
    destinationReceivingFee: 1250,
  });
  assert.equal(result.centralTransportTotal, 6357.3);
  assert.equal(result.originCollectionFee, 950);
  assert.equal(result.destinationReceivingFee, 1250);
  assert.equal(result.subtotal, 8557.3);
  assert.equal(result.upliftPercent, 10);
  assert.equal(result.upliftAmount, 855.73);
  assert.equal(result.total, 9413.03);
});
