import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ shipmentId: string }> };

function assertMatchingFirebaseEnvironment(projectId: string) {
  const authProjectId = process.env.FIREBASE_PROJECT_ID;
  if (!authProjectId || authProjectId !== projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}

function asIso(value: unknown): string | null {
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

export async function GET(request: Request, context: RouteContext) {
  const authorization = await authorizeAdminRequest(
    request,
    "You are not authorized to review shipments."
  );
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(shipmentRuntime.config.projectId);
    const root = shipmentRuntime.db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const shipmentSnapshot = await shipmentRef.get();

    if (!shipmentSnapshot.exists) {
      return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    }

    const shipment = shipmentSnapshot.data() ?? {};
    const [parcelSnapshot, eventSnapshot, documentSnapshot, quoteLineageSnapshot, paymentSnapshot] = await Promise.all([
      root.collection("parcels").where("shipmentId", "==", shipmentId).get(),
      shipmentRef.collection("events").orderBy("occurredAt", "asc").get(),
      shipmentRef.collection("documents").orderBy("generatedAt", "asc").get(),
      typeof shipment.quoteId === "string" ? root.collection("quoteLineages").doc(shipment.quoteId).get() : Promise.resolve(null),
      typeof shipment.paymentId === "string" ? root.collection("payments").doc(shipment.paymentId).get() : Promise.resolve(null),
    ]);

    let quote: Record<string, unknown> | null = null;
    if (quoteLineageSnapshot?.exists) {
      const lineage = quoteLineageSnapshot.data() ?? {};
      if (lineage.status === "active" && typeof lineage.currentRevisionId === "string") {
        const revisionSnapshot = await quoteLineageSnapshot.ref
          .collection("revisions")
          .doc(lineage.currentRevisionId)
          .get();
        if (revisionSnapshot.exists) {
          quote = { ...revisionSnapshot.data(), revisionId: revisionSnapshot.id, quoteId: quoteLineageSnapshot.id };
        }
      }
    }

    const payment = paymentSnapshot?.exists
      ? { ...paymentSnapshot.data(), paymentId: paymentSnapshot.id }
      : null;

    return NextResponse.json({
      success: true,
      shipment: {
        ...shipment,
        shipmentId,
        submittedAt: asIso(shipment.submittedAt) ?? asIso(shipment.createdAt),
        updatedAt: asIso(shipment.updatedAt),
        quoteAcceptedAt: asIso(shipment.quoteAcceptedAt),
        bookingConfirmedAt: asIso(shipment.bookingConfirmedAt),
        parcels: parcelSnapshot.docs.map((document: { id: string; data(): Record<string, unknown> }) => ({
          ...document.data(),
          parcelId: document.id,
        })),
        events: eventSnapshot.docs.map((document: { id: string; data(): Record<string, unknown> }) => {
          const event = document.data();
          return {
            ...event,
            eventId: document.id,
            occurredAt: asIso(event.occurredAt),
          };
        }),
        documents: documentSnapshot.docs.map((document: { id: string; data(): Record<string, unknown> }) => {
          const record = document.data();
          return {
            ...record,
            documentId: document.id,
            generatedAt: asIso(record.generatedAt),
          };
        }),
        quote,
        payment,
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Admin shipment detail retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve this shipment." }, { status: 503 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const authorization = await authorizeAdminRequest(
    request,
    "You are not authorized to review shipments."
  );
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "A valid JSON request is required." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || (body as Record<string, unknown>).action !== "start_review") {
    return NextResponse.json({ error: "The only supported review action is start_review." }, { status: 400 });
  }

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(shipmentRuntime.config.projectId);
    const root = shipmentRuntime.db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const occurredAt = new Date().toISOString();
    const suppliedKey = request.headers.get("idempotency-key")?.trim();
    if (suppliedKey && (suppliedKey.length > 160 || /[\\r\\n]/.test(suppliedKey))) {
      return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });
    }
    const idempotencyKey = suppliedKey || randomUUID();
    const eventId = createHash("sha256")
      .update(`admin-review:${authorization.uid}:${shipmentId}:${idempotencyKey}`)
      .digest("hex");
    const eventRef = shipmentRef.collection("events").doc(eventId);

    const reviewResult = await shipmentRuntime.db.runTransaction(async (transaction) => {
      const [snapshot, existingEvent] = await Promise.all([
        transaction.get(shipmentRef),
        transaction.get(eventRef),
      ]);
      if (!snapshot.exists) throw new Error("SHIPMENT_NOT_FOUND");
      if (existingEvent.exists) {
        const existing = existingEvent.data() ?? {};
        return {
          alreadyApplied: true,
          reviewStartedAt: asIso(existing.occurredAt) ?? occurredAt,
        };
      }

      const shipment = snapshot.data() ?? {};
      if (shipment.status !== "Submitted") throw new Error("REVIEW_NOT_ALLOWED");

      transaction.update(shipmentRef, {
        status: "Under Review",
        reviewStartedAt: occurredAt,
        reviewStartedBy: { type: "admin", id: authorization.uid },
        updatedAt: occurredAt,
      });

      transaction.create(eventRef, {
        eventId,
        shipmentId,
        eventType: "shipment_review_started",
        actor: { type: "admin", id: authorization.uid },
        occurredAt,
        visibility: ["customer", "admin"],
        summary: "Shipment review has started.",
        evidenceRefs: [],
        idempotencyKey,
      });
      return { alreadyApplied: false, reviewStartedAt: occurredAt };
    });

    return NextResponse.json({
      success: true,
      shipmentId,
      status: "Under Review",
      ...reviewResult,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "SHIPMENT_NOT_FOUND") return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    if (code === "REVIEW_NOT_ALLOWED") return NextResponse.json({ error: "Only newly submitted shipments can be moved into review." }, { status: 409 });
    console.error("Admin shipment review transition failed:", error);
    return NextResponse.json({ error: "Unable to start shipment review." }, { status: 503 });
  }
}
