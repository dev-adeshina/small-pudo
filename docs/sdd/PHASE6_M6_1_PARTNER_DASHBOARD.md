# Phase 6 M6.1 — Partner dashboard and operational activity

**Branch:** `feat/phase6-m6-1-partner-dashboard-activity`  
**Base:** `feat/phase6-admin-pudo-location-approval`

## Objective

Complete the PUDO partner's operational overview using only partner-owned location and audit records. The dashboard must make the status of each station visible and provide a chronological record of real station changes without inventing shipment or parcel activity.

## Implemented in this slice

- Added an authenticated, no-store partner dashboard endpoint at `GET /api/pudo-partner/dashboard`.
- The endpoint verifies the partner session and reads only locations whose `partnerUid` matches the authenticated partner UID.
- Each location projection reports lifecycle, Admin approval, activation, current availability, capacity configuration count and whether capacity is stale against the current capability version.
- Current availability is resolved using the location's configured IANA time zone, weekly schedule and dated exceptions through the shared availability resolver.
- The dashboard summary reports total locations, active locations, locations open now, temporarily unavailable locations and locations whose capacity needs reconfirmation.
- Recent activity is read from each owned location's existing `auditEvents` subcollection, bounded to the 100 partner-owned locations already returned by the dashboard query and five events per location before merging to the latest 20 events.
- The activity projection exposes a safe event label, location, actor type, timestamp and configuration version where present. It does not expose free-text reasons, raw partner identity data or unrelated location records.
- The partner dashboard now displays operating status per location and a recent station activity timeline.
- Shipment, incoming parcel, intake, assignment and custody panels remain explicitly marked as dependent on M6.4–M6.6. This slice does not fabricate parcel or shipment activity.

## Data and authority boundaries

- No new Firestore collection or parallel audit log is introduced.
- Location approval and activation remain Admin-controlled.
- Partners can view only locations linked to their authenticated UID.
- Availability and capacity are read-only in this dashboard; edits remain on the existing Availability & Capacity workspace.
- Dashboard summaries do not reserve capacity, accept shipments or imply shipment eligibility.
- A schedule-derived `open_now` state is an operating-hours projection, not proof of live staffing, available parcel capacity or acceptance authority.
- No Firebase resources, rules, data, credentials or deployments are changed.

## Acceptance

1. A partner sees only their own PUDO locations.
2. Each location displays its lifecycle/approval and activation state.
3. Active locations show open/closed/temporarily-unavailable/not-configured using their configured local schedule.
4. Stale capacity is visibly flagged for reconfirmation.
5. Recent station events appear newest-first and are limited to the partner's own locations.
6. A partner cannot use the endpoint to read another partner's location or activity by changing request parameters.
7. No shipment, parcel intake, custody or dispatch event is displayed unless a real corresponding record is introduced by the later Phase 6 workflows.

## Verification status

Implementation has been committed to the feature branch. Lint, automated tests, production build and owner-run staging browser acceptance remain to be run against this exact branch head before the slice can be considered complete.
