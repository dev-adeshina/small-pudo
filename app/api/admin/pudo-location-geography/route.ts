import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { normalizeNigerianState, normalizePudoCity } from "@/lib/geo/nigeria-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;
  try {
    const { db } = createShipmentFirestoreRuntime();
    const snapshot = await db.collection("pudoLocations").limit(200).get();
    const locations = snapshot.docs.flatMap((doc) => {
      const data = doc.data();
      if (!["active", "submitted"].includes(String(data.lifecycle))) return [];
      if (normalizeNigerianState(data.state) && normalizePudoCity(data.city)) return [];
      return [{ locationId: doc.id, name: String(data.name ?? "PUDO location"), address: String(data.address ?? ""), state: normalizeNigerianState(data.state) ?? "", city: normalizePudoCity(data.city) ?? "" }];
    });
    return NextResponse.json({ locations }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Admin PUDO geography lookup failed:", error);
    return NextResponse.json({ error: "Unable to load active PUDO locations needing geography details." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => !["locationId", "state", "city"].includes(key))) {
      return NextResponse.json({ error: "A valid location, state and city are required." }, { status: 400 });
    }
    const locationId = typeof body.locationId === "string" ? body.locationId : "";
    const state = normalizeNigerianState(body.state);
    const city = normalizePudoCity(body.city);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(locationId) || !state || !city) {
      return NextResponse.json({ error: "Select a valid Nigerian state and enter a city or area." }, { status: 400 });
    }
    const { db } = createShipmentFirestoreRuntime();
    const locationRef = db.collection("pudoLocations").doc(locationId);
    const eventRef = locationRef.collection("auditEvents").doc();
    await db.runTransaction(async (transaction) => {
      const location = await transaction.get(locationRef);
      if (!location.exists || !["active", "submitted"].includes(String(location.data()?.lifecycle))) throw new Error("Submitted or active PUDO location not found.");
      transaction.update(locationRef, { state, city, geographyUpdatedAt: FieldValue.serverTimestamp(), geographyUpdatedBy: authorization.uid, updatedAt: FieldValue.serverTimestamp() });
      transaction.create(eventRef, { action: "pudo_location_geography_updated", actorType: "admin", actorUid: authorization.uid, locationId, state, city, timestamp: FieldValue.serverTimestamp() });
    });
    return NextResponse.json({ success: true, locationId, state, city }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update PUDO geography.";
    return NextResponse.json({ error: message }, { status: /not found/i.test(message) ? 404 : 400 });
  }
}
