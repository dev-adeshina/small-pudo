# Phase 5 — GeoMap and road-distance design

**Status:** Staging design baseline. Provider adapter contract is defined; a concrete provider is not yet configured.
**Scope:** Customer transport pricing and, where DEC-047 requires it, operational route eligibility.

## 1. Non-negotiable rule

Straight-line/Haversine distance is not a shipment distance and must never be used for staging quotation calculation, road-route eligibility, delivery distance, or as a fallback. The main-version straight-line implementation is not carried into the staging quotation workflow.

A missing, invalid, unreachable, or ambiguous road route blocks quotation calculation. Never substitute straight-line distance, manually entered kilometres, a route-evidence note, or a guessed distance.

## 2. Separate geolocation from road routing

These are two different capabilities:

- **Geolocation / coordinate capture:** obtains or retrieves a WGS84 latitude/longitude for an endpoint. For a PUDO, use the verified, activated PUDO's persisted site coordinates. For an address endpoint, use an authoritative geocoding result tied to the exact saved address. A browser device location is only the device's current position; it is not automatically the shipment origin or destination.
- **GeoMap / road routing:** accepts the exact origin and destination coordinates and returns a drivable road route and road distance. This is the source for the transport-charge distance.

A map pin, browser location, address text, or straight-line calculation does not establish road distance or service eligibility.

## 3. Provider-neutral server contract

Implement a server-only `RoadRoutingProvider` adapter. Its input is:
- exact canonical shipment origin endpoint reference and endpoint type;
- exact canonical shipment destination endpoint reference and endpoint type;
- validated origin and destination WGS84 coordinates;
- requested travel mode suitable for parcel transportation (driving/road).

Its successful result must contain:
- provider identifier and provider route identifier/reference when supplied;
- road distance in metres (normalize to kilometres only in the pricing calculation);
- route geometry/polyline or provider reference where permitted and useful for audit/debug;
- retrieval timestamp;
- exact coordinate pair / endpoint references used;
- provider response status and any relevant route restrictions.

Reject zero/negative/non-finite distance, missing route, non-drivable route, partial/ambiguous results, mismatched endpoints, and provider errors. Do not return a priceable distance when the provider did not return a valid road route.

The provider adapter is server-side only. API credentials must be environment secrets, never sent to the browser, committed, or stored in Firestore.

## 4. Endpoint coordinate resolution

- PUDO endpoint: resolve the exact PUDO ID from the canonical shipment and read its verified/activated operational record and persisted WGS84 site coordinates.
- Address endpoint: resolve the exact saved address reference and require authoritative geocoding to a validated operational point. Until this mapping exists, preserve the current address-endpoint eligibility block. Do not geocode free-form customer text at quote time and silently treat it as verified.
- Do not use the user's current browser geolocation as a shipment endpoint unless the customer explicitly saves/chooses that location as the address and the normal address verification rules accept it.

## 5. Quote calculation flow

1. Load the canonical shipment and its exact endpoint references server-side.
2. Revalidate the exact service/endpoints against current DEC-047 eligibility.
3. Resolve authoritative endpoint coordinates.
4. Call the configured road-routing provider.
5. Validate provider result and persist an immutable route-calculation snapshot/reference.
6. Load the currently published Admin transport-pricing configuration (rate/km, collection PUDO fee, delivery PUDO fee).
7. Calculate:
   `(roadDistanceKm × ratePerKm + collectionPudoFee + deliveryPudoFee) × 1.10`
8. Apply the collection fee only for a PUDO origin and delivery fee only for a PUDO destination.
9. Store the exact pricing version, provider route reference, distance, endpoints, fee applicability, calculation breakdown and timestamp in the immutable quote revision.
10. Admin reviews the calculated amount and issues the quotation. The browser cannot supply or override distance, fees, rate, 10% or total.

## 6. Route freshness and failure

Route results must be tied to the exact endpoint coordinate snapshot and provider response. Recalculate when either endpoint or its authoritative coordinates change. Do not reuse a route snapshot for a different endpoint pair. Provider timeout, quota/authentication failure, no route, invalid response, stale endpoint coordinates, or missing pricing configuration blocks quote issuance with a clear actionable error. No silent fallback.

The route provider's own terms, rate limits, data retention and attribution requirements must be respected.

## 7. DEC-047 boundary

DEC-047 remains independent from pricing. A provider-generated road route may be referenced as route evidence where the existing operational eligibility policy requires it, but the route result alone does not approve a service, establish PUDO capability, availability, capacity, verification or activation. Those independent checks remain required.

## 8. Provider selection/configuration

The code should depend on the provider-neutral contract, not hard-code a provider into shipment commands. A concrete provider adapter is selected/configured through server environment settings and tested with staging credentials. No provider has yet been confirmed in the Phase 5 repository. Do not invent an API key or assume that an existing main-version map integration is available to staging.

## 9. Implementation sequence

1. Remove straight-line/manual route methods from staging shipment-distance and pricing contracts.
2. Add the provider-neutral contract, endpoint coordinate resolver and server-side provider adapter.
3. Configure the selected provider using staging-only secrets.
4. Add mocked adapter tests for success, no route, timeout, invalid distance, endpoint mismatch and provider failure.
5. Add staging integration tests using provider test credentials and known test endpoints.
6. Bind immutable route snapshots and the transport-price breakdown into canonical quote issuance.
7. Confirm address geocoding/mapping before enabling address endpoints.
