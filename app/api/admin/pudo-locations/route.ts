import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { adminPudoLocationApprovalStore } from "@/lib/server/admin-pudo-location-approval-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function timestamp(value: unknown): string | null {
  if (value && typeof value === "object" && "toDate" in value &&
      typeof value.toDate === "function") {
    const date = (value.toDate as () => Date)();
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return null;
}

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;

  try {
    const locations = await adminPudoLocationApprovalStore.listPendingLocations(100);
    return NextResponse.json({
      locations: locations.map((location) => ({
        ...location,
        submittedAt: timestamp(location.submittedAt),
      })),
      limit: 100,
    }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
  } catch (error) {
    console.error("Admin PUDO location queue retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve PUDO locations awaiting approval." }, { status: 503 });
  }
}
