# Phase 6 — Staging architecture reset audit

**Status:** Audit initiated; Phase 6 feature development is paused pending remediation.  
**Audit branch:** `feat/phase6-staging-architecture-reset`  
**Audit baseline:** `feat/phase6-m6-2-availability-capacity-integration` at `65bc5fdff73b462ffbf1e453b7f53a3a2cc07f16`.  
**Scope:** M6.1–M6.6 and the staging application dependencies that can reintroduce the legacy Staff model.

## 1. Controlling architecture

The redesigned staging architecture is authoritative. The active actor model is:

- **Admin** — platform administration and approval authority.
- **PUDO Partner** — partner account and owned-location management, subject to Admin approval and policy.
- **Worker** — a distinct operational identity for people performing assigned PUDO work.
- **Customer** — shipment booking and customer-facing actions.

There is no Staff identity, Staff workspace, Staff sign-in, Staff role, Staff permission-grant authority, or Staff API namespace in the staging architecture.

Do not preserve a Staff dependency by renaming a route, hiding a menu item, or leaving a Staff-authorized API behind the UI. New staging workflows must authorize against the appropriate Admin, Partner, Worker, or Customer identity. Legacy code is not an implementation template.

Historical records may retain their original actor labels and provenance for audit integrity. Such records are read-only history and must never confer current authority. This audit does not authorize deleting or rewriting historical Firestore data.

## 2. Confirmed findings

### 2.1 M6.2 has a live Staff authorization dependency

The M6.2 branch still contains:

- `app/staff/pudo-operations/*` and `app/api/staff/pudo-operations/*`.
- `app/staff/pudo-network-connections/*` and `app/api/staff/pudo-network-connections/*`.
- `lib/server/staff-workspace-auth.ts`, which accepts any valid, email-verified Firebase user as a Staff workspace session; it does not establish Admin authority.
- `lib/server/pudo-location-operations-store-core.ts`, which imports `hasStaffActionPermission` / `hasStaffActionPermissionInTransaction`, checks `pudo_location.manage_operations`, and describes its actor as a Staff identity.
- `lib/server/pudo-network-connection-store-core.ts`, which checks `pudo_network_connection.view`, `pudo_network_connection.propose`, and `pudo_network_connection.approve` through the legacy Staff permission-grant store.
- Tests named and written around Staff Operations and Staff action permissions.

This is an authorization and domain-service dependency, not merely a URL naming issue.

### 2.2 M6.2 duplicates partner-owned availability/capacity management

The partner workflow already exists at:

- `/pudo-partner/operations`
- `/api/pudo-partner/operations/[locationId]`
- `lib/server/pudo-partner-operations-store-core.ts`

The partner store authenticates the PUDO Partner, checks Admin approval, verifies location ownership and Admin location approval/activation, and limits configuration to the partner's own location.

The legacy `/staff/pudo-operations` UI and API provide a second route for changing the same operating configuration through Staff permission grants. That duplicate authority must not be carried into staging. Partner-owned configuration remains partner self-service; any Admin operational view must be explicitly Admin-authorized and must not create a second configuration authority.

### 2.3 Pairwise network connections are not part of the approved staging operating model

The earlier design treated each origin/destination PUDO pair as a separately proposed and approved network connection. That is not required for the confirmed staging operation. Customers select an approved, available origin PUDO and an approved, available destination PUDO independently; the assigned driver performs collection and transportation. Eligibility evaluates each endpoint's approval, activation, required capability, current availability and configured capacity directly. No Admin-created pairwise connection or connection record is required.

### 2.4 The legacy Staff workspace is still present in the staging branch

The recursive tree at the audit baseline contains:

- **17** files under `app/staff/`.
- **25** route files under `app/api/staff/`.
- **4** Staff-management files under `app/admin/staff/` and `app/api/admin/staff/`.
- Staff-specific UI components, authentication helpers, permission-grant services, provisioning scripts, tests, and active SDD documents.

Therefore the problem is broader than the two URLs raised during M6.2 acceptance.

### 2.5 Earlier Phase 6 documentation contains superseded assumptions

`docs/sdd/PHASE6_PUDO_OPERATIONAL_AVAILABILITY_CAPACITY.md` still says that partner operations require an Operations verification record, that Operations controls activation/capabilities, and that the old `/staff/pudo-operations` workspace is a separate legacy flow.

Those statements conflict with the owner-approved staging decision implemented in PR #187: Admin location approval creates the approval record, activation and standard default capabilities in one transaction; partner-account approval remains independent. The older statements must be replaced or clearly marked as historical and superseded so they cannot guide future implementation.

