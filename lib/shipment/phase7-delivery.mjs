import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { getAuth } from "firebase-admin/auth";
import { publishShipmentInAppNotifications } from "./in-app-notifications.mjs";
import { Resend } from "resend";
import { v2 as cloudinary } from "cloudinary";

const ROOT = "verilyftShipmentData";
const VERSION = "v1";
const PARTY_ROLES = ["sender", "recipient"];
const NOTIFIABLE_EVENTS = new Set([
  "payment_verified_booking_confirmed",
  "intake_accepted",
  "intake_held",
  "intake_refused",
  "intake_resolution_recorded",
  "pudo_arrival_recorded",
  "custody_handover_recorded",
  "destination_inspection_recorded",
]);
const MAX_EMAIL_ATTEMPTS = 3;

const text = (value, fallback = "—") =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const dateText = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? text(value)
    : date.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });
};
const moneyText = (minor, currency = "NGN") =>
  `${currency} ${(Number(minor || 0) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function ascii(value) {
  return String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
}
function pdfEscape(value) {
  return ascii(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Small dependency-free PDF writer for the text-based operational documents. */
export function createShipmentPdf(lines) {
  const normalized = lines.flatMap((line) => {
    const value = ascii(line);
    if (!value) return [];
    const words = value.split(/\s+/);
    const wrapped = [];
    let current = "";
    for (const word of words) {
      if (current && current.length + word.length + 1 > 92) {
        wrapped.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) wrapped.push(current);
    return wrapped;
  });
  const pageLines = [];
  for (let index = 0; index < normalized.length; index += 48) pageLines.push(normalized.slice(index, index + 48));
  if (!pageLines.length) pageLines.push(["VERILYFT - BEYOND BORDERS"]);
  const objects = [];
  const pageObjectIds = pageLines.map((_, index) => 4 + index * 2);
  const contentObjectIds = pageLines.map((_, index) => 5 + index * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(" ")}] /Count ${pageLines.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pageLines.forEach((page, index) => {
    const pageId = pageObjectIds[index];
    const contentId = contentObjectIds[index];
    const commands = [
      "BT",
      "/F1 10 Tf",
      "48 790 Td",
      "14 TL",
      ...page.map((line, lineIndex) => `${lineIndex ? "T* " : ""}(${pdfEscape(line)}) Tj`),
      "ET",
    ].join("\n");
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(commands, "ascii")} >>\nstream\n${commands}\nendstream`;
  });
  let output = "%PDF-1.4\n%VERILYFT\n";
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(output, "ascii");
    output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(output, "ascii");
  output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    output += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, "ascii");
}

function endpointLines(label, endpoint) {
  if (!endpoint || typeof endpoint !== "object") return [`${label}: Not recorded`];
  if (endpoint.type === "pudo") {
    return [
      `${label}: PUDO location`,
      `PUDO location: ${text(endpoint.locationName, text(endpoint.pudoLocationId))}`,
      `Address: ${text(endpoint.address)}`,
      `City / State: ${[endpoint.city, endpoint.state].filter(Boolean).join(", ") || "Not recorded"}`,
    ];
  }
  return [
    `${label}: Address service`,
    `Address: ${text(endpoint.addressDescription)}`,
    `City / State / Country: ${[endpoint.city, endpoint.state, endpoint.country].filter(Boolean).join(", ") || "Not recorded"}`,
  ];
}

