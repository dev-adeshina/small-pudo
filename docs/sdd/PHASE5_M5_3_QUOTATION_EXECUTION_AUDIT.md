# Phase 5 M5.3 — Quotation execution audit

**Status:** Readiness and authority audit completed; authoritative customer quotation issuance remains blocked by owner-approved commercial and DEC-047 prerequisites.  
**Branch:** `feat/phase5-admin-operations`  
**PR:** #184  
**Audit baseline:** `7ea82d3c7facf523a6c31e37112eb860e9eb0e2d`  
**Date:** 29 November 2026

## 1. M5.3 outcome

M5.3 is the controlled transition from a reviewed canonical M4 shipment to an authoritative customer quotation, exact-version customer acceptance, and the existing payment handoff.

The workflow must use the shared approved commercial pricing authority. Admin must not enter or override a customer price manually. An issued quotation must preserve the exact approved pricing version, input values and sources, itemized charges, currency/arithmetic treatment, eligibility decision, issue time, expiry, separate physical handover deadline, and actor attribution.

**This audit does not mark M5.3 complete.** The source decision records explicitly defer several commercial values and keep all twelve DEC-047 service/endpoint combinations unavailable by default. No rates, formulas, currency, fee/tax treatment, or numerical deadlines are to be invented to make the workflow appear complete.

## 2. Existing foundations found on the Phase 5 branch

The following are already present and should be reused rather than duplicated:

| Area | Existing source | What it provides |
|---|---|---|
| Pricing configuration UI | `app/admin/commercial-pricing-definitions/page.tsx` | Versioned service pricing definitions, inputs, expression components, parcel characteristics and activity applicability/treatment |
| Pricing configuration API | `app/api/admin/commercial-pricing-definitions/**` | Read, propose, revise, submit, independently approve, and publish versioned definitions |
| Pricing persistence/governance | `lib/server/commercial-pricing-store-core.ts` | Immutable versions, proposer/approver separation and controlled publication |
| Calculation engine | `lib/server/commercial-pricing-engine-core.ts` | Validates configured inputs and evaluates configured arithmetic expressions; result is explicitly marked non-authoritative until wrapped by approved commercial terms |
| Input adapters | `lib/server/commercial-parcel-pricing-input-adapter-core.ts`, `lib/server/commercial-route-pricing-input-adapter-core.ts` | Maps supported parcel and approved route-distance evidence into configured numeric inputs |
| Operational/DEC-047 readiness | `lib/server/commercial-quotation-readiness-core.ts` | PUDO capability, coverage, availability, capacity, route-evidence review and exact endpoint eligibility checks |
| Commercial terms | `/staff/commercial-quotation-readiness` and `app/api/staff/commercial-quotation-readiness/commercial-terms/route.ts` | Records service-specific terms against an exact approved/published pricing version |
| Canonical quote commands | `lib/shipment/quote-commands.mjs` | Admin issue command and customer exact-current-revision acceptance, with expiry, ownership, idempotency, events and shipment state transitions |
| Canonical customer quote view | `app/account/quotes/page.tsx`, `app/api/account/quotes/route.ts` | Lists quotes attached to canonical shipment records |
| Customer acceptance | `app/api/account/quotes/[quoteId]/accept/route.ts` | Verifies ownership and invokes canonical acceptance |
| Payment handoff | `app/api/account/shipments/[shipmentId]/payment/route.ts` | Existing canonical shipment payment path; must bind to the accepted quote revision |

## 3. Binding commercial decisions and blockers

DEC-048 is authoritative. Its accepted/deferred outcomes are:

- **Accepted:** one parcel and one itemized quote per independent booking for minimum launch.
- **Accepted:** only minimum-necessary service-specific inputs, with approved source, source classification, units, precision, explicit conversions, validation and missing-value behaviour.
- **Accepted:** quote validity and physical handover deadline are separate service-specific terms.
- **Accepted:** pricing proposal, Operations validation, Finance review and independent approval are separate.
- **Accepted:** one shared pricing-rule authority wherever storefront delivery and independent shipment pricing inputs overlap.
- **Deferred:** the fixed/calculated/hybrid model for each of Standard, Express and Scheduled.
- **Deferred:** actual rates, formulas, coefficients, distance bands, minimums, currency, precision, rounding, tax, surcharge, discount and other fee treatment.
- **Unresolved:** numerical quote-validity and handover durations, their triggers and missed-deadline outcomes.

The current SDD states that all twelve DEC-047 service/endpoint combinations remain pending verification and unavailable by default. A published pricing definition alone does not make a service quotable.

