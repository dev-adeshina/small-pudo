import { calculateAddressTransportCharge } from "./address-transport-pricing.mjs";

/**
 * Landing-page estimate: reuse the canonical transport calculation, but
 * deliberately omit partner PUDO fees because no operational PUDO has been
 * selected yet. The result is an indicative intercity transport component,
 * never a payable quote.
 */
export function calculateLandingRouteEstimate({ roadRoute, configuration, parcel }) {
  const charge = calculateAddressTransportCharge({
    roadRoute,
    transportRoadRoute: roadRoute,
    configuration,
    parcels: [{ ...parcel, quantity: 1, measurementBasis: "declared" }],
    originCollectionFee: 0,
    destinationReceivingFee: 0,
    upliftRate: 0.10,
    pricingBasis: "estimate",
  });
  return Object.freeze({
    currency: "NGN",
    distanceKm: charge.transportDistanceKm,
    transportBeforeUpliftNgn: charge.centralTransportTotal,
    upliftAmountNgn: charge.upliftAmount,
    estimatedTransportNgn: charge.total,
    pricingBasis: "estimate",
    includesPudoServiceFees: false,
  });
}
