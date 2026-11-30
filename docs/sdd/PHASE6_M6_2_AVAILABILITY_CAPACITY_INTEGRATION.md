# Phase 6 M6.2 — Availability and capacity integration

**Corrected branch:** `feat/phase6-staging-architecture-reset`  
**Base:** `feat/phase6-m6-1-partner-dashboard-activity` (M6.1)

## Objective

Make the partner-managed availability and capacity configuration operationally meaningful to directed PUDO-to-PUDO network readiness, using the current staging Admin approval model and the exact physical action required at each endpoint.

## Implemented

- Network connection governance is an Admin function at `/admin/pudo-network-connections` and `/api/admin/pudo-network-connections`, protected by the standard Admin authorization contract. The former Staff page/API and Staff permission grants are retired.
- Availability and capacity configuration is partner-owned and writable only through `/pudo-partner/operations` and its owner-scoped Partner API. No duplicate Admin/Staff write surface exists.

- PUDO network readiness now reads `pudoLocationApprovals/{locationId}` and require `status === "approved"`; neither treats the legacy Operations verification collection as the location-approval authority.
- The PUDO Partner's own availability/capacity API is the sole write authority and requires the owning partner account to remain Admin-approved.
- Both endpoint partner accounts must remain Admin-approved (`accountStatus === "approved"`).
- Both locations must remain active and activated, and the required base capabilities must still be present:
  - Origin: `parcel_handover`.
  - Destination: `custody_acceptance`.
- Route readiness evaluates the current schedule using the shared IANA-time-zone-aware availability resolver.
- Capacity is matched to the exact action needed at each endpoint. An unrelated configured limit (for example, walk-in intake capacity) cannot satisfy parcel-handover or custody-acceptance capacity.
- Capacity is ignored when its saved `capabilityVersion` is stale relative to the currently approved location capabilities.
- The route-readiness projection returns the exact declared limit and unit/basis used for each required action.
- Automated coverage checks action-specific capacity, stale configurations, Admin location approval, partner account status, and the non-substitution of legacy Operations verification.

## Capacity truth and authority boundaries

- The configured maximum remains a **declared limit**. This slice does not calculate live remaining capacity, create reservations, or consume capacity.
- The API explicitly reports `assessment: "declared_limits_only"` and `confirmedAvailableCapacity: false`.
- A route being ready for selection does not make a shipment commercially eligible, create a booking, accept a parcel, dispatch a parcel, or establish custody.
- Live capacity consumption must be derived from actual persisted intake/custody events. That dependency is completed with M6.5; no synthetic parcel counts or capacity usage are introduced here.
- Schedule-derived `open_now` remains a time-window check, not proof that a worker is physically present or that capacity remains.
- Partner configuration does not create or approve DEC-047 evidence and does not bypass independent evidence review.
- No Firestore collections, rules, Firebase resources, existing records, credentials, or deployments are changed.

## Acceptance

1. Only Admin-approved partner accounts and Admin-approved, activated locations can qualify for network readiness.
2. Origin readiness requires the exact `parcel_handover` capability and a current declared `parcel_handover` capacity limit.
3. Destination readiness requires the exact `custody_acceptance` capability and a current declared `custody_acceptance` capacity limit.
4. Both endpoints must be open under their own current local schedules.
5. A capability-version change invalidates the old capacity configuration for readiness.
6. The result never claims confirmed remaining capacity or reserves capacity.
7. Legacy `pudoLocationVerifications` records cannot substitute for current Admin location approval.

## Validation status

- Added focused unit coverage in `tests/pudo-network-connection-readiness.test.mjs`.
- The original M6.2 branch's 10 focused tests, lint and build passed before the reset; those results do not validate this corrected branch. Re-run the focused network readiness test and the staging actor-architecture regression test, then lint and production build on the corrected reset branch.
- Owner browser acceptance is required before the slice is considered complete.
