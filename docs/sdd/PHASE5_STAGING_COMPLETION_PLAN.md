# Phase 5 — staging completion plan

**Target branch:** `feat/phase5-admin-operations`  
**Pull request:** #184 (draft; do not merge without owner approval)  
**Environment:** staging Firebase project `verilyft-minimal`; production Firebase remains untouched.

## Governing staging pricing decision

The owner has replaced the inherited main-version commercial pricing approach with this staging transport-charge rule:

`Transport charge = (GeoMap road distance in km × Admin-configured rate per km + collection PUDO fee + delivery PUDO fee) × 1.10`

The 10% applies to the complete subtotal, including both PUDO fees. A collection or delivery PUDO fee applies only when the corresponding shipment endpoint is a PUDO.

Admin is Finance for this workflow. There is one Admin authority; no separate Finance role, pricing proposer/approver split, Finance review, or second approval stage.

## Simplifications

Remove from the staging customer-pricing workflow:
- Expression-based pricing configuration and expression builders.
- Generic numeric pricing-input definition builders.
- Parcel-characteristic expression links and ACT-01–ACT-11 commercial treatment matrix.
- Operational-cost definitions/evidence as inputs to customer transport pricing.
- Route-distance evidence as a pricing authority/input.
- Independent Finance role and approval chain.
- Legacy/main-version pricing models, assumptions and commercial terms not explicitly adopted for staging.

These removals do not delete the separate operational DEC-047 service-eligibility gate. Route evidence is not part of the price formula. Any route evidence retained by DEC-047 for a particular operational eligibility decision remains an operational control, not a pricing input. Address endpoints remain subject to the existing authoritative mapping requirement.

## Retain and complete

- Phase 4 customer registration, address book and canonical shipment submission/history.
- Phase 5 Admin shipment register, review, internal flags and customer-facing information requests.
- DEC-047 exact service/endpoint eligibility; unavailable combinations remain unavailable until valid operational decisions exist.
- Simple Admin transport pricing configuration at `/admin/transport-pricing`: rate/km, collection PUDO fee, delivery PUDO fee.
- Server-side GeoMap road-distance retrieval for the actual shipment endpoints.
- Server-side transport charge calculation using the formula above.
- Admin review of the calculated amount and quotation issuance.
- Immutable quote revision and audit history.
- Customer quote listing and exact-current-revision acceptance.
- Payment initialization and server-side payment verification bound to the accepted quote revision.
- Shipment booking confirmation only after verified payment.

## Implementation progress

- Added `lib/shipment/transport-pricing.mjs` with strict configuration validation and the confirmed formula.
- Added unit tests in `tests/transport-pricing.test.mjs`.
- Added versioned Admin configuration persistence in `lib/server/transport-pricing-store.ts`.
- Added Admin GET/PUT API at `/api/admin/transport-pricing`.
- Replaced the complex Admin pricing editor at `/admin/commercial-pricing-definitions` with the three-field transport-pricing screen.
- Removed operational-cost and route-distance-evidence links from the Admin commercial navigation.
- Removed device-location straight-line proximity, radius filtering and distance display from the staging PUDO directory; the directory now provides text/capability/availability discovery and map-coordinate references only.

## Remaining work

1. Identify and connect the GeoMap road-distance provider already intended by the product. The Phase 5 branch currently contains no GeoMap/road-routing provider client or configured provider contract; do not substitute straight-line distance, manual evidence, or guessed provider credentials.
2. Bind the provider result to the exact persisted shipment origin/destination and preserve the provider response/reference and retrieval time with the calculation.
3. Connect the simple pricing configuration and calculation to the canonical Admin shipment quotation flow.
4. Complete the canonical Admin issue-quote API/UI using server-resolved DEC-047, the current pricing configuration, the GeoMap result and the calculated transport charge. Do not use browser-supplied distance or amount.
5. Reuse existing canonical customer quote listing, acceptance and payment paths; remove remaining inherited issuance blockers only where they conflict with the confirmed staging model. Do not invent currency/decimal precision or payment amount conversion.
6. Run focused tests, lint and production build; owner verifies staging browser journey.
7. Update this document and PR #184 with actual verification results. Keep PR draft until the owner requests otherwise.

## Safety boundaries

- No production Firebase data, rules, resources or deployment changes.
- No staging Firebase data changes are part of this code-only implementation slice.
- Do not fabricate operational eligibility, GeoMap distance, pricing, currency precision, payment evidence or shipment records.
- No PR merge without explicit owner approval.


### GeoMap / geolocation design
- Straight-line/Haversine and manually entered distances are explicitly rejected by the staging transport-pricing calculator.
- Added `docs/sdd/PHASE5_GEOMAP_ROAD_DISTANCE_DESIGN.md` defining endpoint coordinate resolution, a server-only provider-neutral road-routing adapter, immutable route provenance, failure behavior and DEC-047 boundaries.
- Updated the calculator to require a provider-generated `road_network` snapshot bound to the exact origin and destination endpoint references. Bare numeric distances, `straight_line` and `manual` route objects are rejected.
- A concrete routing provider adapter and staging credentials remain to be selected/configured; no provider key or existing staging integration was found in the repository. The system must fail closed until connected.