function documentLines({ documentType, shipment, event, parcel, payment, audienceRole, location }) {
  const reference = text(shipment.shipmentReference, shipment.shipmentId);
  const generatedAt = dateText(event.occurredAt);
  const common = [
    "VERILYFT - BEYOND BORDERS",
    documentType.replace(/_/g, " ").toUpperCase(),
    " ",
    `Shipment reference: ${reference}`,
    `Document issued: ${generatedAt} (Lagos time)`,
  ];
  if (documentType === "payment_receipt") {
    return [
      ...common,
      " ",
      "PAYMENT CONFIRMATION",
      `Amount received: ${moneyText(payment.amountMinor, payment.currency)}`,
      `Payment provider: ${text(payment.provider, "Paystack")}`,
      `Payment reference: ${text(payment.providerReference)}`,
      `Provider transaction: ${text(payment.providerTransactionId ? String(payment.providerTransactionId) : null)}`,
      `Verified at: ${dateText(payment.verifiedAt || event.occurredAt)}`,
      " ",
      "This receipt confirms the payment provider's verified payment outcome.",
      "It does not by itself confirm physical parcel intake or delivery.",
    ];
  }
  if (documentType === "pudo_intake_receipt") {
    return [
      ...common,
      " ",
      "PHYSICAL INTAKE ACCEPTANCE",
      `Parcel reference: ${text(parcel?.parcelReference, text(parcel?.parcelId))}`,
      `Parcel description: ${text(parcel?.description)}`,
      `Quantity: ${text(String(parcel?.quantity ?? 1))}`,
      `Accepted at: ${text(location?.name, "Origin PUDO")}`,
      `Location address: ${text(location?.address)}`,
      `Accepted time: ${generatedAt}`,
      " ",
      "This receipt records the parcel's physical acceptance into origin PUDO custody.",
    ];
  }
  if (documentType === "delivery_confirmation") {
    return [
      ...common,
      " ",
      "DELIVERY / COLLECTION CONFIRMATION",
      `Parcel reference: ${text(parcel?.parcelReference, text(parcel?.parcelId))}`,
      `Parcel description: ${text(parcel?.description)}`,
      `Outcome: ${event.handoverType === "recipient_collection" ? "Collected by recipient" : "Delivered to recipient"}`,
      `Recipient: ${text(event.recipientName, text(shipment.recipient?.fullName))}`,
      `Completed at: ${generatedAt}`,
      " ",
      "This document records the acknowledged final physical handover to the recipient.",
    ];
  }
  if (documentType === "waybill") {
    const party = audienceRole === "sender" ? shipment.sender : shipment.recipient;
    const roleLabel = audienceRole === "sender" ? "SENDER COPY" : "RECIPIENT COPY";
    return [
      ...common,
      ` `,
      `WAYBILL - ${roleLabel}`,
      `Service: ${text(shipment.serviceType).replace(/_/g, " ")}`,
      `Service level: ${text(shipment.serviceCode)}`,
      `Party: ${text(party?.fullName)}`,
      `Party phone: ${text(party?.phone)}`,
      `Party email: ${text(party?.email)}`,
      " ",
      ...endpointLines("Origin", shipment.origin),
      " ",
      ...endpointLines("Destination", shipment.destination),
      " ",
      `Parcel: ${text(parcel?.parcelReference, text(parcel?.description))}`,
      `Description: ${text(parcel?.description)}`,
      `Quantity: ${text(String(parcel?.quantity ?? 1))}`,
      " ",
      "This waybill identifies the shipment and its declared route. It is not proof of custody or delivery.",
    ];
  }
  return [
    ...common,
    " ",
    "SHIPMENT BOOKING CONFIRMATION",
    `Service: ${text(shipment.serviceType).replace(/_/g, " ")}`,
    `Service level: ${text(shipment.serviceCode)}`,
    `Booking confirmed at: ${dateText(shipment.bookingConfirmedAt || event.occurredAt)}`,
    " ",
    ...endpointLines("Origin", shipment.origin),
    " ",
    ...endpointLines("Destination", shipment.destination),
    " ",
    "The shipment booking was confirmed after successful payment verification.",
  ];
}

function uploadAuthenticatedPdf(buffer, shipmentId, documentId) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) throw new Error("Cloudinary document storage is not configured.");
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      folder: "verilyft/shipment-documents",
      public_id: `${shipmentId}_${documentId}`,
      resource_type: "raw",
      type: "authenticated",
      access_mode: "authenticated",
      format: "pdf",
      overwrite: true,
    }, (error, result) => {
      if (error || !result?.public_id) {
        reject(new Error("Cloudinary could not store the private shipment PDF."));
        return;
      }
      resolve({ publicId: result.public_id, version: result.version ?? null, bytes: result.bytes ?? buffer.length });
    });
    Readable.from([buffer]).pipe(stream);
  });
}

export function createPrivateShipmentDocumentUrl(publicId, expiresInSeconds = 300) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) throw new Error("Cloudinary document storage is not configured.");
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
  return cloudinary.utils.private_download_url(publicId, "pdf", {
    resource_type: "raw",
    type: "authenticated",
    expires_at: Math.floor(Date.now() / 1000) + Math.max(60, Math.min(600, expiresInSeconds)),
  });
}

