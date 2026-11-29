# Phase 6 — PUDO partner dashboard and profile completion

**Implementation slice:** Partner dashboard and profile completion  
**Target branch:** `feat/phase6-pudo-partner-profile`  
**Base:** `feat/phase5-admin-operations`

## Scope

Extend the existing PUDO partner account and dashboard. Do not create a second partner authentication or registration system.

Partner profile completion captures:
- Full legal name.
- Existing registered business name, contact name, phone and verified email.
- Nigerian National Identification Number (11 digits).
- Selfie photograph.
- Explicit consent to store the submitted identity information for future verification and PUDO account administration.

## Completion and verification are separate

- New partner accounts start with `profileCompletionStatus: incomplete`.
- Submitting the required details changes profile completion to `complete`.
- Identity submission is recorded as `submitted`.
- Identity verification remains `not_started` until a later phase integrates an independent verification process.
- No NIN authenticity, facial match, liveness or identity verification is claimed by this implementation.
- A partner must complete this profile before submitting a new PUDO location application.

## Sensitive information handling

- Partner profile records remain server-managed in Firestore; Firestore rules deny direct client reads and writes to `pudoPartnerAccounts`.
- The NIN is stored in the partner account record for later verification, but the raw NIN is never returned by the partner account API. The dashboard displays only a masked suffix.
- Selfies are uploaded through a partner-authenticated server endpoint.
- The upload endpoint validates the image MIME type and file signature, enforces a 5MB limit, and stores the Cloudinary asset with authenticated (non-public) delivery.
- Only the opaque asset identifier is stored in Firestore; the public image URL is not returned or persisted.
- NIN values and image bytes must not be written to application logs.
- The partner must explicitly consent before submission.

## Not included in this slice

- Dojah or any other NIN verification provider.
- Admin identity-verification review or approval.
- Worker profile identity capture (covered by the workforce stage).
- PUDO operating availability, capacity or parcel operations.
- Any Firestore data migration, rules deployment, staging data edit or production change.

## Verification

Focused tests cover profile completion, the explicit unverified state, masked account projection, invalid NIN rejection and partner-owned selfie asset validation.
