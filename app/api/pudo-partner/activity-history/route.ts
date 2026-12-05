import { NextResponse } from "next/server";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const iso = (value: unknown): string | null => {
  if (typeof value === "string") { const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date.toISOString(); }
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = (value.toDate as () => Date)(); return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
};
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function endpointLocation(endpoint: unknown): string | null {
  const value = row(endpoint);
  const id = value.type === "pudo" ? value.pudoLocationId : value.operationalPudoLocationId;
  return typeof id === "string" ? id : null;
}

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return response({ error: "Partner authentication and shipment data must use the same configured Firebase project." }, 503);
    }
    const db = runtime.db;
    const locationsSnapshot = await db.collection("pudoLocations").where("partnerUid", "==", auth.uid).limit(100).get();
    const partnerSnapshot = await db.collection("pudoPartnerAccounts").doc(auth.uid).get();
    if (!partnerSnapshot.exists || !["approved", "pending"].includes(String(partnerSnapshot.data()?.accountStatus))) {
      return response({ error: "A valid PUDO partner account is required." }, 403);
    }
    const locations = new Map<string, string>();
    for (const document of locationsSnapshot.docs) {
      const [approval, activation] = await Promise.all([
        db.collection("pudoLocationApprovals").doc(document.id).get(),
        db.collection("pudoLocationActivations").doc(document.id).get(),
      ]);
      if (document.data().lifecycle === "active" && approval.data()?.status === "approved" && activation.data()?.status === "active") {
        locations.set(document.id, String(document.data().name ?? "PUDO location"));
      }
    }
    const requestedLocation = new URL(request.url).searchParams.get("locationId");
    if (requestedLocation && !locations.has(requestedLocation)) return response({ error: "This location is not an active location belonging to your partner account." }, 403);
    const selectedLocations = requestedLocation ? [requestedLocation] : [...locations.keys()];
    const shipmentsRef = db.collection("verilyftShipmentData").doc("v1").collection("shipments");
    const shipmentMap = new Map<string, { id: string; data: Row }>();
    for (const locationId of selectedLocations) {
      const queries = await Promise.all([
        shipmentsRef.where("origin.pudoLocationId", "==", locationId).limit(100).get(),
        shipmentsRef.where("origin.operationalPudoLocationId", "==", locationId).limit(100).get(),
        shipmentsRef.where("destination.pudoLocationId", "==", locationId).limit(100).get(),
        shipmentsRef.where("destination.operationalPudoLocationId", "==", locationId).limit(100).get(),
      ]);
      for (const query of queries) for (const doc of query.docs) shipmentMap.set(doc.id, { id: doc.id, data: row(doc.data()) });
    }
    const entries: Row[] = [];
    await Promise.all([...shipmentMap.values()].map(async shipment => {
      const [eventSnapshot, parcelSnapshot] = await Promise.all([
        shipmentsRef.doc(shipment.id).collection("events").get(),
        db.collection("verilyftShipmentData").doc("v1").collection("parcels").where("shipmentId", "==", shipment.id).get(),
      ]);
      const parcelRefs = new Map(parcelSnapshot.docs.map(doc => [doc.id, String(doc.data().parcelReference ?? doc.id)]));
      for (const eventDoc of eventSnapshot.docs) {
        const event = row(eventDoc.data());
        const locationId = typeof event.locationId === "string" ? event.locationId : "";
        if (!locations.has(locationId) || (requestedLocation && locationId !== requestedLocation)) continue;
        const occurredAt = iso(event.occurredAt);
        entries.push({
          eventId: eventDoc.id,
          shipmentId: shipment.id,
          shipmentReference: shipment.data.shipmentReference ?? shipment.id,
          parcelId: typeof event.parcelId === "string" ? event.parcelId : null,
          parcelReference: typeof event.parcelId === "string" ? parcelRefs.get(event.parcelId) ?? event.parcelId : null,
          locationId,
          locationName: locations.get(locationId),
          eventType: typeof event.eventType === "string" ? event.eventType : "parcel_activity",
          handoverType: typeof event.handoverType === "string" ? event.handoverType : null,
          occurredAt,
          summary: typeof event.summary === "string" ? event.summary : "Parcel activity recorded.",
          workerName: typeof event.performedByWorkerName === "string" ? event.performedByWorkerName : null,
          receiverName: typeof event.receivedByWorkerName === "string" ? event.receivedByWorkerName : null,
          providerName: typeof event.providerName === "string" ? event.providerName : null,
          providerRepresentativeName: typeof event.providerRepresentativeName === "string" ? event.providerRepresentativeName : null,
          fromCustody: typeof event.fromCustody === "string" ? event.fromCustody : null,
          toCustody: typeof event.toCustody === "string" ? event.toCustody : null,
          inspectionResult: typeof event.inspectionResult === "string" ? event.inspectionResult : null,
        });
      }
    }));
    entries.sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")));
    const url = new URL(request.url);
    const eventType = url.searchParams.get("eventType");
    const search = (url.searchParams.get("search") ?? "").trim().toLowerCase();
    const filtered = entries.filter(entry =>
      (!eventType || eventType === "all" || entry.eventType === eventType) &&
      (!search || [entry.shipmentReference, entry.parcelReference, entry.locationName, entry.summary, entry.workerName, entry.providerName]
        .some(value => String(value ?? "").toLowerCase().includes(search)))
    ).slice(0, 300);
    return response({ locations: selectedLocations.map(id => ({ locationId: id, locationName: locations.get(id) })), activities: filtered, limit: 300 });
  } catch (error) {
    console.error("PUDO partner activity history failed:", error);
    return response({ error: "Unable to load parcel activity history." }, 503);
  }
}