Consequently, the following cannot be enabled by this PR without new, attributable business/Operations/Finance approvals:
1. An authoritative Standard/Express/Scheduled customer price.
2. A transport charge rate or model.
3. A volumetric-weight divisor, conversion, weight band or minimum charge.
4. A currency or monetary rounding policy.
5. Tax, surcharge, discount or fee values/treatment.
6. Quote expiry or physical handover duration.
7. A positive DEC-047 decision for a service/endpoint combination without the required current evidence and Operations approval.

## 4. Important integration gaps and contract mismatches

1. **Canonical Admin issuance is not wired to approved pricing.** The Admin shipment detail currently displays a generic independent eligibility/pricing gate. The canonical `issueQuote()` command accepts caller-supplied quote data; it does not itself load an approved pricing version, validate DEC-047, calculate charges or verify approved commercial terms. It must not be exposed as a manual amount-entry action.

2. **Distance is no longer a universal quote-contract requirement.** The M5.3 technical change now makes `distanceKm` optional in `createQuoteRevisionContract()`; a supplied value remains validated, and a configured `route.distance` pricing input must still be supplied by the eventual trusted-input adapter. This removes the artificial Door-to-Door constraint without authorising an unconfigured distance charge.

3. **Route evidence is currently coupled to positive PUDO-to-PUDO eligibility.** The readiness store requires a reviewed road-route evidence/review pair when recording and evaluating positive PUDO-to-PUDO eligibility, and the older draft-based quote endpoint independently requires it. The owner's prior operating instruction for this shipment flow is that route-evidence approval is not a quotation prerequisite and Admin arranges transportation manually. This code/decision mismatch must be resolved explicitly before the canonical quote integration reuses the existing readiness path. Route evidence must not be treated as dispatch authority or silently converted into a customer transport rate.

4. **Two quote paths coexist.** `app/api/account/shipment-quotes/**` operates on the older customer-owned `shipmentBookingDrafts` flow and `shipmentQuoteStore`; the M4 canonical shipment path uses `verilyftShipmentData/v1/shipments`, `quoteLineages`, and `lib/shipment/quote-commands.mjs`. M5.3 must complete the canonical path, not introduce a second parallel quotation authority or silently redirect M4 customers into the older draft flow.

5. **Transport charge configuration is not yet an approved customer transport rate card.** The generic pricing expression engine and route-distance adapter are technical primitives. They do not establish an approved transport charging model, zone matrix, per-kilometre rate, weight band, transporter cost pass-through, or customer transport charge. The customer's transport charge and the operational cost paid/arranged with a transporter must remain separate.

6. **Payment remains downstream.** Quote acceptance confirms the commercial booking obligation and moves the canonical shipment to `Awaiting Payment`; it is not payment confirmation, physical handover, intake or custody. Payment initialization must use the exact accepted quote revision.

## 5. Safe implementation boundary for M5.3

The following technical work can proceed without inventing commercial values:

- Keep the pricing definition lifecycle and independent approval controls.
- The canonical Admin shipment detail now provides a read-only quote-readiness endpoint response and pricing preview that reports precise blockers without creating a quote.
- Add canonical Admin issuance only when the server can load a currently published and independently approved pricing version, complete approved commercial terms, current DEC-047 eligibility/evidence, and all configured trusted inputs.
- Calculate on the server only; reject browser-supplied totals and unsupported/missing inputs.
- Persist the exact pricing definition/version, calculation inputs and source provenance, itemized components, currency/arithmetic context, eligibility/evidence references, validity and separate handover terms in the immutable quote revision.
- Keep issuance idempotent and transactional; enforce shipment ownership and Admin authority; never overwrite an issued revision.
- Preserve the customer quote list and exact-version acceptance flow, including expiry and stale-version rejection.
- Ensure payment initialization references the exact accepted quote revision and cannot start from an unaccepted or superseded quote.
- Add focused tests for missing approvals, missing inputs, unsupported service/endpoint combinations, stale/expired evidence, idempotent issuance, revision preservation, ownership, exact-version acceptance and payment handoff.

No manual price override or placeholder rate is permitted.

## 6. Safe M5.3 implementation progress

The canonical Admin shipment detail now includes a read-only quotation preflight:

