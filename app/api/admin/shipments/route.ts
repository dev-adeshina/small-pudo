import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(
    request,
    "You are not authorized to review shipments."
  );
  if (!authorization.ok) return authorization.response;

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(shipmentRuntime.config.projectId);

    const url = new URL(request.url);
    const cursor = url.searchParams.get("cursor");
    if (cursor && !/^[A-Za-z0-9_-]{1,160}$/.test(cursor)) {
      return NextResponse.json({ error: "The shipment page cursor is invalid." }, { status: 400 });
    }
    const collection = shipmentRuntime.db.collection("verilyftShipmentData").doc("v1").collection("shipments");
    let query = collection.orderBy("submittedAt", "desc").limit(100);
    if (cursor) {
      const cursorSnapshot = await collection.doc(cursor).get();
      if (!cursorSnapshot.exists) return NextResponse.json({ error: "The shipment page cursor is no longer available. Refresh the register." }, { status: 409 });
      query = collection.orderBy("submittedAt", "desc").startAfter(cursorSnapshot).limit(100);
    }
    const snapshot = await query.get();

    const shipments = await Promise.all(snapshot.docs.map(async (document: { id: string; data(): Record<string, unknown> }) => {
      const data = document.data();
      const customerSnapshot = typeof data.customerId === "string" ? await shipmentRuntime.db.collection("users").doc(data.customerId).get() : null;
      const customerData = customerSnapshot?.exists ? customerSnapshot.data() ?? {} : {};
      return {
        shipmentId: document.id,
        shipmentReference: data.shipmentReference ?? document.id,
        customerId: data.customerId ?? null,
        customer: {
          displayName: typeof customerData.displayName === "string" ? customerData.displayName : "",
          email: typeof customerData.email === "string" ? customerData.email : "",
          phone: typeof customerData.phone === "string" ? customerData.phone : "",
        },
        createdBy: data.createdBy ?? null,
        createdVia: data.createdVia ?? null,
        serviceType: data.serviceType ?? "unknown",
        status: data.status ?? "unknown",
        submittedAt: asIso(data.submittedAt) ?? asIso(data.createdAt),
        updatedAt: asIso(data.updatedAt),
        paymentStatus: data.paymentStatus ?? "not_started",
        quoteId: data.quoteId ?? null,
        acceptedQuoteRevisionId: data.acceptedQuoteRevisionId ?? null,
        paymentId: data.paymentId ?? null,
        sender: data.sender ?? null,
        recipient: data.recipient ?? null,
        origin: data.origin ?? null,
        destination: data.destination ?? null,
      };
    }));

    return NextResponse.json(
      { success: true, shipments, limit: 100, nextCursor: snapshot.docs.length === 100 ? snapshot.docs[snapshot.docs.length - 1].id : null },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Admin shipment register retrieval failed:", error);
    return NextResponse.json(
      { error: "Unable to retrieve shipment records." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