PR #189's description also says it aligns “staff and network operational readiness” and retains Staff Operations access. That description is not an acceptable target architecture.

## 3. Repository inventory and disposition

### 3.1 Staff pages

The baseline has these 17 pages:

- `app/staff/page.tsx`
- `app/staff/layout.tsx`
- `app/staff/sign-in/page.tsx`
- `app/staff/accept-invitation/page.tsx`
- `app/staff/pudo-locations/page.tsx`
- `app/staff/pudo-locations/[locationId]/page.tsx`
- `app/staff/pudo-verifications/page.tsx`
- `app/staff/pudo-verifications/[locationId]/page.tsx`
- `app/staff/pudo-directory/page.tsx`
- `app/staff/pudo-operations/page.tsx`
- `app/staff/pudo-operations/[locationId]/page.tsx`
- `app/staff/pudo-network-connections/page.tsx`
- `app/staff/commercial-pricing-definitions/page.tsx`
- `app/staff/commercial-quotation-readiness/page.tsx`
- `app/staff/commercial-route-distance/page.tsx`
- `app/staff/operational-cost-definitions/page.tsx`
- `app/staff/delegations/page.tsx`

Disposition:
- PUDO location approval/administration must use the existing Admin PUDO location workflow, not Staff verification or activation.
- Remove pairwise PUDO network-connection governance entirely; do not recreate it under Admin authorization.
- Partner availability/capacity configuration remains on the Partner portal. Remove the duplicate Staff write surface. If Admin needs oversight, implement a read-only Admin view under Admin authorization.
- The old Staff PUDO verification/inspection queue must not be an approval authority in the new staging workflow. Preserve any legitimate historical evidence as historical data; do not use legacy verification records as a new eligibility gate.
- The old Staff directory may be replaced by an Admin directory only where an actual Admin operational need exists.
- Commercial pricing, quotation readiness, route-distance and operational-cost pages are not part of the new Phase 6 authority model. Do not mechanically migrate the old Staff workflows. Keep them out of the staging Staff surface and redesign under Admin only when their current staging business decisions and authority model have been explicitly confirmed.
- Remove the Staff overview, layout, sign-in, invitation activation and delegation surfaces from staging.

### 3.2 Staff API routes

The baseline has these 25 files under `app/api/staff/`:

- `commercial-quotation-readiness/commercial-terms/route.ts`
- `commercial-quotation-readiness/commercial-terms/revoke/route.ts`
- `commercial-quotation-readiness/eligibility/route.ts`
- `commercial-quotation-readiness/operational-evidence/route.ts`
- `commercial-quotation-readiness/operational-evidence/[evidenceId]/review/route.ts`
- `commercial-quotation-readiness/operational-evidence/[evidenceId]/revoke/route.ts`
- `commercial-quotation-readiness/pudo-capabilities/route.ts`
- `commercial-quotation-readiness/route-evidence/queue/route.ts`
- `commercial-quotation-readiness/route-evidence/[evidenceId]/review/route.ts`
- `delegations/route.ts`
- `delegations/[grantId]/route.ts`
- `invitations/activate/route.ts`
- `pudo-directory/route.ts`
- `pudo-locations/route.ts`
- `pudo-locations/[locationId]/route.ts`
- `pudo-locations/[locationId]/activation/route.ts`
- `pudo-locations/[locationId]/capabilities/route.ts`
- `pudo-network-connections/route.ts`
- `pudo-network-connections/[connectionId]/route.ts`
- `pudo-operations/route.ts`
- `pudo-operations/[locationId]/route.ts`
- `pudo-verifications/route.ts`
- `pudo-verifications/[locationId]/route.ts`
- `pudo-verifications/[locationId]/decision/route.ts`
- `pudo-verifications/[locationId]/inspections/route.ts`

No route may remain accessible merely because its page is hidden. For every route, either:
1. migrate the necessary capability to an Admin-, Partner-, Worker- or Customer-authorized API; or
2. remove the obsolete route from the staging application.

### 3.3 Admin Staff-management surface

The baseline also contains:

- `app/admin/staff/page.tsx`
- `app/api/admin/staff/route.ts`
- `app/api/admin/staff/[uid]/route.ts`
- `app/api/admin/staff/invitations/[invitationId]/route.ts`

These are Admin-authorized management interfaces for the legacy Staff identity and permission-grant model. They are not an Admin identity feature. They must be removed from the staging architecture rather than retained as a way to recreate Staff accounts.

### 3.4 Legacy Staff infrastructure requiring dependency tracing