- It checks that the shipment is in the review lifecycle, that the latest Admin review decision is `review_completed`, and that all Admin review flags are resolved.
- It enforces the DEC-048 minimum-launch one-parcel scope.
- It reports whether the canonical shipment carries a recognised Standard/Express/Scheduled service level.
- It evaluates DEC-047 against the exact requested service level and persisted endpoint identities through the existing readiness authority, and reports the current decision outcome and reason.
- It resolves the exact currently approved/published pricing version and DEC-048 terms, and calculates a non-authoritative preview from supported persisted inputs only when DEC-047 is positive. This preview is not a quote or issuance authority.
- It never calculates a price, creates a quote, or authorises issuance.

**Initial schema finding (now addressed by section 9):** the canonical M4 shipment contract originally persisted only the four endpoint service types. The implementation in section 9 adds an explicit requested DEC-046 serviceCode to new customer-portal submissions; legacy records remain readable without it. The request is not a confirmation or eligibility result.

Focused unit tests cover latest-review-decision precedence, unresolved flags, one-parcel scope, missing service level and the non-authoritative commercial/eligibility gates. These tests still require execution in the user's local worktree. The Firestore rules test suite separately requires a running Firestore emulator.

## 7. Completion criteria

M5.3 can be called complete only when all of the following are true:

1. Each enabled service has an owner-approved pricing model and evidence-backed configuration.
2. All inputs, units, conversions, arithmetic, currency, charge treatment and transport-charge method used by that service are explicitly approved.
3. Quote validity and separate handover terms have approved service-specific values.
4. The exact requested DEC-047 combination has current positive eligibility and Operations evidence; pending combinations remain unavailable.
5. Canonical Admin issuance derives the amount solely from the exact approved configuration and trusted inputs.
6. Immutable quote revisions preserve all commercial and eligibility evidence.
7. The customer can view and accept only their current, unexpired quote version.
8. Acceptance transitions to `Awaiting Payment`; payment initialization binds to that exact accepted version.
9. Tests, lint and production build pass, followed by owner-run staging browser verification.
10. No production Firebase changes or PR merge occur without explicit owner approval.

## 7. Safe technical progress after the initial audit

Commit `70065f9a1794add0629a02f4f43337218340a9e9` changes the canonical quote revision contract so `distanceKm` is optional rather than universally required. If a distance is supplied, it must still be finite and positive. The contract omits the field when absent. This allows a future approved pricing definition to calculate a service without distance while preserving strict validation for distance-based configurations at the pricing-input layer.

Commit `bcfd4374917392ee37c11ee04bf0ef808d474566` adds a contract test for a valid quote revision that has no distance input, while retaining the existing distance-bearing quote test.

This is a narrow contract correction only. It does not authorize quotation issuance, waive a configured `route.distance` input, change DEC-047 eligibility, or resolve the existing route-evidence coupling in the legacy draft quotation path. The new test has been added but has not yet been executed in the user's local environment.

## 8. Current verified status

- M5.2 shipment review: owner-reported browser verification passed.
- M5.2.1 customer information requests: owner-reported end-to-end browser verification passed.
- ESLint: owner reported clean output on commit `7ea82d3`.
- M5.3: exact DEC-047 shipment preflight and approved-pricing read-only preview are integrated; canonical issuance, minor-unit itemization and final commercial approval gates remain outstanding. The underlying DEC-047 combinations still remain unavailable unless current evidence and positive decisions exist.
- No staging or production Firebase data was created or changed by this audit.

## 9. Requested service-level capture — implementation progress

The canonical customer shipment workflow now captures the DEC-046 service catalogue as an explicit customer request:

- `standard`, `express`, and `scheduled` are validated as the only supported requested service-level codes.
- The customer must choose a level; the form does not silently default to Standard.
- Standard and Express copy preserves the approved relationship: journey-specific estimates, with Express shorter for a comparable eligible journey; neither is represented as a guarantee.
- Scheduled is a request for an available date/time window. No dates, slots, cutoffs, reservations or scheduling algorithms are fabricated or offered before those rules and availability sources are approved.
- The selected code is persisted on the canonical shipment record and surfaced in the customer shipment detail and Admin review.
- The Admin view labels it as a **requested** service level, not an eligibility decision or confirmation.
- The quotation preflight recognises all three values but remains fail-closed. DEC-047 operational eligibility, approved pricing configuration and DEC-048 terms remain separate prerequisites.
- Existing legacy/Admin-assisted records without a service code remain readable; new customer-portal submissions require an explicit valid service code.

This is request capture only. It does not activate any of the twelve service/endpoint combinations, produce delivery estimates, reserve scheduled capacity, price a shipment, issue a quote, or confirm a booking.


## 10. DEC-047 exact shipment eligibility preflight — implementation progress