async function saveDocument(runtime, shipmentId, shipment, event, details) {
  const { documentType, parcel, payment, audienceRole, access, payerUid, location } = details;
  const suffix = [documentType, audienceRole || "shared", parcel?.parcelId || "shipment"].join(":");
  const documentId = `doc_${hash(`${event.eventId}:${suffix}`).slice(0, 40)}`;
  const shipmentRef = runtime.db.collection(ROOT).doc(VERSION).collection("shipments").doc(shipmentId);
  const existing = await shipmentRef.collection("documents").doc(documentId).get();
  const pdf = createShipmentPdf(documentLines({ documentType, shipment, event, parcel, payment, audienceRole, location }));
  if (existing.exists) return { documentId, documentType, buffer: pdf, ...(existing.data() || {}) };

  const checksum = hash(pdf);
  const asset = await uploadAuthenticatedPdf(pdf, shipmentId, documentId);
  const record = {
    documentId,
    documentType,
    version: 1,
    generatedAt: new Date().toISOString(),
    sourceEventId: event.eventId,
    sourceEventType: event.eventType,
    assetProvider: "cloudinary",
    cloudinaryPublicId: asset.publicId,
    cloudinaryVersion: asset.version,
    resourceType: "raw",
    contentType: "application/pdf",
    sizeBytes: asset.bytes,
    checksum,
    access,
    ...(audienceRole ? { audienceRole } : {}),
    ...(payerUid ? { payerUid } : {}),
  };
  try {
    await runtime.ports.transaction.run((tx) => runtime.ports.documents.create(tx, shipmentId, record));
  } catch (error) {
    const latest = await shipmentRef.collection("documents").doc(documentId).get();
    if (!latest.exists) throw error;
  }
  return { ...record, buffer: pdf };
}

async function createNotification(runtime, notification) {
  const deduplicationKey = `${notification.eventId}:${notification.recipientEmail.toLowerCase()}:email`;
  const notificationId = `notice_${hash(deduplicationKey).slice(0, 40)}`;
  return runtime.ports.transaction.run(async (tx) => {
    const existing = await runtime.ports.notifications.findByDeduplicationKey(tx, deduplicationKey);
    if (existing) return existing;
    await runtime.ports.notifications.create(tx, {
      notificationId,
      deduplicationKey,
      shipmentId: notification.shipmentId,
      eventId: notification.eventId,
      eventType: notification.eventType,
      channel: "email",
      recipientEmail: notification.recipientEmail.toLowerCase(),
      recipientRoles: notification.recipientRoles,
      documentIds: notification.documents.map((item) => item.documentId),
      subject: notification.subject,
      summary: notification.summary,
      status: "pending",
      attemptLimit: MAX_EMAIL_ATTEMPTS,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nextAttemptAt: new Date().toISOString(),
    });
    return { notificationId, status: "pending" };
  });
}

