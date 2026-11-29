# Phase 5 — staging completion plan

**Target branch:** `feat/phase5-admin-operations`  
**Pull request:** #184 (draft; do not merge without owner approval)  
**Environment:** staging Firebase project `verilyft-minimal`; production Firebase remains untouched.

## Governing staging pricing decision

The owner has replaced the inherited main-version commercial pricing approach with this staging transport-charge rule:

`Transport charge = (base road-distance charge + package-type additional road-distance charge + weight additional road-distance charge + applicable collection/delivery PUDO fees) × 1.10`

The 10% applies to the complete subtotal, including both PUDO fees. Base charge is road distance × base rate/km. Package charge is road distance × the configured document/parcel/box rate/km × quantity. Weight charge is road distance × total declared weight in kg × the configured weight rate/kg/km. Each PUDO fee applies only when its corresponding endpoint is a PUDO. A collection or delivery PUDO fee applies only when the corresponding shipment endpoint is a PUDO.

Admin is Finance for this workflow. There is one Admin authority; no separate Finance role, pricing proposer/approver split, Finance review, or second approval stage.

## Approved staging money policy

The owner has approved the payable money contract for staging:

- Currency: `NGN`.
- Precision: 2 decimal places.
- Rounding: decimal half-up, applied once to the final transport total after the full formula (including the 10% uplift); individual components are not rounded independently.
- Payment conversion: 1 naira = 100 kobo; Paystack receives an integer kobo amount.
- Implementation: `lib/shipment/staging-money-policy.mjs` uses decimal-string/BigInt arithmetic to avoid binary floating-point tie errors and rejects unsafe minor-unit totals.

## Simplifications

Remove from the staging customer-pricing workflow:
- Expression-based pricing configuration and expression builders.
- Generic numeric pricing-input definition builders.
- Parcel-characteristic expression links and ACT-01–ACT-11 commercial treatment matrix.
- Operational-cost definitions/evidence as inputs to customer transport pricing.
- Route-distance evidence as a pricing authority/input.
- Independent Finance role and approval chain.
- Legacy/main-version pricing models, assumptions and commercial terms not explicitly adopted for staging.

These removals do not delete the separate operational DEC-047 service-eligibility gate. Google Maps road-distance measurements and their legacy approval workflow are not DEC-047 evidence. PUDO-to-PUDO service coverage is established by current, independently reviewed operational `service_coverage` evidence covering both exact endpoints; when evidence is route-scoped, its direction must match. Address endpoints remain subject to the existing authoritative mapping requirement.

## Retain and complete

- Phase 4 customer registration, address book and canonical shipment submission/history.
- Phase 5 Admin shipment register, review, internal flags and customer-facing information requests.
- DEC-047 exact service/endpoint eligibility; unavailable combinations remain unavailable until valid operational decisions exist.
- Named Admin transport-pricing profiles at `/admin/transport-pricing`, each with draft configuration and immutable published versions; exactly one published profile is active for new route calculations.
- Configurable road-routing provider (OpenRouteService or Google Maps), base rate/km, additional document/parcel/box rates/km, additional weight rate/kg/km, collection PUDO fee and delivery PUDO fee.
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
- Replaced the legacy Admin pricing editor at `/admin/commercial-pricing-definitions` with the named-profile transport-pricing workspace, including provider, base, package-type, weight and PUDO-fee configuration.
- Removed operational-cost and route-distance-evidence links from the Admin commercial navigation.
- Removed device-location straight-line proximity, radius filtering and distance display from the staging PUDO directory; the directory now provides text/capability/availability discovery and map-coordinate references only.
- Removed the straight-line/Haversine calculator and method from the staging route-evidence contract, store and staff evidence UI.

## Selectable road-routing providers

- Google Maps Platform Routes API v2 `computeRoutes`, `DRIVE`, `TRAFFIC_UNAWARE`, metric units, and OpenRouteService driving directions are supported server-side providers.
- The selected provider is stored in the immutable transport-pricing version; changing providers publishes a new version and requires a fresh route calculation. There is no silent provider fallback.
- Server adapters: `lib/server/google-maps-routes.mjs` and `lib/server/openrouteservice-routes.mjs`; keys are read only from server environment variables and are never sent to the browser.
- The request uses exact WGS84 coordinates resolved from the shipment's two PUDO IDs and requests only `routes.distanceMeters` using an explicit field mask.
- The Admin endpoint `/api/admin/shipments/[shipmentId]/road-route` resolves the canonical shipment and exact PUDO records, requires approved physical verification plus activation, calls only the selected provider, calculates the approved base + package + weight + applicable PUDO-fee formula, and appends an immutable `roadRouteSnapshots` record bound to shipment, endpoint refs, provider and pricing-profile version.
- The endpoint writes only the immutable shipment-bound `roadRouteSnapshots` pricing record. It does not create legacy `commercialRouteDistanceEvidence` records. A retrieved pricing route is not, by itself, DEC-047 approval or proof of operational route validity. DEC-047 remains a separate Operations eligibility decision based on the approved service, exact endpoint/action capabilities, coverage, operational route rules, operating availability and capacity. Do not impose a legacy route-evidence approval workflow on staging unless the staging Operations policy explicitly requires it.
- Admin shipment detail exposes a Calculate road distance and charge action for PUDO-to-PUDO shipments. It displays the calculation as a preview only; it does not issue a customer quote or initialize payment.
- Added an Admin-only, immutable quotation-preparation record for shipments that have completed review, have no open review flags, pass current positive DEC-047 eligibility, and have a matching current selected-provider route/pricing snapshot. The preparation now records the owner-approved NGN amount and kobo conversion, but remains `prepared_non_payable` until canonical quote issuance is connected.
- Added Admin GET/POST API at `/api/admin/shipments/[shipmentId]/quotation-preparations` and the shipment-detail preparation history/action.
- Removed the legacy route-distance review and commercial-terms methods from the DEC-047 store. The eligibility store no longer reads or exposes old route-distance or legacy pricing collections.
- Retired the remaining legacy Admin commercial-pricing-definition and manually entered route-distance APIs (HTTP 410); the old Admin route-distance workspace redirects to the Admin shipment register.
- Bound DEC-047 evidence, PUDO network relationships and transport-pricing configuration to the explicit staging shipment Firestore runtime/database instead of silently using the default Admin Firestore instance.
- Retired the pre-canonical customer draft, parcel-characteristic and legacy shipment-quote APIs (HTTP 410); the active customer workflow is canonical shipment submission plus `/account/quotes`.
- Missing key, provider failure, no route, inactive/unverified PUDO, missing pricing configuration, or address endpoint causes a fail-closed response.