The canonical Admin shipment detail preflight now maps the persisted shipment into the existing DEC-047 readiness authority using all three dimensions:

- Requested service level: Standard, Express or Scheduled.
- Origin endpoint type and, for PUDO origins, the exact PUDO location ID.
- Destination endpoint type and, for PUDO destinations, the exact PUDO location ID.

The mapping covers all four canonical shipment endpoint combinations: PUDO-to-PUDO, Door-to-PUDO, PUDO-to-Door and Door-to-Door. It rejects missing service levels, endpoint-type mismatches and missing PUDO identifiers rather than guessing.

The Admin API calls the existing server-side `evaluateEligibility()` authority and surfaces its current outcome, reason, decision reference and evidence references in the read-only quotation preflight. The preflight treats only an exact positive `eligible` outcome as passed. Pending, not eligible, revoked, expired or otherwise invalid evidence remains blocked. Conditional eligibility is also blocked from quotation until its conditions are separately satisfied.

Address-based endpoint combinations remain pending until authoritative address-to-operational-point mapping is implemented. This is fail-closed and does not mean Door-to-Door must use a PUDO; it means the authoritative mapping required by the current DEC-047 policy has not yet been supplied.

**Route-evidence policy remains unresolved and unchanged.** The existing readiness authority currently requires a reviewed road-route evidence pair for positive PUDO-to-PUDO eligibility. The previously recorded owner instruction says route-evidence approval is not a quotation prerequisite because Admin manually arranges transportation. This implementation deliberately does not bypass or weaken that existing control. The conflict must be reconciled against the governing decision before any policy change.

This is a read-only eligibility integration. It does not create or approve DEC-047 decisions, activate any of the twelve service/endpoint combinations, change operational evidence, calculate prices, bind commercial terms or issue quotes. Approved pricing and DEC-048 terms remain separate issuance gates.

Focused tests now cover all twelve service-level/endpoint-type combinations, exact PUDO identity preservation, missing/mismatched endpoints, positive and pending eligibility, and conditional eligibility remaining blocked. Owner-run local tests, lint, build and staging browser verification are required after pulling the implementation.


## 11. Approved pricing resolution and read-only calculation preview — Batch 2 progress

The canonical Admin shipment detail now resolves the currently approved DEC-048 commercial terms through the existing quotation-readiness authority, and only after Admin review is complete, all review flags are resolved and the exact DEC-047 combination has a positive decision. That resolver verifies the service-specific terms record and the exact pricing definition/version remains current, approved, published and matched to the requested service. This is a read-time resolution for the preview, not a persistent shipment binding; the immutable pricing/terms snapshot must be stored on the eventual issued quote revision.

When (and only when) the shipment has a positive exact DEC-047 eligibility decision, the Admin API prepares a server-side pricing preview from:

- The exact approved pricing definition and immutable version.
- The approved currency, total-only rounding mode/precision, quote-validity duration, separate physical handover window and approved tax/surcharge/discount/fee treatments.
- The one canonical parcel's persisted customer-declared measurements, with its shipment actor/time/source provenance.
- Only supported pricing inputs explicitly mapped from persisted parcel evidence or, when the approved pricing definition requires `route.distance`, current reviewed road-route evidence. Route evidence is not independently fetched as a universal pricing prerequisite by this preview; it is loaded only for an explicitly configured required pricing input.

The existing calculation engine evaluates the exact approved configuration. The Admin preview shows the version, trusted input values, source record references and provenance, component calculations, unrounded total and DEC-048-rounded total. It is explicitly marked non-authoritative. It does not accept browser-supplied amounts or inputs, persist a quote, create customer-payable minor units, or authorise issuance.

The preflight remains blocked even when the preview is ready. Authoritative issuance and immutable quote-revision binding are intentionally left for Batch 3.

**Known monetary boundary:** the canonical quote contract requires integer minor-unit line items and total. DEC-048 currently records total-only rounding, but no approved component-to-minor-unit allocation method is established in the existing contract. This preview therefore does not fabricate line-item minor amounts or claim the rounded preview is an issuable quote total. Batch 3 must resolve and enforce a consistent, approved conversion/allocation rule before quote issuance.

Focused pure tests cover approved total-only rounding modes, exact service/version/terms binding, currency-unit mismatch, negative amounts, non-authoritative status and preservation of pricing input provenance. Owner-run tests, lint, build and staging verification remain required after pulling this batch.


## 12. Immutable quote authority snapshot foundation — implementation in progress

