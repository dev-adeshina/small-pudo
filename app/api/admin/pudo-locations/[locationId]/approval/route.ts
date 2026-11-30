import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { adminPudoLocationApprovalStore } from "@/lib/server/admin-pudo-location-approval-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ locationId: string }> },
) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;

  const { locationId } = await context.params;
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "reason")) {
      return NextResponse.json({ error: "A valid approval reason is required." }, { status: 400 });
    }
    const result = await adminPudoLocationApprovalStore.approveLocation(
      authorization.uid,
      locationId,
      body.reason,
    );
    return NextResponse.json({ approval: result }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to approve this PUDO location.";
    const status = error instanceof TypeError ? 400 :
      /not found/i.test(message) ? 404 :
      /already|only submitted|matching|owner|partner account/i.test(message) ? 409 : 403;
    return NextResponse.json({ error: message }, { status });
  }
}
