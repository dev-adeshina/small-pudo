import { NextResponse } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { findNearestOperationalPudosForAddress } from "@/lib/server/address-operational-pudo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;

function validCoordinates(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const geo = value as Row;
  if (typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
      geo.latitude < -90 || geo.latitude > 90 ||
      typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
      geo.longitude < -180 || geo.longitude > 180) return null;
  return { latitude: geo.latitude, longitude: geo.longitude };
}

export async function GET(request: Request, context: { params: Promise<{ addressId: string }> }) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  const { addressId } = await context.params;
  if (!addressId || !/^[A-Za-z0-9_-]{1,128}$/.test(addressId)) {
    return NextResponse.json({ error: "A valid saved address ID is required." }, { status: 400 });
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    const addressSnapshot = await runtime.db.collection("users").doc(customer.uid)
      .collection("shipmentAddressBook").doc(addressId).get();
    if (!addressSnapshot.exists) return NextResponse.json({ error: "Saved address not found." }, { status: 404 });
    const address = addressSnapshot.data() ?? {};
    const addressCoordinates = validCoordinates(address.geo);
    if (!addressCoordinates || !address.geo?.candidateId || !address.geo?.provider) {
      return NextResponse.json({ error: "Confirm the exact map location for this saved address before searching for nearby PUDOs." }, { status: 409 });
    }

    const pricingConfiguration = await createTransportPricingStore(runtime.db).getCurrent();
    const provider = pricingConfiguration?.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
    const locations = await findNearestOperationalPudosForAddress({
      db: runtime.db,
      addressCoordinates,
      provider,
      requiredActions: ["parcel_handover", "custody_acceptance"],
      resultLimit: 10,
    });
    return NextResponse.json({
      success: true,
      addressId,
      routingProvider: provider,
      locations,
      note: "Locations are ranked by provider-calculated driving distance from the address and back to the same PUDO. Straight-line distance is not used. This is a discovery result, not a capacity reservation or custody event.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    const status = code.endsWith("_NOT_CONFIGURED") || code.endsWith("_RATE_LIMITED") ? 503 :
      code.startsWith("OPENROUTESERVICE_") || code.startsWith("GOOGLE_MAPS_") ? 502 :
      error instanceof TypeError ? 400 : 503;
    console.error("Customer nearest-PUDO search failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to find nearby eligible PUDO locations." }, { status });
  }
}