The redesigned canonical quote revision contract now supports an immutable authority snapshot. The snapshot captures the requested service, exact persisted endpoints, positive DEC-047 decision identity and evidence references, the exact approved pricing definition/version, approved DEC-048 terms and currency, trusted input values with source/provenance references, issue time, quote validity and the separate physical handover deadline.

The snapshot validator deliberately does not define or import legacy pricing policy. It does not invent service rates, currency precision, rounding, tax/fee treatment, or a component allocation algorithm. Those values must come from the exact approved commercial terms and pricing version selected for the shipment.

The canonical quote command now fails closed when an authority snapshot is absent, when the captured service/endpoints do not match the shipment, when DEC-047 evidence is expired, or when the quote's pricing version, currency or validity does not match the snapshot. The quote revision contract preserves the validated immutable snapshot when supplied.

Focused tests have been added for snapshot immutability, exact service/endpoint eligibility binding, pricing-version/terms binding, trusted input provenance, separate deadlines, quote revision persistence and command-level fail-closed issuance. These tests have **not yet been run locally**. The Admin issuance API has not yet been wired to construct this snapshot from current server-side records; no new quote issuance capability is exposed by this foundation alone.

This is the first implementation step toward the complete Phase 5 quotation lifecycle. It is limited to the redesigned Phase 3–5 shipment architecture and does not depend on the legacy shipmentBookingDrafts quotation path.

## 13. Approved minor-unit allocation authority — implementation progress

The immutable quote authority snapshot now requires a distinct approved money-allocation record in addition to approved pricing and DEC-048 commercial terms. It captures the exact currency, itemized integer minor-unit amounts, payable total, allocation-policy identity/version, approver, approval timestamp and approval references.

The snapshot validator verifies that:
- The allocation currency matches the approved DEC-048 currency.
- Every itemized amount and the total are non-negative safe integers.
- The payable total equals the sum of the captured itemized amounts.
- The allocation policy identity/version and approval references are present.
- The allocation approval predates or coincides with quote issuance.

The canonical quote command additionally rejects a quote whose currency, payable total or itemized amounts differ from this approved allocation snapshot. This prevents the quote command from treating a non-authoritative rounded preview or arbitrary caller-supplied minor-unit values as a payable amount.

**No allocation policy or algorithm has been invented.** The implementation records an independently approved allocation authority; it does not decide how to convert major-unit calculations into minor units, how to distribute rounding residuals, or how to allocate fees/taxes. Until an actual approved allocation-policy record can be resolved server-side, canonical issuance remains unavailable. The Admin issuance API has not been wired to construct this record, and no browser-provided allocation authority is trusted.

Focused tests now cover allocation snapshot validation, approval timing, total-to-line-item consistency and command-level rejection of altered payable amounts. These tests have not yet been executed locally; lint/build and staging browser verification remain pending.

## 14. Customer quote presentation and final fail-closed refinements

The customer quote list and shipment detail now expose the requested service level, quote validity and the separately captured physical handover deadline. Internal DEC-047 evidence, pricing approval metadata and minor-unit allocation approval records remain server-side; the customer API returns only the quote fields needed to understand and decide on the current revision. Distance is displayed only when a configured quote actually contains it.

The immutable authority snapshot now also requires the exact pricing version to have a publication timestamp no later than issuance. The preflight explicitly identifies the missing independent minor-unit allocation policy/record as an issuance blocker, rather than presenting the non-authoritative pricing preview as an issuable quote.

Additional focused tests cover future-dated pricing publication, exact payable total, exact line-item binding, approved allocation references and immutable nested money records. These tests remain unexecuted in the owner worktree. The customer-facing display refinements also require staging browser verification.

## 15. Calculation-input and route-distance binding

The canonical quote command now compares every persisted quote calculation input with the value captured in the immutable authority snapshot, using the exact approved input key and captured source value. It rejects missing, additional or altered calculation inputs. If a route-distance input was part of the approved pricing definition, the quote's separately displayed `distanceKm` must match that captured route input; if the pricing definition did not use route distance, an unrelated distance value is rejected.

This closes a remaining gap between the read-only pricing preview's trusted source inputs and the eventual immutable quote revision. The change does not make route distance a universal eligibility or quotation prerequisite; it is bound only when the approved pricing configuration explicitly uses `route.distance`.

A focused command test now rejects altered calculation inputs even when the payable amount remains unchanged. Local test execution and lint/build remain outstanding.

## 16. Quote revision contract-level enforcement