The baseline contains:

- `components/staff/StaffActionDialog.tsx`
- `components/staff/StaffActivationProvider.tsx`
- `lib/server/staff-management-auth.ts`
- `lib/server/staff-management-core.ts`
- `lib/server/staff-management-store.ts`
- `lib/server/staff-permission-grants-core.ts`
- `lib/server/staff-workspace-auth.ts`
- `scripts/provision-staff-permission-administrator.mjs`
- Staff-management and Staff-permission tests and SDD documents.

These must not be deleted blindly before all imports and consumers are migrated. The implementation pass must identify every remaining consumer, migrate any genuinely required capability to the approved actor model, then remove unused Staff-only modules and tests. Firestore collection names and historical documents may remain for audit/data-retention purposes, but no new staging authorization decision may read Staff permission grants.

## 4. M6.1–M6.6 target architecture

| Slice | Target actor and authority | Required boundary |
|---|---|---|
| M6.1 Partner dashboard/activity | PUDO Partner | Dashboard is restricted to the authenticated partner's own locations and safe audit projections. Admin oversight, if required, is separately Admin-authorized. |
| M6.2 Availability/capacity | PUDO Partner configures own location; Admin may oversee read-only | One partner write authority. Schedules and declared limits are configuration only, not live remaining capacity. No Staff API/store dependency. |
| M6.3 Worker profiles/management | PUDO Partner manages; Worker is a distinct identity | A worker must not be a Staff record or merely a roster name. Define worker authentication, ownership, activation, role scope and audit attribution independently. |
| M6.4 Incoming parcel identification | Authorized Worker, with partner location context | Verify an actual shipment/parcel reference and destination location; reject unknown, duplicate, mismatched or unauthorized intake. Do not create synthetic parcel records. |
| M6.5 Parcel intake/inspection | Authorized Worker | Persist measured facts, inspection and evidence, and actual physical receipt. Physical custody begins only at attributable physical acceptance. |
| M6.6 Custody handover/dispatch | Authorized Worker and accountable receiving party | Assignment is not custody. Persist actual handover/receipt/dispatch events and attributable confirmations. |

Admin authority must be enforced with the existing Admin authorization contract where Admin is the actor. Partner operations must use the partner authorization and ownership checks. Worker actions must use a purpose-built Worker identity/authorization model. Do not reuse Staff authentication or permission-grant services for any of these actors.

## 5. Required remediation sequence

1. Complete the dependency trace for all 17 Staff pages, 25 Staff API routes, four Admin Staff-management routes, Staff UI components, server helpers, Firestore rules, tests, scripts and active documentation.
2. Remove pairwise PUDO network-connection UI, APIs, stores and connection-based eligibility. Evaluate the two selected endpoints independently from current approved location and partner operations records.
3. Remove the duplicate Staff availability/capacity write interface. Keep the Partner portal as the single configuration authority; add Admin read-only oversight only if needed.
4. Consolidate PUDO location approval/activation/capability management under the Admin workflow from PR #187. Retire the old Staff verification/activation routes from new staging operations.
5. Decide disposition for the remaining legacy commercial/Staff surfaces: remove from staging or redesign under Admin only against confirmed current business decisions. Do not import old pricing, quotation or cost authority by default.
6. Remove the Staff account-management, invitation, activation, delegation and permission-grant paths from staging after consumers are migrated.
7. Introduce architectural regression tests that reject:
   - `/staff/*` pages and `/api/staff/*` route files in the staging build;
   - new imports or calls to Staff workspace authorization and Staff permission-grant services from active staging workflows;
   - Staff permission collections as a source of new staging authorization;
   - Staff identity as an actor for new operational events.
8. Update Phase 6 and platform SDD documents so superseded Staff/Operations approval assumptions cannot be used as implementation guidance.
9. Run focused tests, lint, production build and owner-led browser acceptance on the corrected branch. Keep all PRs draft and unmerged until acceptance.

## 6. Safety and migration constraints

- This is a code and architecture correction only.
- Do not edit Firestore documents, rules, indexes, Firebase project resources, Storage resources, credentials or deployments as part of this audit/remediation without separate explicit approval.
- Do not delete historical audit events, Staff identity records, Staff permission documents, or other persisted records as part of route removal.
- Do not reinterpret historical Staff actor labels as current Admin or Worker actions.
- Do not introduce a new Staff compatibility adapter.
- Do not claim a clean architecture merely because navigation links or page components have been hidden; server routes and service dependencies must also be removed or migrated.
- PRs #188 and #189 remain unmerged while this reset is in progress. No new M6.3–M6.6 feature implementation should start until the reset and regression gates pass.

