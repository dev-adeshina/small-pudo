# M6.4 — Incoming parcel identification

**Status:** Implemented in the Phase 6 feature branch; runtime and browser acceptance pending.

## Workflow

- The authenticated PUDO Partner selects one of their own Admin-approved, activated locations.
- The partner selects an active worker profile registered beneath that location.
- The worker or partner scans/types either the shipment reference or an exact parcel reference.
- The server resolves the canonical shipment and parcel records from the configured staging shipment Firestore runtime.
- Only a shipment with status `Confirmed`, successful payment and a booking-confirmation timestamp is eligible.
- The selected location must exactly match the shipment's PUDO origin. Destination PUDOs cannot identify an origin handover.
- The partner account, location ownership, approval, activation, parcel-handover capability and worker status are rechecked inside the write transaction.
- Before identification is recorded, the partner uploads at least one photograph for every matched parcel (one to eight per parcel). Each photograph is privately stored and bound to the exact parcel, shipment, PUDO, worker and partner.
- A replay-safe, append-only event is written separately to each matched parcel's timeline, with the matched reference, parcel ID, location, authenticated partner recorder, worker who performed the identification and that parcel's photo evidence references.

## Boundaries

- Identification is a photographed parcel-reference check, not physical receipt, intake completion, inspection, custody acceptance, driver assignment, dispatch or delivery.
- Shipment and parcel records are not modified by identification.
- A booking reference does not authorize access to unrelated shipment details. The API returns only the fields needed for identification and parcel matching.
- The partner remains the authenticated API actor. The selected worker is recorded as the person who performed the physical check; no worker login or impersonation is introduced.
- Only the origin PUDO flow is included in this slice. Destination receipt and physical transfer belong to M6.6.
- Barcode scanners that send keyboard input are supported through the reference field; no new scanner SDK or device integration is required.

## Verification

Unit tests cover confirmed/payment/origin guards and exact parcel-reference matching. API transaction, partner ownership, worker eligibility, idempotency and browser acceptance remain to be verified on the staging environment.