The quote revision contract now independently validates the captured authority bindings rather than relying only on the application command. When an authority snapshot is present, the contract requires the revision issue time, currency, pricing version, payable total, itemized line items, validity timestamp, calculation inputs and optional route distance to match that snapshot. This prevents another server-side caller from persisting a revision that bypasses the command's amount/input checks.

Minor-unit itemized totals are summed with integer-safe arithmetic in the authority snapshot validator to avoid JavaScript floating-point precision loss. The contract remains backward-readable for historical revisions without an authority snapshot, while the canonical issue command requires one for every new issue operation.

Focused tests cover direct quote-revision contract rejection of altered inputs and itemization. All new tests remain pending local execution.

## 17. Completed Admin review authority binding

The immutable quote authority snapshot now also requires the latest completed Admin review decision, reviewer identity/time, zero unresolved review flags and the attributable references for resolved flags. The canonical issue command rejects snapshots without that completed-review state and no longer permits issuance from the initial `Submitted` lifecycle state.

This preserves the separation between shipment review and commercial approval: review completion is necessary but does not substitute for DEC-047, approved pricing, DEC-048 terms or the independent minor-unit allocation approval. The review snapshot is an audit record, not a price authority.

Focused tests cover missing/incomplete review decisions and non-zero unresolved flags. These tests have not yet been run locally.


## 18. Verification follow-up and endpoint-authority hardening

Owner-run verification on 29 November reported:
- Focused quotation/contract suite: 48 passed, 1 failed.
- ESLint: passed.
- Optimized production build: passed; 68 pages generated.

The sole test failure was an assertion-message mismatch: the validator correctly rejected a payable total that did not equal the sum of its approved minor-unit line items, while the test regex omitted the word `exact`. The assertion was corrected to match the validator's actual error text. The corrected test has not yet been rerun in the owner's local worktree.

A further review of the immutable snapshot boundary found that an address-based positive DEC-047 record was only checked for endpoint type, not authoritative address-to-operational-point mapping. Because the governing readiness specification keeps address endpoints unavailable until that mapping exists, the snapshot now rejects any address endpoint from quote authority. A focused regression test covers this block. This is intentionally stricter than merely comparing customer-entered address strings; matching strings do not prove operational mapping.

**Commercial-authority boundary remains unchanged.** The repository's governing pricing-readiness records still defer service-specific pricing models, rates/formulae, monetary precision/conversion and charge treatment, and service-specific quote/handover durations. The new minor-unit allocation snapshot is a validation contract, not an approval workflow or an approved policy record. No canonical Admin issuance endpoint has been wired, and no customer-payable quote can be issued through this work.

The existing Admin read-only preview remains the supported M5.3 state until owner-approved commercial decisions and attributable source records exist. No production Firebase data/rules were changed; PR #184 remains draft and unmerged.


A second money-display review found the customer quote page still divided every integer minor-unit amount by 100, which silently assumed two decimal places for every currency. The immutable money-allocation authority now must capture its approved `decimalPlaces`; the customer quote API exposes only that display precision, and the customer page uses it rather than a hard-coded scale. Historical revisions without captured precision are displayed as raw minor units instead of being misrepresented. This does not select a currency or precision; it requires the value to come from the approved allocation record.


The same precision correction is applied consistently to the customer shipment detail and Admin shipment detail. Neither customer nor Admin screens now assume a two-decimal minor-unit scale for quote/payment display. When a historical revision lacks the approved precision snapshot, the UI labels the value as minor units rather than converting it using an inferred scale.


### Verification follow-up — address guard fixtures and Admin detail build

The owner-run verification on ed8d8da found that the new address-endpoint authorisation guard correctly rejected the address-based fixtures used by the general PUDO quote-authority and issuance tests. Those fixtures have been changed to use exact PUDO origin/destination identities, while the dedicated address-endpoint test continues to assert that address mapping is blocked. The guard itself is unchanged.

The same verification found one Admin shipment detail call site still using the old two-argument money formatter. It now passes no precision for parcel-declared value, which is displayed as raw minor units rather than assuming the quote's precision applies to a separate parcel value. The quotation and payment displays continue to use precision captured in the quote authority snapshot.

These corrections have been pushed, but require another owner-run focused test, lint and production build before they can be considered verified.


### Owner verification — 29 November 2026 (commit 5b110da)

The owner pulled commit `5b110da15c30d4f67780f1577b75c8a3529d7ef4` and reported the following local results:

- Focused quotation, authority-snapshot, readiness, shipment-contract and pricing-preview tests: **50 passed, 0 failed**.
- ESLint: **passed**.
- Optimized Next.js production build: **passed**, with 68 pages generated.