async function sendNotification(runtime, notification, resend, appUrl) {
  const notificationId = notification.notificationId;
  const notificationRef = runtime.db.collection(ROOT).doc(VERSION).collection("notifications").doc(notificationId);
  const existing = await notificationRef.get();
  if (!existing.exists || existing.data()?.status === "accepted" || existing.data()?.status === "failed") return;
  const attemptsSnapshot = await notificationRef.collection("attempts").get();
  if (attemptsSnapshot.size >= MAX_EMAIL_ATTEMPTS) {
    await runtime.ports.transaction.run((tx) => runtime.ports.notifications.updateStatus(tx, notificationId, {
      status: "failed", updatedAt: new Date().toISOString(),
    }));
    return;
  }

  const claimed = await runtime.ports.transaction.run(async (tx) => {
    const current = await runtime.ports.notifications.getById(tx, notificationId);
    if (!current || ["accepted", "failed", "processing"].includes(current.status)) return false;
    await runtime.ports.notifications.updateStatus(tx, notificationId, {
      status: "processing", updatedAt: new Date().toISOString(), lastAttemptAt: new Date().toISOString(),
    });
    return true;
  });
  if (!claimed) return;

  const attachments = notification.documents.map((document) => ({
    filename: `${document.documentType.replace(/_/g, "-")}-${notification.shipmentReference}.pdf`,
    content: document.buffer.toString("base64"),
    contentType: "application/pdf",
  }));
  const payerOnly = Array.isArray(notification.recipientRoles) &&
    notification.recipientRoles.length > 0 && notification.recipientRoles.every((role) => role === "payer");
  let trackingUrl = null;
  if (appUrl && !payerOnly) {
    try { trackingUrl = new URL(`/account/shipments/${encodeURIComponent(notification.shipmentId)}`, appUrl).toString(); }
    catch { trackingUrl = null; }
  }
  let failure = null;
  let providerMessageId = null;
  for (let attemptNumber = 1; attemptNumber <= MAX_EMAIL_ATTEMPTS - attemptsSnapshot.size; attemptNumber += 1) {
    const attemptedAt = new Date().toISOString();
    try {
      if (!resend) throw new Error("Resend email delivery is not configured.");
      const response = await resend.emails.send({
        from: process.env.EMAIL_FROM,
        to: notification.recipientEmail,
        subject: notification.subject,
        html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#222"><p>${escapeHtml(notification.summary)}</p><p>Shipment reference: <strong>${escapeHtml(notification.shipmentReference)}</strong></p>${trackingUrl ? `<p><a href="${escapeHtml(trackingUrl)}">View shipment tracking</a></p>` : ""}<p>VeriLyft - Beyond Borders</p></div>`,
        text: [notification.summary, `Shipment reference: ${notification.shipmentReference}`, ...(trackingUrl ? [`Track shipment: ${trackingUrl}`] : [])].join("\n\n"),
        ...(attachments.length ? { attachments } : {}),
      });
      if (response.error || !response.data?.id) throw new Error(response.error?.message || "Resend did not confirm the email request.");
      providerMessageId = response.data.id;
      await runtime.ports.transaction.run(async (tx) => {
        await runtime.ports.notifications.appendAttempt(tx, notificationId, {
          attemptId: randomUUID(), attemptedAt, provider: "resend", status: "accepted", providerMessageId,
        });
        await runtime.ports.notifications.updateStatus(tx, notificationId, {
          status: "accepted", updatedAt: new Date().toISOString(), lastAttemptAt: attemptedAt,
        });
      });
      return;
    } catch (error) {
      failure = error instanceof Error ? error.message : "Email delivery failed.";
      await runtime.ports.transaction.run(async (tx) => {
        await runtime.ports.notifications.appendAttempt(tx, notificationId, {
          attemptId: randomUUID(), attemptedAt, provider: "resend", status: "failed",
          errorMessage: failure.slice(0, 500),
        });
        const attemptsNow = attemptsSnapshot.size + attemptNumber;
        await runtime.ports.notifications.updateStatus(tx, notificationId, {
          status: attemptsNow >= MAX_EMAIL_ATTEMPTS ? "failed" : "pending",
          updatedAt: new Date().toISOString(),
          lastAttemptAt: attemptedAt,
          ...(attemptsNow < MAX_EMAIL_ATTEMPTS ? { nextAttemptAt: new Date(Date.now() + attemptNumber * 1000).toISOString() } : {}),
        });
      });
      if (attemptNumber < MAX_EMAIL_ATTEMPTS - attemptsSnapshot.size) {
        await new Promise((resolve) => setTimeout(resolve, attemptNumber * 500));
      }
    }
  }
  if (failure) console.error("Shipment milestone email delivery failed after bounded retries:", notificationId, failure);
}

function notificationRecipients(shipment, event, documents, bookingCustomer, payer) {
  const groups = new Map();
  const add = (email, role, attached = []) => {
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return;
    const normalized = email.trim().toLowerCase();
    const current = groups.get(normalized) || { recipientEmail: normalized, recipientRoles: [], documents: [] };
    if (!current.recipientRoles.includes(role)) current.recipientRoles.push(role);
    for (const document of attached) if (!current.documents.some((item) => item.documentId === document.documentId)) current.documents.push(document);
    groups.set(normalized, current);
  };
  if (event.eventType === "payment_verified_booking_confirmed") {
    const confirmation = documents.filter((item) => item.documentType === "shipment_confirmation");
    const allWaybills = documents.filter((item) => item.documentType === "waybill");
    add(bookingCustomer?.email, "customer", [...confirmation, ...allWaybills]);
    for (const role of PARTY_ROLES) {
      const waybill = documents.filter((item) => item.documentType === "waybill" && item.audienceRole === role);
      add(shipment[role]?.email, role, [...confirmation, ...waybill]);
    }
    const receipt = documents.filter((item) => item.documentType === "payment_receipt");
    add(payer?.email, "payer", receipt);
  } else {
    for (const role of PARTY_ROLES) add(shipment[role]?.email, role, documents);
    add(bookingCustomer?.email, "customer", documents);
  }
  return [...groups.values()];
}

