import { NextResponse } from "next/server";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { pudoPersonnelStore } from "@/lib/server/pudo-personnel-store";
import type { PudoPersonnelRole } from "@/lib/server/pudo-personnel-store-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function locationIdFrom(request: Request) {
  return new URL(request.url).searchParams.get("locationId") ?? "";
}

function failure(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  if (message.includes("Admin-approved")) return response({ error: message }, 403);
  if (message.includes("activated")) return response({ error: message }, 409);
  if (message.includes("not available") || message.includes("not found")) return response({ error: message }, 404);
  if (error instanceof TypeError) return response({ error: message }, 400);
  console.error("PUDO personnel request failed:", error);
  return response({ error: fallback }, 500);
}

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  try {
    const personnel = await pudoPersonnelStore.list(auth.uid, locationIdFrom(request));
    return response({ personnel });
  } catch (error) {
    return failure(error, "Unable to load personnel.");
  }
}

export async function POST(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let body: unknown;
  try { body = await request.json(); } catch { return response({ error: "A valid JSON body is required." }, 400); }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
  try {
    const personnel = await pudoPersonnelStore.create(auth.uid, String(record.locationId ?? ""), {
      name: record.name as string,
      phone: record.phone as string,
      email: typeof record.email === "string" ? record.email : "",
      role: record.role as PudoPersonnelRole,
    });
    return response({ personnel }, 201);
  } catch (error) {
    return failure(error, "Unable to register personnel.");
  }
}

export async function PATCH(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let body: unknown;
  try { body = await request.json(); } catch { return response({ error: "A valid JSON body is required." }, 400); }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
  try {
    const locationId = String(record.locationId ?? "");
    const personnelId = String(record.personnelId ?? "");
    if (record.action === "deactivate" || record.action === "set_status") {
      const status = record.action === "deactivate" ? "inactive" : record.status;
      if (status !== "active" && status !== "inactive") {
        return response({ error: "Select a valid worker status." }, 400);
      }
      const personnel = await pudoPersonnelStore.setStatus(auth.uid, locationId, personnelId, status);
      return response({ personnel });
    }
    const personnel = await pudoPersonnelStore.update(auth.uid, locationId, personnelId, {
      name: record.name as string,
      phone: record.phone as string,
      email: typeof record.email === "string" ? record.email : "",
      role: record.role as PudoPersonnelRole,
    });
    return response({ personnel });
  } catch (error) {
    return failure(error, "Unable to update personnel.");
  }
}
