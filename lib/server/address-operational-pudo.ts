import type { Firestore } from "firebase-admin/firestore";
import { createCommercialQuotationReadinessStore } from "./commercial-quotation-readiness-core";
import { rankPudosByRoundTripRoadDistance } from "./openrouteservice-address-routing.mjs";

type Row = Record<string, unknown>;
type Coordinates = { latitude: number; longitude: number };

function coordinates(value: unknown): Coordinates | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const geo = value as Row;
  if (typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
      geo.latitude < -90 || geo.latitude > 90 ||
      typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
      geo.longitude < -180 || geo.longitude > 180) return null;
  return { latitude: geo.latitude, longitude: geo.longitude };
}

export async function findNearestOperationalPudosForAddress({
  db,
  addressCoordinates,
  provider,
  requiredActions = ["parcel_handover", "custody_acceptance"],
  resultLimit = 10,
}: {
  db: Firestore;
  addressCoordinates: Coordinates;
  provider: "openrouteservice" | "google_maps";
  requiredActions?: string[];
  resultLimit?: number;
}) {
  if (!Array.isArray(requiredActions) || requiredActions.length === 0 ||
      requiredActions.some((action) => !["parcel_handover", "custody_acceptance", "walk_in_intake", "parcel_measurement"].includes(action))) {
    throw new TypeError("At least one supported PUDO operational action is required.");
  }
  if (!Number.isSafeInteger(resultLimit) || resultLimit < 1 || resultLimit > 20) {
    throw new TypeError("PUDO discovery result limit must be between 1 and 20.");
  }
  const candidatesSnapshot = await db.collection("pudoLocations")
    .where("lifecycle", "==", "active").limit(101).get();
  if (candidatesSnapshot.docs.length > 100) {
    throw new Error("More than 100 active PUDOs are registered. Address discovery needs a bounded geographic candidate query before route-matrix comparison.");
  }
  const readiness = createCommercialQuotationReadinessStore({ db });
  const candidates = await Promise.all(candidatesSnapshot.docs.map(async (document) => {
    const data = document.data();
    const geo = coordinates(data.geo);
    if (!geo) return null;
    const assessments = await Promise.all(requiredActions.map((action) =>
      readiness.evaluateEndpoint(document.id, action, "Collection")));
    if (assessments.some((assessment) => !assessment.eligible)) return null;
    return {
      locationId: document.id,
      name: typeof data.name === "string" ? data.name : "PUDO location",
      address: typeof data.address === "string" ? data.address : "",
      city: typeof data.city === "string" ? data.city : "",
      state: typeof data.state === "string" ? data.state : "",
      coordinates: geo,
      evidenceReferences: [...new Set(assessments.flatMap((assessment) => assessment.eligible ? assessment.evidenceReferences : []))],
      capacity: assessments.map((assessment) => assessment.eligible ? {
        action: assessment.requiredAction,
        configuredLimit: assessment.capacity,
      } : null),
    };
  }));
  const eligible = candidates.filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  if (eligible.length === 0) return [];
  const ranked = await rankPudosByRoundTripRoadDistance({
    addressCoordinates,
    pudos: eligible.map(({ locationId, name, coordinates }) => ({ locationId, name, coordinates })),
    provider,
  });
  const byId = new Map(eligible.map((candidate) => [candidate.locationId, candidate]));
  return ranked.flatMap((distance) => {
    if (distance.roundTripDistanceMeters === null || distance.outboundDistanceMeters === null || distance.returnDistanceMeters === null) return [];
    const candidate = byId.get(distance.locationId)!;
    return [{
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
    }];
  }).slice(0, resultLimit);
}