export async function processShipmentMilestone({ runtime, shipmentId, eventId }) {
  const shipmentRef = runtime.db.collection(ROOT).doc(VERSION).collection("shipments").doc(shipmentId);
  const shipmentSnapshot = await shipmentRef.get();
  if (!shipmentSnapshot.exists) return { processed: false, reason: "shipment_not_found" };
  const shipment = { ...shipmentSnapshot.data(), shipmentId };
  let eventSnapshot = eventId ? await shipmentRef.collection("events").doc(eventId).get() : null;
  if (!eventSnapshot?.exists && shipment.paymentId) {
    const candidates = await shipmentRef.collection("events")
      .where("eventType", "==", "payment_verified_booking_confirmed").get();
    const match = candidates.docs.find((candidate) =>
      Array.isArray(candidate.data().evidenceRefs) && candidate.data().evidenceRefs.includes(shipment.paymentId)
    );
    eventSnapshot = match ?? null;
    eventId = match?.id;
  }
  if (!eventSnapshot?.exists || !eventId) return { processed: false, reason: "event_not_found" };
  const hydrateEndpoint = async (endpoint) => {
    if (!endpoint || typeof endpoint !== "object") return endpoint;
    const locationId = endpoint.type === "pudo" ? endpoint.pudoLocationId : endpoint.operationalPudoLocationId;
    if (typeof locationId !== "string" || !locationId) return endpoint;
    const locationSnapshot = await runtime.db.collection("pudoLocations").doc(locationId).get();
    if (!locationSnapshot.exists) return endpoint;
    const location = locationSnapshot.data() || {};
    return {
      ...endpoint,
      locationName: text(location.name, "PUDO location"),
      address: text(location.address, ""),
      city: text(location.city, ""),
      state: text(location.state, ""),
    };
  };
  [shipment.origin, shipment.destination] = await Promise.all([
    hydrateEndpoint(shipment.origin), hydrateEndpoint(shipment.destination),
  ]);
  const event = { ...eventSnapshot.data(), eventId };
  try {
    await publishShipmentInAppNotifications({ runtime, shipmentId, eventId });
  } catch (notificationError) {
    console.error("Shipment in-app notification publishing failed:", notificationError);
  }
  if (!NOTIFIABLE_EVENTS.has(event.eventType)) return { processed: false, reason: "event_not_notifiable" };

  const root = runtime.db.collection(ROOT).doc(VERSION);
  const documents = [];
  let parcel = null;
  let location = null;
  if (event.parcelId) {
    const parcelSnapshot = await root.collection("parcels").doc(event.parcelId).get();
    parcel = parcelSnapshot.exists ? { ...parcelSnapshot.data(), parcelId: parcelSnapshot.id } : null;
  }
  if (event.locationId) {
    const locationSnapshot = await runtime.db.collection("pudoLocations").doc(event.locationId).get();
    location = locationSnapshot.exists ? locationSnapshot.data() : null;
  }

  const expectsDocuments = event.eventType === "payment_verified_booking_confirmed" ||
    event.eventType === "intake_accepted" ||
    (event.eventType === "custody_handover_recorded" &&
      ["recipient_delivery", "recipient_collection"].includes(String(event.handoverType)));

  let documentGenerationFailure = null;
  try {
    if (event.eventType === "payment_verified_booking_confirmed") {
      const paymentSnapshot = shipment.paymentId ? await root.collection("payments").doc(shipment.paymentId).get() : null;
      const payment = paymentSnapshot?.exists ? paymentSnapshot.data() : null;
      if (!payment || payment.status !== "successful") throw new Error("A verified shipment payment is required before issuing booking documents.");
      documents.push(await saveDocument(runtime, shipmentId, shipment, event, {
        documentType: "shipment_confirmation", access: ["customer", "sender", "recipient"],
      }));
      for (const role of PARTY_ROLES) {
        documents.push(await saveDocument(runtime, shipmentId, shipment, event, {
          documentType: "waybill", audienceRole: role, access: ["customer", role],
        }));
      }
      documents.push(await saveDocument(runtime, shipmentId, shipment, event, {
        documentType: "payment_receipt", payment, access: ["payer"], payerUid: shipment.customerId,
      }));
    } else if (event.eventType === "intake_accepted" && parcel) {
      documents.push(await saveDocument(runtime, shipmentId, shipment, event, {
        documentType: "pudo_intake_receipt", parcel, location,
        access: ["customer", "sender", "recipient"],
      }));
    } else if (event.eventType === "custody_handover_recorded" &&
        ["recipient_delivery", "recipient_collection"].includes(String(event.handoverType)) && parcel) {
      documents.push(await saveDocument(runtime, shipmentId, shipment, event, {
        documentType: "delivery_confirmation", parcel,
        access: ["customer", "sender", "recipient"],
      }));
    }
  } catch (error) {
    documentGenerationFailure = error instanceof Error ? error.message : "Document generation failed.";
    try {
      await shipmentRef.collection("documentGenerationFailures").doc(`failure_${hash(event.eventId).slice(0, 40)}`).set({
        eventId: event.eventId,
        eventType: event.eventType,
        status: "failed",
        lastError: documentGenerationFailure.slice(0, 500),
        lastAttemptAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }, { merge: true });
    } catch (recordError) {
      console.error("Shipment document generation failure could not be persisted:", recordError);
    }
  }

  const auth = getAuth(runtime.app);
  if (expectsDocuments && documentGenerationFailure) {
    return { processed: true, documentsCreated: documents.length, notificationsQueued: 0, documentGenerationFailure };
  }

  let bookingCustomer = null;
  if (shipment.customerId) {
    try {
      const account = await auth.getUser(shipment.customerId);
      if (account.emailVerified && account.email) bookingCustomer = account;
    } catch { bookingCustomer = null; }
  }
  const verifiedEmail = async (email) => {
    if (typeof email !== "string" || !email.trim()) return null;
    try {
      const account = await auth.getUserByEmail(email.trim().toLowerCase());
      return account.emailVerified && account.email?.trim().toLowerCase() === email.trim().toLowerCase()
        ? account.email
        : null;
    } catch { return null; }
  };
  const [verifiedSenderEmail, verifiedRecipientEmail] = await Promise.all([
    verifiedEmail(shipment.sender?.email),
    verifiedEmail(shipment.recipient?.email),
  ]);
  const notificationShipment = {
    ...shipment,
    sender: { ...shipment.sender, email: verifiedSenderEmail },
    recipient: { ...shipment.recipient, email: verifiedRecipientEmail },
  };
  const payer = event.eventType === "payment_verified_booking_confirmed" ? bookingCustomer : null;
  const recipients = notificationRecipients(notificationShipment, event, documents, bookingCustomer, payer);
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  const appUrl = process.env.APP_URL;
  const resend = apiKey && from ? new Resend(apiKey) : null;
  const notificationSummary = event.eventType === "payment_verified_booking_confirmed"
    ? "Your VeriLyft shipment booking is confirmed and payment has been verified."
    : text(event.summary, "Your shipment has a new verified progress update.");
  for (const recipient of recipients) {
    const isPayerOnly = recipient.recipientRoles.length === 1 && recipient.recipientRoles[0] === "payer";
    const subject = isPayerOnly
      ? "Your VeriLyft payment receipt"
      : `VeriLyft shipment update - ${text(shipment.shipmentReference, shipmentId)}`;
    const record = await createNotification(runtime, {
      eventId, shipmentId, eventType: event.eventType,
      recipientEmail: recipient.recipientEmail,
      recipientRoles: recipient.recipientRoles,
      documents: recipient.documents,
      subject,
      summary: isPayerOnly
        ? (recipient.documents.some((item) => item.documentType === "payment_receipt")
          ? "Your payment was verified successfully. Your payment receipt is attached."
          : "Your payment was verified successfully. Your receipt is being prepared.")
        : notificationSummary,
    });
    const notification = {
      ...record,
      shipmentId,
      shipmentReference: text(shipment.shipmentReference, shipmentId),
      recipientEmail: recipient.recipientEmail,
      documents: recipient.documents,
      subject,
      summary: isPayerOnly
        ? (recipient.documents.some((item) => item.documentType === "payment_receipt")
          ? "Your payment was verified successfully. Your payment receipt is attached."
          : "Your payment was verified successfully. Your receipt is being prepared.")
        : notificationSummary,
    };
    await sendNotification(runtime, notification, resend, appUrl);
  }
  if (expectsDocuments && !documentGenerationFailure) {
    try {
      await shipmentRef.collection("documentGenerationFailures").doc(`failure_${hash(event.eventId).slice(0, 40)}`).set({
        eventId: event.eventId, status: "resolved", resolvedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }, { merge: true });
    } catch (recordError) {
      console.error("Shipment document generation recovery could not be recorded:", recordError);
    }
  }
  return { processed: true, documentsCreated: documents.length, notificationsQueued: recipients.length, documentGenerationFailure };
}