This confirms the fixture corrections preserve the address-endpoint guard and the Admin detail money-formatting correction compiles. It does not verify live Firebase authority records or staging browser behaviour, and it does not close the outstanding canonical Admin issuance integration or missing independently approved money-allocation policy. The branch remains draft/unmerged.

## 19. Six-workstream integration audit — 29 November 2026

The requested six-workstream completion pass reviewed the canonical Admin, customer quote, acceptance and payment paths together.

### Workstream status

1. **Server-side authority reconstruction — not complete.** The Admin shipment detail path reconstructs review state, exact DEC-047 eligibility, approved pricing/terms and trusted calculation-preview inputs for read-only preflight. It does not yet construct the complete immutable issuance snapshot from transaction-consistent authoritative records. Address mapping remains unavailable, and all twelve DEC-047 service/endpoint combinations remain pending by default.
2. **Canonical Admin issuance API/UI — not complete.** The Admin shipment route exposes GET and review PATCH operations only. There is no canonical quote-issuance POST endpoint or issuance control. This is intentional while the source authorities remain incomplete; no client-supplied amount or authority snapshot is accepted.
3. **Immutable quote revision and audit — command/persistence foundation complete, endpoint integration pending.** The quote command validates the supplied immutable authority snapshot, writes a revision under the quote lineage, advances the current revision pointer, changes shipment status to Quoted and appends a quote-issued event in one idempotent repository transaction. The missing piece is trusted server-side snapshot reconstruction and the Admin endpoint that invokes it.
4. **Customer exact-revision acceptance — implemented.** The customer quote API exposes the current active revision. Acceptance verifies customer ownership and quote lineage, and the command accepts only the current revision while unexpired; it records the exact accepted revision ID and an append-only event.
5. **Payment exact-revision binding — implemented.** Payment-attempt creation requires Awaiting Payment, a quote ID and accepted revision ID; it reloads the current revision and copies its exact payable minor-unit amount and currency into the attempt. Confirmation requires trusted Paystack verification matching the recorded amount/currency and active accepted revision before booking confirmation.
6. **End-to-end Admin → customer → acceptance → payment verification — not complete.** The customer acceptance and payment command paths have focused automated tests, but the Admin issuance entry point is absent and no genuine eligible/approved commercial authority records exist to run a legitimate staging journey.

### Environment boundary hardening

The customer quote-list, quote-acceptance and payment-initialization endpoints now explicitly require `FIREBASE_PROJECT_ID` (the customer-authentication project) to match the explicitly selected shipment runtime's project ID. A mismatch returns HTTP 503 before shipment or quote records are read or changed. This aligns these customer endpoints with the Admin shipment route's existing project-parity guard and prevents authentication in one Firebase project from authorising access to shipment data in another.

### Binding commercial blockers

The repository has no approved minor-unit allocation policy/approval record. DEC-048 also still defers actual rates and calculation model, currency and precision/conversion, rounding and tax/fee treatment, quote validity, and the separate physical handover duration. These cannot be inferred from the calculation preview or the existing test fixtures. DEC-047 remains pending for all twelve combinations, and address endpoints remain blocked pending authoritative address-to-operational-point mapping.

Accordingly, the canonical Admin issuer must remain unavailable until the owner/Operations/Finance authorities and their attributable records are supplied and approved. The six-workstream pass does not create fake policy, eligibility, approval or shipment data. No Firebase data/rules/resources or production deployment were changed. PR #184 remains draft and unmerged.

## 20. Transaction-bound quotation authority reconstruction — implementation progress

The canonical quote command now accepts a trusted server-side quote factory in addition to the existing immutable quote payload form. The factory is invoked only after the shipment has been read inside the quote command's Firestore transaction, and receives that transaction, the locked shipment snapshot, the exact issue timestamp and a copied clock value. Its returned immutable authority snapshot and quote payload are then validated and persisted by the same transaction. A failed authority reconstruction aborts the transaction before lineage, revision, shipment status, event or idempotency records are written.

The commercial readiness store now accepts that transaction for DEC-047 eligibility and approved DEC-048/pricing-version resolution. Its PUDO activation, verification, capability, eligibility decision, evidence references, typed operational evidence, route evidence/review, commercial terms, pricing lineage, version and approval-workflow reads use the supplied transaction rather than independent reads. Existing read-only callers remain supported without a transaction. The approved-terms result also exposes the attributable pricing approval and publication actors/timestamps from the authoritative pricing lineage, with approval workflow actor consistency checked.

