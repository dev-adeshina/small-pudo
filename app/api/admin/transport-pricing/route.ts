import { NextResponse } from "next/server";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to manage transport pricing.");
  if (!authorization.ok) return authorization.response;
  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    }
    const configuration = await createTransportPricingStore(runtime.db).getCurrent();
    return NextResponse.json({ configuration }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Transport pricing retrieval failed:", error);
    return NextResponse.json({ error: "Transport pricing is temporarily unavailable." }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to manage transport pricing.");
  if (!authorization.ok) return authorization.response;
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "A valid pricing configuration is required." }, { status: 400 }); }
  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    }
    const result = await createTransportPricingStore(runtime.db).publish(authorization.uid, body);
    return NextResponse.json({ success: true, ...result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Transport pricing publication failed:", error);
    return NextResponse.json({ error: "Transport pricing could not be published." }, { status: 503 });
  }
}
