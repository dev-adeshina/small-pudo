import { NextResponse } from "next/server";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { isValidPublicShipmentReference, projectPublicShipmentPreview, projectPublicShipmentJourney } from "@/lib/shipment/public-tracking.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: unknown, status = 200) => NextResponse.json(body, {
  status,
  headers: { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow" },
});

export async function GET(request: Request) {
  const reference = new URL(request.url).searchParams.get("reference")?.trim().toUpperCase() ?? "";
  if (!isValidPublicShipmentReference(reference)) {
    return response({ error: "Enter a valid VeriLyft shipment reference." }, 400);
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    const shipments = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments");
    const snapshot = await shipments.where("shipmentReference", "==", reference).limit(1).get();
    if (snapshot.empty) return response({ error: "We couldn't find a shipment with that reference. Check it and try again." }, 404);

    const shipmentDoc = snapshot.docs[0];
    const shipment = shipmentDoc.data();
    const eventSnapshot = await shipments.doc(shipmentDoc.id).collection("events")
      .orderBy("occurredAt", "desc").limit(40).get();
    const events = eventSnapshot.docs.map(doc => ({ ...doc.data(), eventId: doc.id }));
    const preview = projectPublicShipmentPreview({ shipment, events });
    const journey = projectPublicShipmentJourney({ shipment, events });
    if (!preview || !journey) return response({ error: "We couldn't find a shipment with that reference. Check it and try again." }, 404);

    return response({ success: true, preview, journey });
  } catch (error) {
    console.error("Public landing-page shipment preview failed:", error);
    return response({ error: "Tracking is temporarily unavailable. Please try again shortly." }, 503);
  }
}
