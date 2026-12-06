# M6.3 — PUDO worker profiles and management

**Status:** Implementation in progress on `feat/phase6-m6-3-worker-management`. Draft-only; no Firebase resources, Firestore rules, data migrations or deployments are included.

## Actor and ownership model

- The authenticated PUDO Partner is the roster administrator and may manage workers only for that partner's own Admin-approved, activated locations.
- A worker is a distinct, location-scoped operational identity represented by the worker record ID. A worker record is not a Firebase Authentication account and does not grant partner, Admin or customer access.
- Operational events must identify both the authenticated partner who recorded the event and the worker who physically performed the action. A partner recording an event on behalf of a worker must not be represented as worker self-authentication.
- Workers cannot be assigned across partner-owned locations by changing a client-supplied location ID. Every read and mutation rechecks partner ownership, partner approval and location activation server-side.

## Worker profile

The partner-managed profile contains:
- Full name (required).
- Phone number (required, format-validated).
- Email address (optional, format-validated and normalized).
- One supported operational role: bike rider, driver, parcel handler, collection personnel or delivery personnel.
- Active/inactive lifecycle state.
- Server-controlled creator/updater and timestamps.

No NIN, date of birth, selfie, identity-verification result, emergency contact or other unnecessary sensitive personal data is collected in this slice. A profile is not proof of identity verification, employment status, training, licence or legal eligibility.

## Lifecycle and evidence

- Create and update operations are transactional and write an attributable location audit event.
- Deactivation is a status transition; the worker record and prior audit history are retained.
- Reactivation is explicit, transactional and audited. Inactive workers cannot be edited until reactivated.
- Existing roster entries remain readable. Older entries without contact fields are projected with empty contact values and must be completed when edited.
- The current Partner portal remains the only worker-roster write surface. No Staff route, permission, identity or API is introduced.

## Verification

Focused store tests cover partner/location isolation, contact and role validation, profile updates, deactivation/reactivation and audit retention. Runtime verification must include partner browser acceptance and the repository lint, TypeScript and production build checks on the completed feature branch.