Focused command tests cover execution of the server quote factory within the write transaction and rejection of incomplete factory output. The owner has not yet run these new tests, lint or build.

**Still not implemented:** the Admin quote issuance POST/UI integration and the complete source-to-snapshot builder. The independent minor-unit allocation authority still has no approved source schema or record in this branch, and no allocation algorithm is defined. The implementation must not invent a collection contract or convert the read-only rounded pricing preview into payable minor units. Positive DEC-047 and approved DEC-048 records are also required for an actual staging issuance. No Firebase data, rules, resources or production deployment have been changed; PR #184 remains draft and unmerged.

### Transactional authority assembly builder

A database-independent quote-authority assembly module now joins the server-resolved Admin review, exact positive DEC-047 decision, approved pricing publication, approved DEC-048 terms, trusted pricing preview provenance and a separately supplied approved money-allocation record into the immutable quote payload. It normalizes Firestore timestamps, derives the two deadlines only from approved DEC-048 durations, rejects conditional/non-positive eligibility, rejects missing input provenance, requires allocation precision to match approved DEC-048 precision, and takes payable minor-unit line items/total only from the independent allocation record. It never converts or rounds the preview total into a payable amount.

Focused tests cover successful immutable assembly, absent allocation authority, precision mismatch, non-positive eligibility, missing provenance, optional unused inputs and Firestore-style timestamp normalization. These tests have not yet been run by the owner. The Admin HTTP issuance endpoint/UI and the authoritative source-record resolver for the independent allocation approval remain outstanding; the business must decide whether this is a reusable approved allocation policy or an independently approved per-shipment allocation record before its source schema and workflow can be finalised.

### Route evidence transaction boundary

The approved directed road-route evidence resolver now accepts the same Firestore transaction used by quote issuance. PUDO activation, route-evidence query and associated independent review are read through that transaction, while the existing read-only callers retain their non-transactional behaviour. A focused test verifies that route eligibility starts its PUDO activation reads through the supplied transaction and performs no direct reads. This closes the transaction-aware API gap for route-dependent pricing inputs; the owner should rerun the focused suite after pulling this change.


## 21. Owner-approved staging pricing correction — 29 November 2026

This section supersedes the inherited/main-version commercial pricing assumptions and any earlier audit statements that conflict with the staging decisions below. The earlier sections are retained as implementation history, not as the active staging pricing specification.

**Active staging transport-charge formula:**

`Transport charge = (base road-distance charge + package-type additional road-distance charge + weight additional road-distance charge + applicable collection/delivery PUDO fees) × 1.10`

The 10% applies to the complete subtotal, including both PUDO fees. Base charge is road distance × base rate/km. Package charge is road distance × the configured document/parcel/box rate/km × quantity. Weight charge is road distance × total declared weight in kg × the configured weight rate/kg/km. Each PUDO fee applies only when its corresponding endpoint is a PUDO. Apply each PUDO fee only when that corresponding shipment endpoint is a PUDO.

**Authority:** Admin is Finance for staging. Admin configures and publishes the rate and fees, reviews the server-calculated transport charge, and issues the quotation. There is no separate Finance role, independent Finance approval, or proposer/approver workflow for this staging price configuration.

**Remove from the staging customer-pricing workflow:** expression builders, generic numeric pricing-input definitions, characteristic-expression links, ACT-01–ACT-11 commercial treatment matrix, operational-cost evidence as a pricing input, route-distance evidence as a pricing authority/input, and inherited main-version commercial terms/rules not explicitly adopted for staging.

**Keep separate:** DEC-047 exact service/endpoint eligibility remains an operational gate. Route evidence is not used in the price formula. Any route evidence still required by the current DEC-047 operational PUDO-to-PUDO policy remains solely an eligibility control; it is not a pricing input or transport-dispatch authority. Address endpoints remain blocked until authoritative address-to-operational-point mapping exists.

**Implementation note:** The first staging slice adds a simple Admin rate/fee configuration, versioned persistence, an Admin API, and a pure transport-charge calculator. The Phase 5 branch does not currently contain a GeoMap road-routing provider client/configuration. Do not replace it with straight-line distance or manual route evidence. GeoMap integration and binding to canonical shipment endpoints remain implementation work.

Currency, monetary precision and payment-provider minor-unit conversion must not be guessed. The confirmed formula defines the transport charge; any required representation/conversion for payment must be explicit and verified before issuance/payment is enabled.

See `docs/sdd/PHASE5_STAGING_COMPLETION_PLAN.md` for the active completion sequence.
