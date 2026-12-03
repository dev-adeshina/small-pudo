import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { resolveShipmentTrackingAccess } from "@/lib/shipment/customer-tracking.mjs";
import { createPrivateShipmentDocumentUrl } from "@/lib/shipment/phase7-delivery.mjs";

export const runtime = "nodejs";

type Context = { params: Promise<{ shipmentId: string; documentId: string }> };

export async function GET(request: Request, context: Context) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  const { shipmentId, documentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId) || !/^doc_[a-f0-9]{40}$/.test(documentId)) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return NextResponse.json({ error: "Customer identity and shipment documents must use the same configured Firebase project." }, { status: 503 });
    }
    const shipmentRef = runtime.db.collection("verilyLyftShipmentData").doc("v1")
      .collection("shipments").doc(shipmentId);
    const [shipmentSnapshot, documentSnapshot, user] = await Promise.all([
      shipmentRef.get(),
      shipmentRef.collection("documents").doc(documentId).get(),
      adminAuth.getUser(customer.uid),
    ]);
    if (!shipmentSnapshot.exists || !documentSnapshot.exists) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    const shipment = shipmentSnapshot.data()!;
    const document = documentSnapshot.data()!;
    const roles = resolveShipmentTrackingAccess({
      shipment,
      userId: customer.uid,
      verifiedEmail: user.emailVerified ? user.email : null,
    });
    const access = Array.isArray(document.access) ? document.access : [];
    const bookingCustomerAccess = roles.includes("booking_customer") && access.includes("customer");
    const partyAccess = roles.some(role => access.includes(role));
    const payerReceiptAccess = document.documentType === "payment_receipt" &&
      access.includes("payer") && document.payerUid === customer.uid;
    if (!bookingCustomerAccess && !partyAccess && !payerReceiptAccess) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    if (document.assetProvider !== "cloudinary" || document.resourceType !== "raw" ||
        document.contentType !== "application/pdf" || typeof document.cloudinaryPublicId !== "string") {
      return NextResponse.json({ error: "This document is not available for download." }, { status: 409 });
    }
    const url = createPrivateShipmentDocumentUrl(document.cloudinaryPublicId, 300);
    return NextResponse.json({ success: true, url, expiresInSeconds: 300 }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("Shipment document authorization/download failed:", error);
    return NextResponse.json({ error: "Unable to prepare this document for download." }, { status: 503 });
  }
}
