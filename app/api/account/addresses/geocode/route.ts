import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { searchOpenRouteServiceAddressCandidates } from "@/lib/server/openrouteservice-address-routing.mjs";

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
  catch { return NextResponse.json({ error: "A complete address is required." }, { status: 400 }); }
  const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const parts = ["addressDescription", "city", "state"] as const;
  if (parts.some((field) => typeof input[field] !== "string" || !(input[field] as string).trim())) {
    return NextResponse.json({ error: "Street address, city and state are required to find the map location." }, { status: 400 });
  }
  const query = [input.addressDescription, input.city, input.state, "Nigeria"].join(", ");
  try {
    const candidates = await searchOpenRouteServiceAddressCandidates({ query });
    return NextResponse.json({ success: true, candidates }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    const status = code === "OPENROUTESERVICE_NOT_CONFIGURED" ? 503 :
      code === "OPENROUTESERVICE_RATE_LIMITED" ? 503 :
      error instanceof TypeError ? 400 : 502;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to locate this address." }, { status });
  }
}
