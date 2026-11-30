import { NextRequest } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { hasPudoBookingAuthority } from "@/lib/shipment/pudo-booking-authority.mjs";
import { normalizeNigerianState, normalizePudoCity } from "@/lib/geo/nigeria-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token) => adminAuth.verifyIdToken(token, true),
  );
  if (!customer.success) {
    return Response.json({ error: customer.error }, { status: customer.status });
  }

  try {
    // Shipment records and PUDO operational records must be read from the same
    // explicitly configured staging shipment project.
    const runtime = createShipmentFirestoreRuntime();
    const candidates = await runtime.db.collection("pudoLocations")
      .where("lifecycle", "==", "active")
      .limit(200)
      .get();

    const locations = await Promise.all(candidates.docs.map(async (document) => {
      const data = document.data();
      const partnerUid = typeof data.partnerUid === "string" ? data.partnerUid : "";
      if (!partnerUid) return null;

      const [activation, approval, capability, partner] = await Promise.all([
        runtime.db.collection("pudoLocationActivations").doc(document.id).get(),
        runtime.db.collection("pudoLocationApprovals").doc(document.id).get(),
        runtime.db.collection("pudoLocationCapabilities").doc(document.id).get(),
        runtime.db.collection("pudoPartnerAccounts").doc(partnerUid).get(),
      ]);
      const enabledCapabilities = capability.data()?.capabilities;
      if (!hasPudoBookingAuthority({
        lifecycle: data.lifecycle,
        activationStatus: activation.data()?.status,
        approvalStatus: approval.data()?.status,
        partnerAccountStatus: partner.data()?.accountStatus,
        capabilities: enabledCapabilities,
      })) {
        return null;
      }

      const state = normalizeNigerianState(data.state);
      const city = normalizePudoCity(data.city);
      // Older records without explicit, reviewed geography are intentionally
      // withheld rather than guessed from free-text addresses.
      if (!state || !city) return null;

      const geo = data.geo && typeof data.geo === "object"
        ? data.geo as Record<string, unknown>
        : {};
      return {
        locationId: document.id,
        name: typeof data.name === "string" ? data.name : "PUDO location",
        partnerBusinessName: typeof data.partnerBusinessName === "string"
          ? data.partnerBusinessName
          : typeof partner.data()?.businessName === "string" ? partner.data()!.businessName : "",
        address: typeof data.address === "string" ? data.address : "",
        state,
        city,
        // Display-only coordinates; eligibility and route pricing revalidate
        // the canonical location record server-side.
        latitude: typeof geo.latitude === "number" ? geo.latitude : null,
        longitude: typeof geo.longitude === "number" ? geo.longitude : null,
      };
    }));

    return Response.json({
      success: true,
      locations: locations.filter((location) => location !== null)
        .sort((left, right) => left.name.localeCompare(right.name)),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to retrieve operational PUDO locations for shipment draft:", error);
    return Response.json({ error: "Unable to retrieve PUDO locations right now." }, { status: 500 });
  }
}
