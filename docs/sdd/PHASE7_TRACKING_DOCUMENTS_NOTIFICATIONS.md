# Phase 7 — Shipment Tracking, Documents and Notifications

**Implementation branch:** `feat/phase7-shipment-tracking-documents-notifications`  
**Parent implementation:** PR #192, `feat/phase7-address-routing-and-parcel-pricing`  
**Status:** M7.1 tracking, M7.2 shipment PDFs and M7.3 milestone email delivery are implemented on this branch. GitHub Actions run #36 passed all 111 focused tests and the production build; staging end-to-end verification remains pending.

## Product deliverable

Allow the booking customer, sender and recipient to follow authorized shipment progress, and provide the relevant shipment PDFs and email notifications at verified business milestones.

This is the product roadmap's Phase 7. It is distinct from the address-routing and parcel-pricing correction branch, which is a prerequisite implementation stream.

## M7.1 — Authenticated shipment tracking

### Access rules

- The booking customer retains the existing full shipment-detail view.
- A sender or recipient may track a shipment only after signing in to a verified customer account whose verified email exactly matches the sender or recipient email recorded on the shipment.
- A payer relationship alone grants no shipment-detail access.
- Sender/recipient views expose only the relevant party's own contact details, a generic origin/destination label, parcel identification fields needed for tracking, and approved progress events.
- Sender/recipient views do not expose the quotation, payment state, other party contact details, full address endpoints, customer issue actions, worker identities, operational measurements or evidence references.
- No anonymous tracking token or unauthenticated shipment lookup is introduced.

### Customer-visible event policy

The following verified progress events are visible to the booking customer, sender and recipient:
- Origin PUDO intake accepted, held, refused or explicitly resolved.
- Origin collection arrival at the PUDO.
- Acknowledged physical custody handover.
- Destination PUDO inspection recorded.

Worker assignment, pre-payment measurement inspection, detailed physical measurements, photographs, worker identity and internal operational events remain PUDO/Admin-only.

The tracking API returns only event ID, event type, event time and the approved human-readable summary. It does not return the raw event or evidence payload.

### M7.1 acceptance

- Booking customer can still see their existing shipment timeline and booking/quotation/payment controls.
- Verified sender and recipient accounts can find shipments by exact verified-email relationship.
- A customer with no booking/sender/recipient relationship receives the same not-found response.
- Payer-only identity does not grant tracking access.
- Sender/recipient projections do not expose the other party's contact details, full addresses, quote/payment data, worker details or evidence references.
- Internal assignment and inspection-detail events do not appear in the party timeline.
- Event visibility and role resolution are covered by focused unit tests.

### Landing-page public tracking preview

- The homepage tracker accepts a shipment reference and calls a dedicated, read-only public preview endpoint.
- The public projection contains only the shipment reference, one static label derived from the latest allowlisted customer-visible event, and its timestamp.
- It never returns contact details, endpoint addresses, parcel descriptions, payment/quote information, worker identities, event summaries, evidence references or the raw shipment/event records.
- The preview is not a replacement for authenticated tracking. The landing page directs visitors to sign in or create an account for the full timeline, movement details and documents.
- Responses are uncached and marked noindex. The existing authenticated shipment APIs and their verified-email access rules are unchanged.
- The preview lookup does not create shipment records or mutate Firebase data.

## Customer-facing shipment journey and dedicated tracking page

- Each shipment has a dedicated authenticated tracking page at `/account/shipments/[shipmentId]/tracking`. Shipment history links directly to this page; shipment details also link to it.
- The page renders a customer-friendly milestone journey instead of exposing the raw operational event list. It shows completed, current, upcoming and attention states, with event timestamps for milestones that have actually been recorded.
- Milestones are conditional on the shipment endpoints and the customer's saved provider-handling selections:
  - Address-origin shipments include sender collection and arrival at the origin PUDO.
  - PUDO-origin shipments begin with origin PUDO intake acceptance.
  - Provider pickup and PUDO dispatch are distinct. When the PUDO dispatches to the provider station, the timeline does not claim provider receipt until `provider_received_from_origin_dispatch` is recorded.
  - The intercity `In transit` stage is derived from provider custody and destination arrival; it is not fabricated as a separate physical custody event.
  - Destination station collection appears only when `destinationProviderHandover=pudo_collection` was selected.
  - Address-destination shipments include out-for-delivery and recipient delivery; PUDO-destination shipments include ready-for-collection and recipient collection.
