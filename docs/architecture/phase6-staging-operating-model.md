# Phase 6 Staging Operating Model

## Governing shipment flow

The staging operating model is:

**Approved PUDO locations → Availability and capacity → Shipment booking → Driver dispatch → Physical custody and delivery.**

## PUDO location selection

- Admin approval activates a PUDO location and grants the standard default capabilities.
- Partner-account approval remains a separate decision from location approval.
- Customers and shipment workflows select origin and destination PUDO locations independently.
- PUDO locations do not require preconfigured pairwise network connections.
- A driver collects from the selected origin PUDO and transports the shipment to the selected destination PUDO.

## Operational eligibility

For a PUDO-to-PUDO shipment, the server evaluates each endpoint independently:

1. The PUDO location is active and Admin-approved.
2. Its partner account is approved.
3. The origin supports parcel handover; the destination supports physical custody acceptance.
4. Its partner-managed availability schedule says it is currently open.
5. Its partner-managed capacity configuration includes a valid limit for the required action.
6. The capacity configuration still matches the current capability version.

The two endpoint checks do not depend on a pudoNetworkConnections record, route pair, or Admin-created relationship.

Configured capacity limits are configuration, not live remaining capacity and not a reservation. Live capacity consumption must be derived from the actual parcel intake and custody lifecycle events delivered in M6.5 and M6.6. A booking or driver assignment does not itself create physical custody.

Address endpoints remain blocked until an authoritative address-to-operational-point mapping exists.

## Actor boundaries

- **Admin:** approves partner accounts and PUDO locations, manages network-wide governance and shipment review.
- **PUDO Partner:** manages availability, capacity and its own station personnel.
- **Driver:** performs collection and transportation assignments; a dispatch assignment is not proof of collection or delivery.
- **PUDO custody events:** record actual physical possession at origin and destination.

## Retired staging functionality

Admin PUDO network-connection creation, review, activation and connection-based route eligibility are not part of the staging operating model. The related UI, APIs, store and tests are removed. Historical Firestore connection records are not rewritten or deleted, and Firestore rules are not changed by this architecture update.
