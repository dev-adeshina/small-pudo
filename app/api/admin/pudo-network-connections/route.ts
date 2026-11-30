import { NextResponse } from "next/server";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createStagingShipmentServices } from "@/lib/server/staging-shipment-services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "PUDO network request failed.";
  const status = error instanceof TypeError ? 400 :
    /not found/i.test(message) ? 404 :
    /already exists|must be|no longer|cannot receive|different PUDO/i.test(message) ? 409 : 500;
  return NextResponse.json(
    { error: status === 500 ? "PUDO network request failed." : message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if (!auth.ok) return auth.response;
  try {
    const { pudoNetworkConnectionStore } = createStagingShipmentServices();
    const [connections, locations, operationalConnections] = await Promise.all([
      pudoNetworkConnectionStore.list(auth.uid),
      pudoNetworkConnectionStore.listEligibleLocations(auth.uid),
      pudoNetworkConnectionStore.listOperationalConnections(auth.uid),
    ]);
    return NextResponse.json(
      { connections, locations, operationalConnections },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if (!auth.ok) return auth.response;
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "A valid JSON request body is required." }, { status: 400 }); }
  try {
    const { pudoNetworkConnectionStore } = createStagingShipmentServices();
    const result = await pudoNetworkConnectionStore.propose(
      auth.uid,
      body as Parameters<typeof pudoNetworkConnectionStore.propose>[1],
    );
    return NextResponse.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return failure(error); }
}