- Intake holds/refusals appear as an attention milestone. Worker assignments and unacknowledged movement plans never complete customer-facing milestones.
- The existing verified-email access rules and event visibility allowlist remain authoritative. The tracking page uses the same authenticated shipment detail API and does not introduce anonymous shipment detail access.
- The details page retains quote, parcel, party and document information; its former raw event list is replaced with a link to the dedicated tracking page.
- `lib/shipment/shipment-milestones.mjs` is a pure projection over the shipment's service options and approved visible events. Focused tests cover PUDO-to-PUDO, PUDO dispatch, address-to-address, optional destination station collection and held intake.

## M7.2 — Shipment PDFs and immutable document records

Required document types:
1. Shipment confirmation, after booking confirmation.
2. Payment receipt, after provider-verified successful payment.
3. Shipment waybill, after booking confirmation.
4. PUDO intake receipt, after actual origin PUDO custody acceptance.
5. Delivery confirmation, after acknowledged recipient delivery or collection.

Document generation must be idempotent per source business event and document type. Each generated version is immutable; a correction creates a new linked version. Document metadata records source event, type, version, generation time, checksum, storage reference and access classification. PDFs must be stored privately and delivered only through an authorized document endpoint.

Default access:
- Shipment confirmation, waybill, PUDO intake receipt and delivery confirmation: sender and recipient, subject to their shipment-party relationship.
- Payment receipt: payer only; a booking customer can access it when that account is also the recorded payer.
- The booking customer retains access to shipment documents under the existing full booking entitlement.
- This customer-facing slice does not expose document downloads to Admin or PUDO accounts; those operational document views are not part of the current Phase 7 customer deliverable.

## M7.3 — Event-driven email notifications

- Email is the primary customer notification channel where configured.
- Send milestone emails and party-specific PDF attachments to sender and recipient only when the recorded contact email matches a verified Firebase account. The booking customer receives progress under the booking entitlement; send payment receipts to the payer. If a payer has no separate booking/sender/recipient entitlement, their email contains payment information only.
- Notifications are triggered only by verified business events. Email delivery never changes shipment, payment, custody or delivery state.
- Deduplicate by business event, intended recipient and channel. Record each attempt and outcome. A successful Resend response is recorded as provider-accepted, not as proof that the message reached the recipient's inbox.
- Retry only within a bounded policy and preserve persistent failures for operational follow-up.
- For milestones requiring a PDF, hold the email until the required document set is generated and privately stored; do not send a message claiming an attachment is present when generation failed.
- SMS and Telegram remain out of scope.

## Existing policy boundaries retained

- Booking customer, sender, recipient, payer and physical handover person remain distinct roles.
- Payment alone does not grant shipment-detail access.
- Assignment, dispatch intent and arrival do not prove custody.
- Only an acknowledged physical handover changes custody.
- Storefront orders and independent shipment bookings remain separate.
- No Admin base PUDO fee configuration is introduced.
- No new Firebase project/database, Firestore collection deployment, rules change, data migration or production data edit is included in this implementation branch.

## Current implementation record

M7.1 source changes:
- `lib/shipment/customer-tracking.mjs`: verified-email party access resolution, customer-visible event allowlist and sanitized event projection.
- `app/api/account/shipments/route.ts`: booking-customer, sender and recipient shipment history.
- `app/api/account/shipments/[shipmentId]/route.ts`: role-scoped detail projection.
- `app/account/shipment-history/page.tsx` and `app/account/shipments/[shipmentId]/page.tsx`: role-aware tracking presentation.
- `app/api/pudo-partner/parcel-timeline/route.ts` and `app/api/pudo-partner/parcel-movements/route.ts`: approved progress-event visibility.
- `tests/customer-tracking.test.mjs`: role, visibility and data-projection tests.

