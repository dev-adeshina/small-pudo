> **PARTIALLY SUPERSEDED — STAGING AUTHORITY**
> This document contains earlier verification and personnel assumptions. The current staging authority is Admin partner-account approval plus Admin PUDO-location approval/activation. Partner personnel roster records are not Worker identities; M6.3 must implement a distinct Worker identity and authorization model. Do not restore Staff accounts, permissions, or legacy Operations verification.

# Phase 6 — PUDO partner dashboard, profile and account management

**Implementation slice:** Partner dashboard, profile completion and Admin account management  
**Target branch:** `feat/phase6-pudo-partner-profile`  
**Base:** `feat/phase5-admin-operations`

## Partner profile

Extend the existing PUDO partner account and dashboard. Do not create a second partner authentication or registration system.

Partner profile completion captures:
- Full legal name.
- Existing registered business name, contact name, phone and verified email.
- Nigerian National Identification Number (11 digits).
- Selfie photograph.
- Explicit consent to store the submitted identity information for future verification and PUDO account administration.

Profile completion and identity verification remain separate:
- New partner accounts start with `profileCompletionStatus: incomplete`.
- Submitting the required details changes profile completion to `complete`.
- Identity submission is recorded as `submitted`.
- Identity verification remains `not_started`; this slice performs no identity verification.
- No NIN authenticity, facial match, liveness or identity verification is claimed.
- Profile completion is not an eligibility condition for partner onboarding in this temporary policy.

## Temporary partner account eligibility policy (owner-approved 29 November 2026)

Admin approval is the only partner-account eligibility condition for proceeding with PUDO onboarding and partner operational functions at this stage. This is a temporary policy; stronger identity and authenticity checks may be introduced in a future phase.

Account states:
- `pending`: default for new registrations; may complete the profile but cannot proceed with PUDO onboarding or operational functions.
- `approved`: Admin has approved the partner to proceed with PUDO onboarding. This does not verify identity or activate any PUDO location.
- `suspended`: partner access is disabled until an authorised Admin reinstates the account.
- `revoked`: partner approval and access have been withdrawn.
- Reporting is a separate `reportStatus: flagged` marker and does not itself change account status.

Admin actions are reason-required and recorded in server-managed audit records with the acting Admin, previous/new status where applicable, and timestamp. The partner register exposes account status, report status, account actions and review history. Only an Admin-authorized request can perform these actions. Reinstatement is available for suspended accounts; revoked accounts are not self-reinstatable.

The server enforces the approval gate when creating PUDO location applications. Pending accounts may submit or update their profile but cannot submit new location applications. Suspended and revoked accounts are blocked by the partner account guard. Existing legacy `active` accounts are treated as pending until explicitly approved by Admin; no automatic approval migration is performed.

Partner approval is not PUDO location activation. Location review, location activation, capabilities and operational readiness remain separate controls.

## Sensitive information handling

- Partner profile records remain server-managed in Firestore; Firestore rules deny direct client reads and writes to `pudoPartnerAccounts`.
- The NIN is stored in the partner account record for potential future verification, but raw NIN is never returned by partner or Admin directory APIs. Only a masked suffix is exposed.
- Selfies are uploaded through a partner-authenticated server endpoint.
- The upload endpoint validates image MIME type and file signature, enforces a 5MB limit, and stores the Cloudinary asset with authenticated (non-public) delivery.
- Only the opaque asset identifier is stored in Firestore; public image URLs are not returned or persisted.
- NIN values and image bytes must not be written to application logs.
- The partner must explicitly consent before submission. Admin selfie access remains private and time-limited.

## Explicitly deferred

- Dojah or any other NIN verification provider.
- NIN authenticity checks, selfie matching, liveness checks or other identity verification.
- Admin identity-verification decisions.
- Worker identity profile and worker NIN/selfie capture (workforce stage).
- PUDO operating availability, capacity, parcel intake and custody operations.
- Firestore data migration, rules deployment, staging data edits or production changes.

## Admin partner directory and account actions

- `/admin/pudo-partners` is available inside the verified Admin workspace.
- The directory is protected by the existing Admin authorization guard and is bounded to the latest 100 partner accounts.
- It displays business/contact details, submitted legal name, masked NIN, profile status, identity submission status, account status, report flag and registration date.
- Raw NIN values and Cloudinary storage identifiers are never returned to the browser.
- The Admin-only selfie endpoint validates the partner-owned private asset and creates a signed download URL expiring after five minutes.
- Admin can approve, suspend, revoke a pending/approved/suspended account, reinstate a suspended account, or report a partner. Each action requires a reason.
- Account-action history is available from the Admin directory. Reports remain separate from account status.
- Admin approval is not identity verification, partner authenticity, or PUDO location activation.

## Full partner and PUDO location detail view

- The Admin partner register provides a full detail view for an individual partner account.
- The detail API is Admin-authorized and returns the partner's business/contact profile, legal name, masked NIN, identity submission/verification statuses, account status/reason and registration/profile timestamps.
- It includes all bounded partner-owned PUDO location records, application state, full submitted physical address and registration notes, captured coordinates and capture metadata, verification decision, activation state, approved capabilities, operating availability, configured capacity and location audit history.
- Partner account action/report history is included in the same detail view.
- Raw NIN values, selfie storage identifiers and public selfie URLs are never included in the detail response. Selfie viewing continues through the separate short-lived private endpoint.
- The detail view is read-only; approval, suspension, revocation, reinstatement and reporting remain separate reason-required Admin actions.

## Customer shipment PUDO selection

- The customer shipment draft loads only PUDO locations with active lifecycle, active activation, approved Operations verification (approved_to_activate) and at least one approved capability.
- Origin and destination selectors list those operational locations directly. They exclude the already-selected opposite endpoint so a PUDO-to-PUDO shipment cannot select the same location twice.
- The selector does not require separate city/state fields that the PUDO application does not currently collect. It displays the registered location name, partner business and full submitted address.
- Shipment submission independently revalidates that each selected PUDO remains active; displaying a location does not imply route eligibility, service coverage, availability, capacity reservation or quote readiness.

## Verification

Focused tests cover profile completion, the explicit unverified state, masked account projection, invalid NIN rejection, partner-owned selfie asset validation, pending account creation, pending profile completion, and the Admin approval gate for location applications. Emulator-dependent Firestore rules tests remain dependent on the user's configured emulator environment.

## Personnel registration and activation dependency

Partner personnel are location-scoped roster records, not partner accounts, Firebase Authentication users, or VeriLyft staff accounts.

The partner may list, register, update, and deactivate personnel only when:
- the partner account status is `approved`;
- the selected PUDO location belongs to that partner;
- the PUDO location lifecycle is `active`; and
- the corresponding `pudoLocationActivations/{locationId}` record has status `active`.

The partner UI reflects the activation state, but authorization is enforced independently by the personnel API and store. Mutating operations re-read partner approval, location ownership/lifecycle, and activation status inside their Firestore transaction. A pending, suspended, or deactivated location cannot be used to manage personnel.

Operational roles are controlled values: `bike_rider`, `driver`, `parcel_handler`, `collection_personnel`, and `delivery_personnel`.

Personnel create, update, and deactivate actions create location audit events. Roster records do not create login credentials or confer staff permissions. Worker identity verification and external NIN verification remain out of scope.
