import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { resolveShipmentTrackingAccess } from "@/lib/shipment/customer-tracking.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Enter a valid shipment tracking reference." }, { status: 400 }); }

  const reference = body && typeof body === "object" && !Array.isArray(body) &&
    typeof (body as Record<string, unknown>).reference === "string"
    ? ((body as Record<string, unknown>).reference as string).trim().toUpperCase()
    : "";
  if (!/^VLY-\d{8}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/.test(reference)) {
    return NextResponse.json({ error: "Enter a valid VeriLyft shipment reference." }, { status: 400 });
  }

  try {
    const authenticatedUser = await adminAuth.getUser(customer.uid);
    if (!authenticatedUser.emailVerified || !authenticatedUser.email) {
      return NextResponse.json({ error: "Verify your account email before tracking a shipment." }, { status: 403 });
    }
    const runtime = createShipmentFirestoreRuntime();
    const shipments = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments");
    const snapshot = await shipments.where("shipmentReference", "==", reference).limit(1).get();
    if (snapshot.empty) return NextResponse.json({ error: "Shipment not found for this account. Check the reference and recipient email." }, { status: 404 });

    const document = snapshot.docs[0];
    const accessRoles = resolveShipmentTrackingAccess({
      shipment: document.data(),
      userId: customer.uid,
      verifiedEmail: authenticatedUser.email,
    });
    if (!accessRoles.includes("recipient")) {
      return NextResponse.json({ error: "Shipment not found for this account. Check the reference and recipient email." }, { status: 404 });
    }

    return NextResponse.json({ success: true, shipmentId: document.id }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("Recipient shipment reference lookup failed:", error);
    return NextResponse.json({ error: "Unable to look up this shipment right now. Please try again." }, { status: 500 });
  }
}