## Remaining work

1. Configure only the selected routing provider's server-side key in the staging runtime: `OPENROUTESERVICE_API_KEY` or `GOOGLE_MAPS_ROUTES_API_KEY`. Keep it server-only; do not place it in `NEXT_PUBLIC_*` variables or source control.
2. Keep DEC-047 independent from pricing-route retrieval. The eligibility evaluator must use the staging operational evidence and Operations decision required by DEC-047; it must not treat a Google Maps pricing snapshot as automatic eligibility or add a legacy route-evidence reviewer workflow as a prerequisite. The Maps route snapshot is used for the approved transport-charge calculation and retained for quote provenance.
3. Complete the canonical Admin issue-quote API/UI using the current positive DEC-047 decision, a current transport-pricing version and a Google route snapshot bound to the exact shipment endpoints. The server must resolve all values; browser-supplied distance and amount are never authoritative.
4. Implement the canonical Admin issue-quote bridge using the owner-approved staging money policy: NGN, two decimal places, decimal half-up on the final transport total only, and 100 kobo per naira. The server revalidates the exact shipment, completed Admin review, positive DEC-047 eligibility, active published pricing version, exact provider route snapshot and package weights inside the quote command transaction. The server calculates and persists integer kobo; no browser-entered amount, DEC-048 allocation, separate Finance approval or legacy quote authority is used.
5. Quote revisions are immutable and expire 30 minutes after issuance. Customer acceptance binds to the exact current revision. Chat negotiation does not silently alter the payable amount or extend an issued revision; after an agreed pricing change, Admin must publish the applicable pricing change and issue a new quote revision.
6. Canonical customer quote listing, exact-current-revision acceptance, Paystack initialization, server-side transaction verification and booking confirmation are wired to the accepted revision and integer kobo amount. Payment verification checks provider, reference, amount and NGN currency; booking confirmation occurs only after verified success. The legacy expression-pricing preview is not an issuance authority.
6. Implement authoritative address-to-operational-point mapping before enabling Door endpoints for route pricing. Customer-entered address text or a nearest PUDO must never be treated as an authoritative operational point.
7. Run focused tests, lint and production build; owner verifies the staging browser journey after the Google key is configured.
8. Update this document and PR #184 with actual verification results. Keep PR draft until the owner requests otherwise.

## Safety boundaries

- No production Firebase data, rules, resources or deployment changes.
- No staging Firebase data changes are part of this code-only implementation slice.
- Do not fabricate operational eligibility, GeoMap distance, pricing, currency precision, payment evidence or shipment records.
- No PR merge without explicit owner approval.


### GeoMap / geolocation design
- Straight-line/Haversine and manually entered distances are explicitly rejected by the staging transport-pricing calculator.
- Added `docs/sdd/PHASE5_GEOMAP_ROAD_DISTANCE_DESIGN.md` defining endpoint coordinate resolution, a server-only provider-neutral road-routing adapter, immutable route provenance, failure behavior and DEC-047 boundaries.
- Updated the calculator to require a provider-generated `road_network` snapshot bound to the exact origin and destination endpoint references. Bare numeric distances, `straight_line` and `manual` route objects are rejected.
- Google Maps Routes API v2 adapter and Admin calculation endpoint are now implemented. The staging server still requires `GOOGLE_MAPS_ROUTES_API_KEY`; no credential was created or added by this code change. Only verified, activated PUDO-to-PUDO endpoints are currently supported. Address endpoints remain blocked pending authoritative mapping.


## Staging canonical quote issuance — implementation update
- Added Admin-only `POST /api/admin/shipments/[shipmentId]/quotes`. The browser supplies only an immutable preparation ID; it cannot supply a distance, amount, currency or line-item allocation.
- The issue command revalidates current review completion and zero open flags, re-evaluates exact DEC-047 eligibility, confirms the current selected provider, immutable active pricing version, exact shipment route snapshot, unchanged endpoint coordinates and current package classifications/weights.
- Recalculates the full staging transport formula on the server and derives the integer kobo amount from the owner-approved NGN half-up policy.
- Replaced the old DEC-048 terms and independently approved minor-unit allocation requirements in the staging quote authority snapshot with a staging-native authority record. The quote records the exact route, profile/version, DEC-047 decision/evidence, review decision, money policy and trusted calculation inputs.
- Customer quote revisions are valid for 30 minutes from server issuance. Acceptance is restricted to the exact current revision. Chat alone does not modify the amount or extend the quote; an agreed pricing change requires a newly issued revision.
- The existing canonical Paystack payment attempt, customer callback verification and signed webhook verification remain bound to the accepted quote revision and exact integer kobo amount. Booking confirmation follows only verified successful payment.
- Added focused staging quote issuance contract tests. Local tests, lint and production build still need to be run against the latest branch head; no live Firebase or Paystack transaction was performed.
