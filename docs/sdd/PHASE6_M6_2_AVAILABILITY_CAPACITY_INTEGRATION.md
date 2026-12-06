# Phase 6 M6.2 — Availability and capacity integration

**Status:** Implemented in the Phase 6 architecture-reset branch; awaiting fresh owner-run validation and browser acceptance.  
**Branch:** feat/phase6-staging-architecture-reset  
**Base:** feat/phase6-m6-1-partner-dashboard-activity (M6.1)

## Governing operating model

**Approved PUDO locations → Availability and capacity → Shipment booking → Driver dispatch → Physical custody and delivery.**

PUDO locations are selected independently as origin and destination. There is no pairwise PUDO network connection, Admin-created route relationship, or connection approval requirement. The driver performs the physical collection and transportation between the selected endpoints.

## Partner configuration authority

- Availability and capacity are partner-owned and writable only through /pudo-partner/operations and its owner-scoped Partner API.
- The partner API verifies authenticated partner identity, approved partner-account status, location ownership, Admin approval/activation and current capabilities.
- Admin approval of a PUDO location activates it and grants the standard default capabilities. Partner-account approval remains a separate decision.
- No Staff route, permission grant or duplicate Admin write authority is used for partner operating configuration.

## Shipment endpoint eligibility

For a PUDO-to-PUDO shipment, the canonical Admin shipment preflight evaluates the exact origin and destination independently. Each endpoint must satisfy:

1. PUDO location lifecycle is active.
2. Admin location approval and activation are current.
3. The owning partner account remains approved.
4. Origin supports parcel_handover; destination supports custody_acceptance.
5. The partner-managed availability schedule resolves to open_now in that location's IANA time zone.
6. The current operations configuration contains a valid capacity limit for the exact required action.
7. The operations configuration capabilityVersion matches the current capability version.

No pudoNetworkConnections document or route-pair approval is read or required. The evaluator fails closed when either endpoint fails its own checks.

## Capacity truth and authority boundaries

- Capacity values are configured limits, not live remaining capacity, not a reservation and not a guarantee that a new parcel can be accepted at that instant.
- Eligibility reports configured limits only and explicitly does not claim confirmed available capacity.
- Live capacity consumption must be derived from persisted physical parcel intake and custody lifecycle events in M6.5/M6.6. A booking, assignment or driver dispatch does not itself consume physical custody capacity.
- A schedule-derived open_now result is not proof that a worker is physically present or that capacity remains.
- The eligibility evaluator does not book, reserve, dispatch, accept or hand over a parcel.
- Address endpoints remain blocked until an authoritative address-to-operational-point mapping exists.

## Retired functionality

The Admin PUDO network-connections page, APIs, store, connection-based eligibility logic and associated tests have been removed from active staging. Historical Firestore connection records are not rewritten or deleted. Firestore rules and Firebase resources are unchanged.

## Acceptance and verification

Focused coverage now includes:
- Positive PUDO-to-PUDO eligibility without any network-connection record.
- Admin location approval, activation and partner-account status.
- Exact origin handover and destination custody-acceptance capabilities.
- Current local opening schedules and temporarily unavailable/closed stations.
- Action-specific configured capacity and stale capability-version rejection.
- Address mapping, unsupported service and identical endpoint fail-closed cases.
- Architecture regression checks for absence of connection routes/stores.

The original M6.2 branch's 10 focused tests, lint and build passed before the architecture reset; those results do not validate this corrected implementation. Fresh owner-run tests, lint, production build and browser acceptance are still required on the latest reset branch.


## Eligibility evaluation identity

The current PUDO evaluator returns a deterministic SHA-256 fingerprint of the exact evaluated endpoint state, including each endpoint's required capability, capability version, current availability result and configured action capacity. It records an evaluator identity and evaluation timestamp, with a five-minute evaluation validity window. The quote-preparation and quote-issuance paths compare the same fingerprint and re-evaluate the live endpoint state inside the issuance transaction. This is an operational evaluation, not a separate human approval or an independently approved DEC-047 decision.

The direct Node test imports the evaluator's availability helper by a relative module path so it can execute without Next.js path-alias resolution.
