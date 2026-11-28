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

    const snapshot = await shipmentRuntime.db
      .collection("verilyftShipmentData")
      .doc("v1")
      .collection("shipments")
      .orderBy("submittedAt", "desc")
      .limit(100)
      .get();

    const shipments = snapshot.docs.map((document: { id: string; data(): Record<string, unknown> }) => {
      const data = document.data();
      return {
        shipmentId: document.id,
        shipmentReference: data.shipmentReference ?? document.id,
        customerId: data.customerId ?? null,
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
    });

    return NextResponse.json(
      { success: true, shipments, limit: 100 },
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
