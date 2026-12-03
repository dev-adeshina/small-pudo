> **SUPERSEDED — NOT STAGING AUTHORITY**
> This earlier implementation note describes the retired Operations verification and Staff workspace model. For staging, Admin approval of a PUDO location also activates it and grants standard default capabilities; partner-account approval remains separate. The PUDO Partner alone configures availability and declared capacity for its own approved locations. Do not implement or restore Staff routes, permissions, or Operations approval from this document.

# Phase 6 — PUDO partner operational availability and capacity

**Implementation slice:** Partner-managed location availability and declared capacity  
**Branch:** `feat/phase6-pudo-availability-capacity`  
**Base:** `feat/phase6-pudo-partner-profile`

## Objective

Allow an Admin-approved PUDO partner to maintain the operating schedule and declared handling limits for the partner's own activated PUDO locations. This is partner self-service configuration, not a transfer of Operations approval authority.

## Partner access conditions

Every read and write is server-authorized and requires all of the following:

- A valid signed-in PUDO partner session with a verified email.
- Partner account status exactly `approved`.
- The selected location belongs to the authenticated partner UID.
- Location lifecycle is `active`.
- The location activation record status is `active`.
- Operations verification remains `approved_to_activate`.
- At least one Operations-approved capability exists.

Pending, suspended and revoked partner accounts are denied. A partner cannot read or configure another partner's location by changing a location ID. Mutation transactions re-read partner status, ownership, lifecycle, activation, verification and capabilities before writing.

## Availability configuration

The partner can maintain:

- An IANA time zone (for example `Africa/Lagos`).
- Overall availability status: available according to schedule or temporarily unavailable.
- A required reason while temporarily unavailable.
- A seven-day weekly schedule, with up to the store's supported opening intervals per day.
- Dated exceptions: closed dates or replacement hours.

All schedule validation is shared with the existing Operations configuration contract: valid time zone, 24-hour time values, non-overlapping intervals, real calendar dates and valid exception semantics.

## Declared capacity

The partner can declare one capacity limit per currently approved location capability:

- Positive maximum.
- Actual unit (for example parcels).
- Basis: at a time, per hour or per day.

Capacity is configuration only. It is not live usage, a reservation, a booking guarantee or an automatic shipment acceptance. Live capacity consumption remains dependent on later parcel intake, custody and operational event records.

When Operations changes the approved capability set, capacity configuration is treated as stale until reconfirmed against the current capability version.

## Data and audit

Partner and Operations configuration use the existing `pudoLocationOperations/{locationId}` document and version history. No parallel availability or capacity data model is introduced.

Every partner save:
- Increments the configuration version.
- Stores the partner UID and actor type `pudo_partner`.
- Creates an immutable version snapshot.
- Adds a location audit event with actor UID, actor type, availability status, capacity count and required reason.

Capability approval and location activation remain Operations-controlled. Integration with the pre-existing `/staff/pudo-operations` workspace is outside this Phase 6 slice and is not a browser acceptance requirement; that route uses the separate legacy staff-workspace authorization flow.

## Explicit boundaries

This slice does not:
- Activate, suspend or deactivate a PUDO location.
- Grant, remove or approve capabilities.
- Approve service coverage or commercial eligibility.
- Create route evidence or approve route distance.
- Reserve capacity, consume capacity or accept shipments.
- Change customer PUDO selection, quotation readiness or DEC-047 eligibility.
- Modify Firestore rules, Firebase resources, staging data or production data.
- Deploy or merge the PR.

## Verification

Automated store tests cover partner ownership, account status, location activation, verification, capability requirements, validation, audit attribution, versioning and stale-capacity behavior. Browser verification is owner-led after pulling the branch and running the local staging configuration.
