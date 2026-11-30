import { NextRequest } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";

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
    const runtime = createShipmentFirestoreRuntime();
    const candidates = await runtime.db.collection("pudoLocations")
      .where("lifecycle", "==", "active")
      .limit(200)
      .get();

    const locations = await Promise.all(candidates.docs.map(async (document) => {
      const [activation, verification, capability] = await Promise.all([
        runtime.db.collection("pudoLocationActivations").doc(document.id).get(),
        runtime.db.collection("pudoLocationVerifications").doc(document.id).get(),
        runtime.db.collection("pudoLocationCapabilities").doc(document.id).get(),
      ]);
      const enabledCapabilities = capability.data()?.capabilities;
      if (!activation.exists || activation.data()?.status !== "active" ||
          verification.data()?.status !== "approved_to_activate" ||
          !Array.isArray(enabledCapabilities) || enabledCapabilities.length === 0) {
        return null;
      }

      const data = document.data();
      return {
        locationId: document.id,
        name: typeof data.name === "string" ? data.name : "PUDO location",
        partnerBusinessName: typeof data.partnerBusinessName === "string" ? data.partnerBusinessName : "",
        address: typeof data.address === "string" ? data.address : "",
      };
    }));

    return Response.json({
      success: true,
      locations: locations.filter((location) => location !== null)
        .sort((left, right) => left.name.localeCompare(right.name)),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to retrieve operational PUDO locations for shipment draft:", error);
    return Response.json({ error: "Unable to retrieve operational PUDO locations right now." }, { status: 500 });
  }
}
