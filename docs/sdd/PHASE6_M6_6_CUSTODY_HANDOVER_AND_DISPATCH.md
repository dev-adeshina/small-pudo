# M6.6 — PUDO local movement, intercity handover and recipient fulfilment

**Status:** Implemented on the Phase 7 address-routing and pricing correction branch; awaiting automated validation and staging browser verification. The earlier direct origin-PUDO-to-driver-to-destination-PUDO model is superseded by this operating specification.

## Shipment service combinations

The operational workflow supports all four customer service combinations:

- `pudo_to_pudo`: customer drops at origin PUDO and recipient collects at destination PUDO.
- `door_to_pudo`: origin PUDO optionally collects from sender address; recipient collects at destination PUDO.
- `pudo_to_door`: customer drops at origin PUDO; destination PUDO optionally delivers to recipient address.
- `door_to_door`: origin PUDO optionally collects from sender address and destination PUDO optionally delivers to recipient address.

Local collection and final delivery are optional services selected for the shipment. They are not inserted into PUDO-to-PUDO journeys.

## Operating sequence

### 1. Optional origin-address collection

For address-origin shipments, the origin PUDO partner may assign its own registered local personnel and transport method (bike, car, van or another supported method) to collect the parcel from the sender and bring it to the origin PUDO.

The collection from sender to local worker and the worker's arrival/hand-over at the origin PUDO are separate physical events. The PUDO then performs the existing physical intake inspection and accepts the parcel into PUDO custody. For PUDO-origin shipments, this collection stage is skipped.

### 2. Origin PUDO to intercity transport provider

After origin intake acceptance, the origin PUDO can hand the parcel to the independent intercity transport provider in either of two ways:

- **Provider pickup:** the provider's representative physically collects the parcel at the origin PUDO.
- **PUDO dispatch:** the PUDO assigns its own local transport personnel and sends the parcel to the provider's station; the provider's representative physically receives it there.

The provider is a distinct custodian from the PUDO's local personnel. Provider identity and receiving representative are recorded at the physical handover.

### 3. Intercity movement and destination PUDO receipt

The independent provider transports the parcel between cities. At destination, either:

- the provider delivers directly to the destination PUDO; or
- the destination PUDO assigns its own local personnel to collect the parcel from the provider's station and bring it to the destination PUDO.

The provider-to-worker and worker-to-PUDO handovers are separate events when station collection is used. The destination PUDO records physical receipt and inspection before accepting destination custody.

### 4. Recipient fulfilment

For PUDO-destination shipments, the recipient collects the parcel from the destination PUDO and the collection is recorded.

For address-destination shipments, the destination PUDO may assign its local personnel (bike, car, van or another supported method) to deliver the parcel to the recipient. The handover to the delivery worker and the recipient's acknowledged receipt are separate events.

## Custody invariants

- Assignment, planned dispatch and transport progress do not change custody.
- Only an acknowledged, attributable physical handover changes the current custodian.
- Every handover records parcel/shipment, sending and receiving parties, responsible PUDO personnel or provider representative, location, timestamp, acknowledgement and available parcel photographs.
- PUDO local transport personnel and independent intercity providers are distinct parties and custody states.
- The origin intake inspection and acceptance rules from M6.5 remain in force. Address collection does not bypass inspection.
- Destination receipt includes destination inspection before the parcel is made available for recipient collection or local delivery.
- Idempotency prevents duplicate handover events and duplicate custody transitions.
- Existing append-only shipment event history remains the audit record. No new Firebase collection is required for this workflow.

## PUDO service fees and intercity transport

The existing partner-managed PUDO fee arrangement is retained; no new Admin base-fee configuration is introduced.

- Base PUDO inspection, collection and acceptance fee: the existing partner-agreed base service charge.
- Optional origin collection fee: applies only when origin PUDO local personnel collect from the sender's address.
- Optional dispatch fee: applies only when origin PUDO local transport delivers the parcel to the intercity provider's station. No dispatch fee applies when the provider collects directly from origin PUDO.
- Optional destination collection fee: applies only when destination PUDO local transport collects from the provider's station. No destination collection fee applies when the provider delivers directly to destination PUDO.
- Optional final delivery fee: applies only when destination PUDO local transport delivers to the recipient's address.
- Intercity transport charge remains separate from PUDO service fees.

PUDO service fees are partner-managed under the already-agreed arrangement. The Admin transport-pricing profile remains the authority for intercity transport rates, not a new source of PUDO base-fee settings. Address collection and address delivery are selected by the shipment service type and their partner-configured fees are included in the initial route pricing. Before submitting the shipment, the customer also selects whether the origin provider handover is direct provider pickup or PUDO dispatch to the provider station, and whether destination receipt is direct provider delivery or PUDO collection from the provider station. The corresponding partner-configured dispatch/collection fee is included in the initial quotation only when that option is selected. These selected arrangements are stored on the shipment and immutable route-pricing snapshot; quotation preparation and issuance revalidate them against the shipment and current partner fee versions. The movement API rejects physical handovers that conflict with the customer-selected and priced arrangement.

## Implementation boundary

- Reuse registered PUDO personnel; transport mode (bike, car, van) is recorded separately from personnel role.
- Record independent transport provider and its receiving representative without requiring a provider portal or provider login for this slice.
- Keep PUDO partner identity separate from personnel identity.
- Do not change Firestore rules, create Firebase resources, migrate live records or deploy as part of this code implementation.
- Keep PR #192 draft and unmerged pending owner-led build and staging browser verification.
