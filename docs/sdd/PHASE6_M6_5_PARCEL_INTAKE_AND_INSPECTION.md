# M6.5 — Parcel intake and physical inspection

**Status:** Implemented in the Phase 6 feature branch; focused tests, full lint/type/build and live browser acceptance remain pending.

## Per-parcel activity record

- The partner selects one confirmed shipment, one parcel and an active registered worker at the selected origin PUDO.
- Each worker assignment, inspection and intake decision is a distinct append-only shipment event.
- The authenticated PUDO Partner is the API recorder; the selected worker ID, name and role are snapshotted as the person who physically performed the activity. A separate `worker_assigned` event must assign that active worker to the parcel at the selected PUDO before they can record inspection or intake actions. Reassignment is another timeline event.
- Event time is server-generated. The UI does not accept a manually typed timestamp.
- A parcel can be inspected only against its confirmed booking. Inspection records actual weight, length, width, height, units, physical condition, packaging condition, contents-match observation, visible damage, discrepancy notes and inspection result.
- Accept, refuse and hold decisions are separate timeline events. Refusal and hold require a reason. Acceptance requires a passed inspection and is the first event that changes parcel custody to the origin PUDO.
- Each physical-handling event requires one or more newly uploaded photographs for that exact parcel, shipment, location and partner. A photo evidence record can be attached to only one event.
- A parcel with multiple records remains individually traceable; the UI processes each parcel separately rather than applying one photo set to an entire shipment.

## Photo evidence security

- Parcel photographs use a dedicated Cloudinary folder scoped by shipment environment and authenticated asset delivery.
- The API stores Cloudinary public IDs and evidence metadata in the explicitly configured shipment Firestore namespace; it does not store image bytes or expose public image URLs.
- Uploads are restricted to verified partner sessions, approved/active partner-owned PUDOs, active registered workers, confirmed paid shipments, and exact parcel endpoints.
- JPG, PNG and WebP file signatures are checked server-side; each image is limited to 5 MB.
- Viewing requires partner ownership and returns a short-lived private download URL.
- This does not reuse the partner identity-selfie asset as parcel evidence.

## Custody and capacity boundary

- Worker assignment and inspection do not create custody.
- Refused and held intake do not create custody.
- Only the intake_accepted event changes the parcel's current custodian to the origin PUDO and records the accepting worker.
- Intake and subsequent custody events provide the operational source records from which actual parcel occupancy can be derived. Booking and dispatch assignment do not reserve or consume configured capacity.

## Verification

- Pure domain tests cover required photos, measurements, intake reasons and custody transition boundaries.
- Partner API transactions, Cloudinary authenticated delivery, staging browser workflows and end-to-end capacity derivation still require live verification.
