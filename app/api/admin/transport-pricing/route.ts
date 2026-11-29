import { NextResponse } from "next/server";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorizedStore(request: Request) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to manage transport pricing.");
  if (!authorization.ok) return { authorization, store: null };
  const runtime = createShipmentFirestoreRuntime();
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
    return { authorization: { ok: false as const, response: NextResponse.json({ error: "Admin authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 }) }, store: null };
  }
  return { authorization, store: createTransportPricingStore(runtime.db) };
}

export async function GET(request: Request) {
  const access = await authorizedStore(request);
  if (!access.authorization.ok) return access.authorization.response;
  if (!access.store) return NextResponse.json({ error: "Transport pricing is unavailable." }, { status: 503 });
  try {
    const [configuration, profiles] = await Promise.all([access.store.getCurrent(), access.store.listProfiles()]);
    return NextResponse.json({ configuration, profiles }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Transport pricing retrieval failed:", error);
    return NextResponse.json({ error: "Transport pricing is temporarily unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const access = await authorizedStore(request);
  if (!access.authorization.ok) return access.authorization.response;
  if (!access.store) return NextResponse.json({ error: "Transport pricing is unavailable." }, { status: 503 });
  let parsed: unknown;
  try { parsed = await request.json(); } catch { return NextResponse.json({ error: "A valid profile request is required." }, { status: 400 }); }
  const body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  try {
    const result = await access.store.createProfile(access.authorization.uid, body?.name);
    return NextResponse.json({ success: true, ...result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Transport pricing profile creation failed:", error);
    return NextResponse.json({ error: "Pricing profile could not be created." }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const access = await authorizedStore(request);
  if (!access.authorization.ok) return access.authorization.response;
  if (!access.store) return NextResponse.json({ error: "Transport pricing is unavailable." }, { status: 503 });
  let parsed: unknown;
  try { parsed = await request.json(); } catch { return NextResponse.json({ error: "A valid profile action is required." }, { status: 400 }); }
  const body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  try {
    if (body?.action === "activate") {
      if (typeof body.profileId !== "string") return NextResponse.json({ error: "A pricing profile ID is required." }, { status: 400 });
      const result = await access.store.activate(access.authorization.uid, body.profileId);
      return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body?.action === "save_draft") {
      if (typeof body.profileId !== "string") return NextResponse.json({ error: "A pricing profile ID is required." }, { status: 400 });
      const result = await access.store.saveDraft(access.authorization.uid, body.profileId, body.configuration);
      return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "Unsupported pricing profile action." }, { status: 400 });
  } catch (error) {
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Transport pricing profile action failed:", error);
    return NextResponse.json({ error: "Pricing profile action could not be completed." }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const access = await authorizedStore(request);
  if (!access.authorization.ok) return access.authorization.response;
  if (!access.store) return NextResponse.json({ error: "Transport pricing is unavailable." }, { status: 503 });
  let parsed: unknown;
  try { parsed = await request.json(); } catch { return NextResponse.json({ error: "A valid pricing configuration is required." }, { status: 400 }); }
  const body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  try {
    const profileId = typeof body.profileId === "string" ? body.profileId : undefined;
    const result = await access.store.publish(access.authorization.uid, body.configuration ?? body, profileId);
    return NextResponse.json({ success: true, ...result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Transport pricing publication failed:", error);
    return NextResponse.json({ error: "Transport pricing could not be published." }, { status: 503 });
  }
}
