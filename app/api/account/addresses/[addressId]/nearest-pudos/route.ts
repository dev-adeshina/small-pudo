import { NextResponse } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { rankPudosByRoundTripRoadDistance } from "@/lib/server/openrouteservice-address-routing.mjs";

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

    const [pudoSnapshot, pricingConfiguration] = await Promise.all([
      runtime.db.collection("pudoLocations").where("lifecycle", "==", "active").limit(100).get(),
      createTransportPricingStore(runtime.db).getCurrent(),
    ]);
    const readiness = createCommercialQuotationReadinessStore({ db: runtime.db });
    const operationalCandidates = await Promise.all(pudoSnapshot.docs.map(async (document) => {
      const data = document.data();
      const coordinates = validCoordinates(data.geo);
      if (!coordinates) return null;
      const [handover, custody] = await Promise.all([
        readiness.evaluateEndpoint(document.id, "parcel_handover", "Collection"),
        readiness.evaluateEndpoint(document.id, "custody_acceptance", "Collection"),
      ]);
      if (!handover.eligible || !custody.eligible) return null;
      return {
        locationId: document.id,
        name: typeof data.name === "string" ? data.name : "PUDO location",
        address: typeof data.address === "string" ? data.address : "",
        city: typeof data.city === "string" ? data.city : "",
        state: typeof data.state === "string" ? data.state : "",
        coordinates,
        evidenceReferences: [...handover.evidenceReferences, ...custody.evidenceReferences],
        capacity: { handover: handover.capacity, custodyAcceptance: custody.capacity },
      };
    }));
    const eligible = operationalCandidates.filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
    if (eligible.length === 0) {
      return NextResponse.json({ success: true, addressId, locations: [], note: "No PUDO currently meets Admin approval, partner approval, opening-hours, capability and configured-capacity requirements for customer-address collection." }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const provider = pricingConfiguration?.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
    const ranked = await rankPudosByRoundTripRoadDistance({
      addressCoordinates,
      pudos: eligible.map(({ locationId, name, coordinates }) => ({ locationId, name, coordinates })),
      provider,
    });
    const byId = new Map(eligible.map((candidate) => [candidate.locationId, candidate]));
    const locations = ranked.slice(0, 10).map((distance) => {
      const candidate = byId.get(distance.locationId)!;
      return {
        locationId: candidate.locationId,
        name: candidate.name,
        address: candidate.address,
        city: candidate.city,
        state: candidate.state,
        outboundDistanceMeters: distance.outboundDistanceMeters,
        returnDistanceMeters: distance.returnDistanceMeters,
        roundTripDistanceMeters: distance.roundTripDistanceMeters,
        roundTripRoadDistanceKm: Number((distance.roundTripDistanceMeters / 1000).toFixed(3)),
        evidenceReferences: candidate.evidenceReferences,
        capacity: candidate.capacity,
      };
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
