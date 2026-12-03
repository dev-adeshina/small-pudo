import test from "node:test";
import assert from "node:assert/strict";
import { calculateAddressTransportCharge } from "../lib/shipment/address-transport-pricing.mjs";
import { buildAddressPricingParcels, calculateSavedAddressRouteCharge, validatePudoServiceFeeSnapshot } from "../lib/shipment/saved-route-pricing.mjs";

const route = {
  method: "road_network", provider: "openrouteservice_directions", distanceMeters: 10000,
  originEndpointRef: "pudoLocations/origin", destinationEndpointRef: "pudoLocations/destination",
  originCoordinates: { latitude: 6.5, longitude: 3.3 }, destinationCoordinates: { latitude: 7.3, longitude: 3.9 },
  retrievedAt: "2026-11-30T12:00:00.000Z",
};
const configuration = { routingProvider: "openrouteservice", baseRatePerKm: 500, packageRatesPerKgPerKm: { parcel: 700 }, volumetricDivisorCm3PerKg: 5000 };
const parcels = [{ parcelId: "parcel-1", packageType: "parcel", actualWeight: 2, weightUnit: "kg", dimensions: { length: 20, width: 20, height: 20, unit: "cm" }, measurementBasis: "measured" }];

test("builds final pricing inputs only from locked, attributed and photographed intake measurements", () => {
  const built = buildAddressPricingParcels([{
    parcelId: "parcel-1",
    data: {
      packageType: "parcel", quantity: 1,
      intakeMeasurements: {
        measuredWeight: 2, weightUnit: "kg",
        dimensions: { length: 20, width: 20, height: 20, unit: "cm" },
        measuredAt: "2026-11-30T11:00:00.000Z",
        measuredBy: { id: "worker-1" }, photoEvidenceRefs: ["photo-1"],
      },
      measurementReview: { status: "closed", lockedAt: "2026-11-30T11:30:00.000Z" },
    },
  }], "final");
  assert.equal(built[0].actualWeight, 2);
  assert.equal(built[0].measurementBasis, "measured");
  assert.throws(() => buildAddressPricingParcels([{
    parcelId: "parcel-1", data: { packageType: "parcel", intakeMeasurements: {}, measurementReview: {} },
  }], "final"), /locked physical parcel measurements/);
  assert.throws(() => buildAddressPricingParcels([{
    parcelId: "document-1", data: { packageType: "document", intakeMeasurements: {}, measurementReview: {} },
  }], "final"), /locked physical parcel measurements/);
});

test("rejects stale or mismatched PUDO partner fee versions", () => {
  const current = { collectionFeeNgn: 950, receivingFeeNgn: 1250, originAddressCollectionFeeNgn: 300, originDispatchFeeNgn: 200, destinationProviderCollectionFeeNgn: 250, destinationAddressDeliveryFeeNgn: 400, version: 3, currency: "NGN", configuredByType: "pudo_partner", configuredBy: "partner-1" };
  const saved = { locationId: "origin", feeType: "collection", amountNgn: 950, originAddressCollectionFeeNgn: 300, originDispatchFeeNgn: 200, destinationProviderCollectionFeeNgn: 250, destinationAddressDeliveryFeeNgn: 400, version: 3, currency: "NGN", configuredBy: "partner-1", configuredByType: "pudo_partner" };
  assert.deepEqual(validatePudoServiceFeeSnapshot(current, saved, "origin", "collection", "partner-1"), { amountNgn: 950, version: 3 });
  assert.throws(() => validatePudoServiceFeeSnapshot({ ...current, version: 4 }, saved, "origin", "collection", "partner-1"), /missing or stale/);
  assert.throws(() => validatePudoServiceFeeSnapshot({ ...current, originDispatchFeeNgn: 300 }, saved, "origin", "collection", "partner-1"), /missing or stale/);
  assert.throws(() => validatePudoServiceFeeSnapshot(current, saved, "destination", "collection", "partner-1"), /missing or stale/);
});

test("recalculates the complete customer total from saved route, parcel rates and partner fees", () => {
  const feeSnapshot = {
    origin: { locationId: "origin", feeType: "collection", amountNgn: 950, originAddressCollectionFeeNgn: 300, originDispatchFeeNgn: 200, destinationProviderCollectionFeeNgn: 250, destinationAddressDeliveryFeeNgn: 400, version: 3, currency: "NGN" },
    destination: { locationId: "destination", feeType: "receiving", amountNgn: 1250, originAddressCollectionFeeNgn: 300, originDispatchFeeNgn: 200, destinationProviderCollectionFeeNgn: 250, destinationAddressDeliveryFeeNgn: 400, version: 2, currency: "NGN" },
  };
  const calculated = calculateAddressTransportCharge({
    roadRoute: route, configuration, parcels, pricingBasis: "final",
    originCollectionFee: 950, destinationReceivingFee: 1250,
    originAddressCollectionFee: 300, destinationAddressDeliveryFee: 400,
  });
  const savedPricing = {
    ...calculated,
    pricingBasis: "final",
    pricingProfileId: "profile-1",
    configurationVersionId: "version-1",
    packageRatesPerKgPerKm: configuration.packageRatesPerKgPerKm,
    transportRoute: route,
    pudoServiceFeeSnapshot: feeSnapshot,
  };
  const charge = calculateSavedAddressRouteCharge({
    route, pricing: savedPricing, configuration, parcels,
    originFee: 950, destinationFee: 1250,
  });
  assert.equal(charge.total, calculated.total);
  assert.equal(charge.originCollectionFee, 950);
  assert.equal(charge.destinationReceivingFee, 1250);
  assert.equal(charge.originAddressCollectionFee, 300);
  assert.equal(charge.destinationAddressDeliveryFee, 400);
  assert.equal(charge.optionalPudoServiceFeesTotal, 700);
  assert.equal(charge.upliftPercent, 10);
});

test("includes only customer-selected provider dispatch and station collection fees in saved quotation pricing", () => {
  const serviceOptions = { originProviderHandover: "pudo_dispatch", destinationProviderHandover: "pudo_collection" };
  const selectedCharge = calculateAddressTransportCharge({
    roadRoute: route, configuration, parcels, pricingBasis: "final",
    originCollectionFee: 950, destinationReceivingFee: 1250,
    originDispatchFee: 200, destinationProviderCollectionFee: 250,
  });
  const pricing = {
    ...selectedCharge, pricingBasis: "final", packageRatesPerKgPerKm: configuration.packageRatesPerKgPerKm,
    transportRoute: route, pudoServiceFeeSnapshot: { origin: {}, destination: {} }, serviceOptions,
  };
  const recalculated = calculateSavedAddressRouteCharge({
    route, pricing, configuration, parcels, originFee: 950, destinationFee: 1250, serviceOptions,
  });
  assert.equal(recalculated.originDispatchFee, 200);
  assert.equal(recalculated.destinationProviderCollectionFee, 250);
  assert.equal(recalculated.optionalPudoServiceFeesTotal, 450);
  assert.throws(() => calculateSavedAddressRouteCharge({
    route, pricing, configuration, parcels, originFee: 950, destinationFee: 1250,
    serviceOptions: { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" },
  }), /does not match the shipment's selected provider handover arrangements/);
});
