import { NextResponse } from "next/server";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { pudoPartnerOperationsStore } from "@/lib/server/pudo-partner-operations-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ locationId: string }> };

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function failure(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  if (message.includes("Admin-approved") || message.includes("registered PUDO partner account")) return response({ error: message }, 403);
  if (message.includes("not available") || message.includes("not found")) {
    return response({ error: message }, 404);
  }
  if (message.includes("activated") || message.includes("approval is required") ||
      message.includes("At least one approved")) {
    return response({ error: message }, 409);
  }
  if (error instanceof TypeError) return response({ error: message }, 400);
  console.error("PUDO partner operations request failed:", error);
  return response({ error: fallback }, 500);
}

export async function GET(request: Request, context: RouteContext) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  try {
    const { locationId } = await context.params;
    return response(await pudoPartnerOperationsStore.getOperations(auth.uid, locationId));
  } catch (error) {
    return failure(error, "Unable to load PUDO availability and capacity.");
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let input: { availability?: unknown; capacity?: unknown; reason?: unknown };
  try {
    input = await request.json() as typeof input;
  } catch {
    return response({ error: "A valid JSON body is required." }, 400);
  }
  try {
    const { locationId } = await context.params;
    return response(await pudoPartnerOperationsStore.saveOperations(auth.uid, locationId, {
      availability: input.availability,
      capacity: input.capacity,
      reason: input.reason,
    }));
  } catch (error) {
    return failure(error, "Unable to save PUDO availability and capacity.");
  }
}


export async function PATCH(request: Request, context: RouteContext) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let input: { serviceFees?: unknown; reason?: unknown };
  try {
    input = await request.json() as typeof input;
  } catch {
    return response({ error: "A valid JSON body is required." }, 400);
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => key !== "serviceFees" && key !== "reason")) {
    return response({ error: "Only service fees and their reason may be updated here." }, 400);
  }
  try {
    const { locationId } = await context.params;
    return response(await pudoPartnerOperationsStore.saveServiceFees(auth.uid, locationId, {
      serviceFees: input.serviceFees,
      reason: input.reason,
    }));
  } catch (error) {
    return failure(error, "Unable to save PUDO service fees.");
  }
}