M7.2 and M7.3 implementation record:
- `lib/shipment/phase7-delivery.mjs` generates text-based PDFs for shipment confirmation, payer-only payment receipt, sender/recipient-specific waybills, accepted PUDO intake, and final recipient delivery/collection.
- PDFs are uploaded as authenticated raw Cloudinary assets. Firestore stores immutable metadata only: document type/version, source event, checksum, storage reference, content type, byte size and access classification. The application does not persist a public asset URL.
- `GET /api/account/shipments/[shipmentId]/documents/[documentId]` rechecks the verified account's booking/sender/recipient entitlement or the separate payer receipt entitlement, then issues a short-lived authenticated download URL. Customer shipment detail now exposes Download PDF controls.
- Booking confirmation documents are generated only after the payment command has provider-verified the exact accepted quote payment. PUDO intake receipts are generated only after `intake_accepted`; delivery confirmations only after the final acknowledged `recipient_delivery` or `recipient_collection` handover.
- Waybills are party-specific copies and show only that copy's party contact details. Payment receipts are restricted to the recorded payer UID; payer-only email contains no shipment tracking link and grants no shipment-detail access.
- Milestone emails use the existing Resend integration and `RESEND_API_KEY` / `EMAIL_FROM` configuration. Sender and recipient receive milestone emails and their party-specific PDF attachments only when the recorded contact email matches a verified Firebase account. The booking customer receives progress under the booking entitlement; the payer receives payment confirmation/receipt only unless that same account also holds booking-party or sender/recipient entitlement.
- Notification intent is deduplicated by event, recipient and channel. Each Resend attempt is append-only; delivery is recorded only after provider acceptance, with at most three attempts. Persistent failures remain in the notification/attempt records. Document-generation failures are separately retained for operational follow-up and can be recovered when the same idempotent event is processed again.
- No real-time in-app notification centre, chat, Realtime Database or custom WebSocket service is included. Email is the Phase 7 notification channel.
- No Firestore rules, Firebase project/database provisioning, migration, direct live record edit or deployment was performed. Document and notification records use the existing shipment namespace and adapter paths; per-shipment document-generation failure records are created on demand for operational follow-up. Cloudinary remains the existing asset provider.

Automated validation:
- GitHub Actions “Shipment workflow validation” run #36: 111 tests passed, 0 failed.
- Production build passed.

Staging verification still required:
- Booking confirmation and sender/recipient-specific waybills.
- Payer-only receipt access and email.
- PUDO intake receipt after accepted custody.
- Delivery confirmation after recipient collection/delivery.
- Verified-account email recipient checks, notification deduplication and bounded failure handling.

The sender/recipient document email policy continues to respect verified account relationships and the payer's separate receipt entitlement.


## Landing-page send and quote handoff

- The landing-page **Get a quote** form resolves each selected city/state to an eligible operational PUDO route anchor. It prefers the nearest approved PUDO in the selected city; if that city has none, it selects the nearest eligible PUDO elsewhere in the selected state, measured from the selected city's map point.
- PUDO candidates are revalidated server-side against the canonical booking authority: active lifecycle, active activation, Admin approval, approved partner account, and the required `parcel_handover` and `custody_acceptance` capabilities. Locations without reviewed city/state geography or valid coordinates are excluded.
- The route calculator receives the selected origin and destination PUDO coordinates, not arbitrary city geocoder points. It uses the currently published Admin routing provider and reuses the canonical parcel transport-pricing calculation.
- The preview returns the road distance between those PUDO locations and an indicative intercity transport component only. It is not a payable quote and does not include partner-configured PUDO service fees, optional local collection/delivery services, or the final operational endpoint selections. The customer workspace remains authoritative for the complete quotation.
- If the selected state has no eligible PUDO with valid route coordinates, the public estimate returns a clear unavailable response instead of silently routing between unrelated map points.
- The public estimate endpoint is read-only: it creates no shipment, quote, pricing snapshot, or Firestore write. It accepts city/state and declared parcel inputs only; it never accepts client-supplied coordinates, distance, rate, or amount.
- The landing-page **Send an item** form offers account sign-in or registration after the user completes the initial details. A short-lived browser session draft carries sender details, selected cities and declared measurements into /account/shipments/new; it is removed after the booking workspace reads it.
- Customer sign-in and the post-registration sign-in link preserve a same-origin return path to the shipment workspace. Registration still requires email verification before sign-in.
- No Admin authentication is exposed or bypassed, no Admin route endpoint is made public, and no Firebase rules, resources, or stored records are changed by this landing-page flow.


## Public recipient tracking by shipment reference

The landing-page tracker now offers a dedicated `/track-shipment` experience. A recipient enters the shipment reference shared by the sender and can view the recipient-facing milestone journey without creating an account or signing in.

The public API returns only:
- the shipment reference;
- approved milestone labels, descriptions and timestamps;
- broad PUDO name/city/state context where appropriate.

The public projection filters source events to those explicitly visible to the `recipient` party and to an explicit milestone/handover allowlist. It does not return sender or recipient contact details, full street addresses, payment or quote information, worker identities/assignments, internal notes, photo evidence, or downloadable documents. Authenticated shipment tracking and document access remain behind the existing verified-account authorization boundary.

The shipment reference is a bearer capability for this limited public view. Before enabling broad public production traffic, the endpoint must be protected by a distributed edge/API rate limit and monitoring; an in-process limiter is not sufficient in a serverless deployment. This public page does not grant access to documents or shipment actions.
