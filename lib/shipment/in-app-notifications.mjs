import { createHash } from "node:crypto";
import { getAuth } from "firebase-admin/auth";

const ROOT = "verilyftShipmentData";
const VERSION = "v1";
const SUPPORTED_EVENTS = new Set([
  "shipment_submitted",
  "shipment_review_started",
  "payment_verified_booking_confirmed",
  "intake_accepted",
  "intake_held",
  "intake_refused",
  "intake_resolution_recorded",
  "pudo_arrival_recorded",
  "custody_handover_recorded",
  "destination_inspection_recorded",
]);

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const safeReference = (value, fallback) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : fallback;

function notificationCopy(eventType, shipmentReference, event) {
  const reference = shipmentReference;
  const handover = event.handoverType ? String(event.handoverType).replace(/_/g, " ") : "";
  const copy = {
    shipment_submitted: ["New shipment submitted", `Shipment ${reference} has been submitted and is awaiting Admin review.`],
    shipment_review_started: ["Shipment review started", `Admin has started reviewing shipment ${reference}.`],
    payment_verified_booking_confirmed: ["Shipment booking confirmed", `Payment is confirmed for shipment ${reference}. PUDO handling can proceed.`],
    intake_accepted: ["PUDO intake accepted", `The origin PUDO has accepted the physical intake for shipment ${reference}.`],
    intake_held: ["PUDO intake requires attention", `The origin PUDO has placed shipment ${reference} on hold for review.`],
    intake_refused: ["PUDO intake refused", `The origin PUDO has refused intake for shipment ${reference}.`],
    intake_resolution_recorded: ["PUDO intake resolution recorded", `A resolution has been recorded for the intake of shipment ${reference}.`],
    pudo_arrival_recorded: ["PUDO parcel arrival recorded", `A PUDO arrival has been recorded for shipment ${reference}.`],
    custody_handover_recorded: ["Shipment custody updated", `A physical handover (${handover || "parcel movement"}) has been recorded for shipment ${reference}.`],
    destination_inspection_recorded: ["Destination PUDO inspection completed", `The destination PUDO has recorded an inspection for shipment ${reference}.`],
  };
  return copy[eventType] ?? ["Shipment update", `There is a new update for shipment ${reference}.`];
}

export async function publishShipmentInAppNotifications({ runtime, shipmentId, eventId }) {
  if (!runtime?.db || !shipmentId || !eventId) return { created: 0, skipped: "invalid_input" };
  const shipmentRef = runtime.db.collection(ROOT).doc(VERSION).collection("shipments").doc(shipmentId);
  const [shipmentSnapshot, eventSnapshot] = await Promise.all([
    shipmentRef.get(),
    shipmentRef.collection("events").doc(eventId).get(),
  ]);
  if (!shipmentSnapshot.exists || !eventSnapshot.exists) return { created: 0, skipped: "source_not_found" };

  const shipment = shipmentSnapshot.data() ?? {};
  const event = { ...eventSnapshot.data(), eventId };
  if (!SUPPORTED_EVENTS.has(event.eventType)) return { created: 0, skipped: "event_not_supported" };

  const reference = safeReference(shipment.shipmentReference, shipmentId);
  const [title, body] = notificationCopy(event.eventType, reference, event);
  const recipients = new Map();
  const add = (uid, role) => {
    if (typeof uid !== "string" || !uid.trim()) return;
    const existing = recipients.get(uid) ?? new Set();
    existing.add(role);
    recipients.set(uid, existing);
  };

  const isOperationalEvent = [
    "intake_accepted", "intake_held", "intake_refused", "intake_resolution_recorded",
    "pudo_arrival_recorded", "custody_handover_recorded", "destination_inspection_recorded",
  ].includes(event.eventType);

  if (["shipment_submitted", "payment_verified_booking_confirmed"].includes(event.eventType) || isOperationalEvent) {
    const adminSnapshot = await runtime.db.collection("adminAccess").where("active", "==", true).get();
    const allowedEmails = new Set((process.env.ADMIN_EMAILS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
    const adminAuth = getAuth(runtime.app);
    await Promise.all(adminSnapshot.docs.map(async (document) => {
      try {
        const account = await adminAuth.getUser(document.id);
        if (account.emailVerified && account.email && account.customClaims?.admin === true &&
            allowedEmails.has(account.email.trim().toLowerCase())) add(document.id, "admin");
      } catch { /* Ignore stale Admin access records. */ }
    }));
  }

  if (event.eventType !== "shipment_submitted") {
    if (typeof shipment.customerId === "string") add(shipment.customerId, "customer");
    const adminAuth = getAuth(runtime.app);
    await Promise.all([shipment.sender?.email, shipment.recipient?.email].map(async (email) => {
      if (typeof email !== "string" || !email.trim()) return;
      try {
        const account = await adminAuth.getUserByEmail(email.trim().toLowerCase());
        if (account.emailVerified && account.email?.trim().toLowerCase() === email.trim().toLowerCase()) {
          add(account.uid, email.trim().toLowerCase() === String(shipment.sender?.email ?? "").trim().toLowerCase() ? "sender" : "recipient");
        }
      } catch { /* Unregistered or unverified party addresses do not receive in-app alerts. */ }
    }));
  }

  if (event.eventType === "payment_verified_booking_confirmed") {
    const endpointIds = [shipment.origin, shipment.destination].map((endpoint) => {
      if (!endpoint || typeof endpoint !== "object") return null;
      const id = endpoint.type === "pudo" ? endpoint.pudoLocationId : endpoint.operationalPudoLocationId;
      return typeof id === "string" ? id : null;
    }).filter(Boolean);
    const uniqueLocationIds = [...new Set(endpointIds)];
    const locations = await Promise.all(uniqueLocationIds.map((id) => runtime.db.collection("pudoLocations").doc(id).get()));
    await Promise.all(locations.map(async (location) => {
      const partnerUid = location.data()?.partnerUid;
      if (typeof partnerUid !== "string") return;
      const partner = await runtime.db.collection("pudoPartnerAccounts").doc(partnerUid).get();
      if (partner.exists && partner.data()?.accountStatus === "approved") add(partnerUid, "pudo");
    }));
  }

  const targetFor = (roles) => roles.has("admin")
    ? `/admin/shipments/${encodeURIComponent(shipmentId)}`
    : roles.has("pudo")
      ? "/pudo-partner/parcel-operations"
      : `/account/shipments/${encodeURIComponent(shipmentId)}/tracking`;

  let created = 0;
  const createdAt = new Date().toISOString();
  await Promise.all([...recipients.entries()].map(async ([uid, roles]) => {
    const notificationId = `shipment_${hash(`${eventId}:${uid}`).slice(0, 40)}`;
    const ref = runtime.db.collection("userNotifications").doc(uid).collection("items").doc(notificationId);
    try {
      await ref.create({
        notificationId,
        userId: uid,
        roles: [...roles],
        shipmentId,
        shipmentReference: reference,
        sourceEventId: eventId,
        eventType: event.eventType,
        title: roles.has("admin") && event.eventType === "shipment_submitted" ? "New shipment awaiting review" : title,
        body,
        targetPath: targetFor(roles),
        createdAt,
        readAt: null,
      });
      created += 1;
    } catch (error) {
      if (error?.code !== 6 && error?.code !== "already-exists") throw error;
    }
  }));
  return { created, recipients: recipients.size };
}