## 7. Validation status

This audit is based on repository source at the M6.2 branch head and the PR #185–#189 file inventories. It is a source-level finding, not a claim that all remaining Staff references or consumers have already been exhaustively removed. The implementation phase must finish the cross-repository dependency trace and validate the resulting staging build.

Confirmed at audit start:
- M6.2 focused tests: 10 passed, 0 failed (owner-provided run).
- M6.2 lint: passed (owner-provided run).
- M6.2 production build: passed (owner-provided run).
- Those checks do not validate the architecture boundary and do not make the existing Staff-authorized routes acceptable.


## 8. Remediation progress

**Status:** Implementation in progress. The original audit inventory above is a baseline snapshot, not a statement that these routes remain present.

Completed on the reset branch:
- Removed all 17 legacy `app/staff/*` page files and all 25 `app/api/staff/*` route files from the staging application.
- Removed all four Admin Staff-account management page/API files. Admin no longer provisions, invites, activates, or delegates Staff identities in staging.
- Removed the legacy Staff workspace layout, sign-in and activation UI, Staff action dialog, Staff workspace authentication, Staff management services, Staff permission-grant service, and Staff permission-administrator provisioning script.
- Removed Staff-authorized PUDO candidate, verification, activation, capability, directory, and duplicate Operations pages/APIs and their now-unused stores. The Admin PUDO approval/activation workflow remains the authority; partner self-service remains the sole availability/capacity write authority.
- Removed the pairwise PUDO network-connection page, Admin/API endpoints, store and connection-based eligibility logic. No connection collection is read or written by active staging code.
- Reworked shipment PUDO eligibility to check each selected endpoint's Admin approval, activation, partner-account approval, required physical action capability, current local opening schedule, configured action capacity and capability-version consistency.
- Added regression coverage proving PUDO-to-PUDO eligibility does not depend on a network-connection record.
- Kept `/pudo-partner/operations` and its partner-authorized, owner-scoped API intact.
- Kept the shared availability resolver/validation utilities without the former Staff Operations store.
- Removed the retired pre-canonical DEC-047 evidence/decision dependency from the active PUDO-to-PUDO eligibility evaluator. Canonical shipment preflight now reads current Partner-managed availability/capacity configuration directly. Address endpoints remain blocked pending authoritative address mapping.
- Marked superseded Phase 6 Operations/Staff documents and the historical Staff management/permission documents as non-authoritative.
- Added `tests/staging-actor-architecture.test.mjs` to reject Staff routes, Staff authorization imports, Staff permission collections, and incorrect PUDO API actor boundaries.

Not yet complete:
- Run the full dependency/build/test audit on the exact reset branch head and repair any dangling imports or obsolete test references.
- Inspect Firestore rules for legacy Staff permission paths. No rules have been changed or deployed; any rules change will be handled separately under the existing approval boundary.
- Review all remaining historical references and ensure they are explicitly archival rather than active staging guidance.
- Verify Admin PUDO location and partner governance, Partner operations and Admin shipment eligibility in the optimized browser build.
- Confirm all Phase 6 M6.1–M6.6 dependencies conform to Admin, Partner, Worker and Customer boundaries before resuming feature work.

The reset is not considered complete until these remaining checks pass. No PR has been merged and no Firebase resource, Firestore data, rules, credential or deployment has been changed.


## 9. Owner-confirmed availability-led shipment model — 30 November 2026

The owner confirmed the governing staging flow:

**Approved PUDO locations → Availability and capacity → Shipment booking → Driver dispatch → Physical custody and delivery.**

Consequences for implementation:
- Origin and destination PUDOs are selected independently from eligible locations. They do not need a preconfigured relationship or connection record.
- A driver collects from the selected origin and transports to the selected destination.
- M6.2 shipment preflight checks each endpoint directly against current Admin approval, activation, partner-account approval, required capability, partner-managed opening schedule and action-specific configured capacity.
- Configured capacity is not live remaining capacity and is not reserved by eligibility or booking. Actual consumption must follow physical parcel intake/custody events in M6.5/M6.6.
- Dispatch assignment, booking, and route planning are not physical custody. Custody begins only when an attributable physical acceptance event is recorded.
- Historical connection records, if any, remain untouched. No Firestore rules, Firebase resources, data or deployments are changed by this code correction.

The earlier Section 3.1/5/8 baseline inventory and remediation history should be read as audit chronology. Any prior statement that network connections should be migrated to Admin is superseded by this owner-confirmed model.
