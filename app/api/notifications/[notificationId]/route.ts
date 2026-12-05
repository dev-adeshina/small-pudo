import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ notificationId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const match = request.headers.get("authorization")?.match(/^Bearer\\s+(.+)$/i);
  if (!match) return NextResponse.json({ error: "Sign-in is required." }, { status: 401 });
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(match[1], true);
    if (decoded.email_verified !== true) return NextResponse.json({ error: "Verify your email address first." }, { status: 403 });
  } catch {
    return NextResponse.json({ error: "Your session is invalid, expired, or revoked. Sign in again." }, { status: 401 });
  }

  const { notificationId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(notificationId)) {
    return NextResponse.json({ error: "A valid notification ID is required." }, { status: 400 });
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return NextResponse.json({ error: "Authentication and notification data must use the same Firebase project." }, { status: 503 });
    }
    const ref = runtime.db.collection("userNotifications").doc(decoded.uid).collection("items").doc(notificationId);
    const snapshot = await ref.get();
    if (!snapshot.exists) return NextResponse.json({ error: "Notification not found." }, { status: 404 });
    await ref.update({ readAt: snapshot.data()?.readAt ?? new Date().toISOString() });
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Notification read update failed:", error);
    return NextResponse.json({ error: "Unable to update this notification." }, { status: 503 });
  }
}
