# M6.6 — Custody handover and dispatch

**Status:** Implemented in the Phase 6 feature branch; focused tests, full lint/type/build and live browser acceptance remain pending.

## Dispatch and physical custody

- A PUDO Partner can assign a parcel to an active registered driver or bike rider at the origin PUDO. The parcel must first be accepted into origin-PUDO custody. The assignment is an append-only timeline event and does not transfer custody.
- The person recording the assignment and the driver being assigned are separately identified.
- A physical transfer to the driver is a separate event. It requires a different active registered worker as the receiving driver, a prior assignment to that driver, one or more parcel photographs, and explicit receiving-person acknowledgement.
- Only the physical handover event changes current custody from origin PUDO to driver.
- The event records the sender worker, receiving driver worker, location, server timestamp, photo evidence references and acknowledgement.

## Destination PUDO receipt

- The destination partner can look up a confirmed paid shipment by its shipment or parcel reference only when the selected location is the booked destination PUDO and is owned by that partner.
- The destination partner selects an active registered destination worker and records a separate worker-assignment timeline event at the destination PUDO before receipt.
- Physical receipt requires parcel photographs and receiving-person acknowledgement. It is accepted only after the parcel is recorded in driver custody.
- Receipt changes current custody from driver to destination PUDO and records the receiving worker and the previous custodian. The current custodian must be the exact driver previously assigned to and handed the parcel; a different driver cannot be substituted at destination.
- Destination receipt is not a recipient delivery confirmation. Address delivery and later delivery-proof workflows remain outside this M6 PUDO-to-PUDO handover slice.

## Timeline and actor boundaries

- Each event is append-only under the canonical shipment event collection and is linked to one parcel.
- The authenticated PUDO Partner is the recorder; the selected registered worker or driver is the person attributed with the physical action.
- Worker and driver identities are location-scoped operational profiles, not Firebase Auth users. The acknowledgement is recorded by the partner on the receiving person's confirmation; this implementation does not claim cryptographic signature, OTP or independent worker login.
- No Staff role, Admin-created PUDO network connection, or booking/dispatch-based custody is introduced.

## Verification

- Domain tests cover non-custodial driver assignment and the allowed custody transitions.
- API authorization, private photo access, driver handover, destination-partner receipt and browser acceptance require live staging verification.
