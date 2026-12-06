import { NextResponse } from "next/server";

import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { searchOpenRouteServiceAddressCandidates } from "@/lib/server/openrouteservice-address-routing.mjs";
import { computeGoogleRoadRoute } from "@/lib/server/google-maps-routes.mjs";
import { computeOpenRouteServiceRoadRoute } from "@/lib/server/openrouteservice-routes.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { hasPudoBookingAuthority } from "@/lib/shipment/pudo-booking-authority.mjs";
import { selectNearestOperationalPudo } from "@/lib/shipment/landing-pudo-selection.mjs";
import { normalizeNigerianState, normalizePudoCity } from "@/lib/geo/nigeria-location";
import { calculateLandingRouteEstimate } from "@/lib/shipment/landing-route-estimate.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
type GeocodeCandidate = { label: string; locality?: string | null; region?: string | null; coordinates: { longitude: number; latitude: number } };
type Coordinates = { latitude: number; longitude: number };
const ALLOWED_ROOT = new Set(["origin", "destination", "parcel"]);
const ALLOWED_ENDPOINT = new Set(["city", "state"]);
const ALLOWED_PARCEL = new Set(["packageType", "weightKg", "lengthCm", "widthCm", "heightCm"]);

function row(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function clean(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > 100) {
    throw new TypeError(label + " must be selected from the Nigerian city list.");
  }
  return value.trim();
}
function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 100000) {
    throw new TypeError(label + " must be a positive number.");
  }
  return value;
}
function normalized(value: string) {
  return value.toLocaleLowerCase("en-NG").replace(/[^a-z0-9]+/g, " ").trim();
}
function normalizeLandingState(value: string) {
  const canonical = normalizeNigerianState(value);
  if (canonical) return canonical;
  const withoutSuffix = value.trim().replace(/\s+state$/i, "");
  return normalizeNigerianState(withoutSuffix) ??
    (["fct", "abuja", "federal capital territory"].includes(normalized(value))
      ? "Federal Capital Territory"
      : null);
}
async function resolveCity(city: string, state: string): Promise<Coordinates> {
  const candidates = await searchOpenRouteServiceAddressCandidates({
    query: city + ", " + state + ", Nigeria",
  });
  const cityKey = normalized(city);
  const stateKey = normalized(state);
  const match = candidates.find((candidate: GeocodeCandidate) => {
    const label = normalized(candidate.label);
    const locality = normalized(candidate.locality ?? "");
    const region = normalized(candidate.region ?? "");
    return (locality === cityKey || label.includes(cityKey)) &&
      (region.includes(stateKey) || label.includes(stateKey));
  });
  if (!match) throw new TypeError("We could not confirm a map location for " + city + ", " + state + ". Please choose another nearby city or try again.");
  return { latitude: match.coordinates.latitude, longitude: match.coordinates.longitude };
}

async function loadOperationalPudos(runtime: ReturnType<typeof createShipmentFirestoreRuntime>) {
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
    if (!hasPudoBookingAuthority({
      lifecycle: data.lifecycle,
      activationStatus: activation.data()?.status,
      approvalStatus: approval.data()?.status,
      partnerAccountStatus: partner.data()?.accountStatus,
      capabilities: capability.data()?.capabilities,
    })) return null;

    const state = normalizeNigerianState(data.state);
    const city = normalizePudoCity(data.city);
    const geo = row(data.geo);
    const latitude = geo.latitude;
    const longitude = geo.longitude;
    if (!state || !city || typeof latitude !== "number" || !Number.isFinite(latitude) ||
      latitude < -90 || latitude > 90 || typeof longitude !== "number" ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
    return {
      locationId: document.id,
      name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : "PUDO location",
      city,
      state,
      coordinates: { latitude, longitude },
    };
  }));
  return locations.filter((location): location is NonNullable<typeof location> => location !== null);
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 5000) return NextResponse.json({ error: "The estimate request is too large." }, { status: 413 });
    const body = row(raw ? JSON.parse(raw) : null);
    if (Object.keys(body).some((key) => !ALLOWED_ROOT.has(key))) {
      return NextResponse.json({ error: "The estimate request contains unsupported fields." }, { status: 400 });
    }
    const origin = row(body.origin);
    const destination = row(body.destination);
    const parcel = row(body.parcel);
    if (Object.keys(origin).some((key) => !ALLOWED_ENDPOINT.has(key)) ||
      Object.keys(destination).some((key) => !ALLOWED_ENDPOINT.has(key)) ||
      Object.keys(parcel).some((key) => !ALLOWED_PARCEL.has(key))) {
      return NextResponse.json({ error: "The estimate request contains unsupported fields." }, { status: 400 });
    }
    const originCity = normalizePudoCity(clean(origin.city, "Origin city"));
    const originState = normalizeLandingState(clean(origin.state, "Origin state"));
    const destinationCity = normalizePudoCity(clean(destination.city, "Destination city"));
    const destinationState = normalizeLandingState(clean(destination.state, "Destination state"));
    if (!originCity || !originState || !destinationCity || !destinationState) {
      throw new TypeError("Choose valid Nigerian cities and states.");
    }
    if (normalized(originCity) === normalized(destinationCity) && normalized(originState) === normalized(destinationState)) {
      return NextResponse.json({ error: "Choose different origin and destination cities to calculate a road distance." }, { status: 400 });
    }
    const packageType = parcel.packageType;
    if (!["document", "parcel", "box", "other"].includes(String(packageType))) {
      return NextResponse.json({ error: "Choose a supported item type." }, { status: 400 });
    }
    const selectedParcel: Row = { packageType };
    if (packageType !== "document") {
      selectedParcel.declaredWeight = number(parcel.weightKg, "Approximate weight");
      selectedParcel.weightUnit = "kg";
      selectedParcel.dimensions = {
        length: number(parcel.lengthCm, "Length"),
        width: number(parcel.widthCm, "Width"),
        height: number(parcel.heightCm, "Height"),
        unit: "cm",
      };
    }



    const shipmentRuntime = createShipmentFirestoreRuntime();

    console.error("Landing route estimate Firebase diagnostic", {
      vercelEnvironment: process.env.VERCEL_ENV ?? null,
      firebaseProjectId: process.env.FIREBASE_PROJECT_ID ?? null,
      shipmentEnvironment: shipmentRuntime.config.environment,
      shipmentProjectId: shipmentRuntime.config.projectId,
      projectIdsMatch:
        process.env.FIREBASE_PROJECT_ID === shipmentRuntime.config.projectId,
    });


    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== shipmentRuntime.config.projectId) {
      return NextResponse.json({ error: "Route estimation is temporarily unavailable." }, { status: 503 });
    }
    const configuration = await createTransportPricingStore(shipmentRuntime.db).getCurrent();
    if (!configuration) {
      return NextResponse.json({ error: "A published Admin transport-pricing profile is not available yet. Please try again later." }, { status: 503 });
    }

    const [originCityCoordinates, destinationCityCoordinates, operationalPudos] = await Promise.all([
      resolveCity(originCity, originState),
      resolveCity(destinationCity, destinationState),
      loadOperationalPudos(shipmentRuntime),
    ]);
    const originPudo = selectNearestOperationalPudo({
      locations: operationalPudos,
      city: originCity,
      state: originState,
      cityCoordinates: originCityCoordinates,
    });
    const destinationPudo = selectNearestOperationalPudo({
      locations: operationalPudos,
      city: destinationCity,
      state: destinationState,
      cityCoordinates: destinationCityCoordinates,
    });
    if (!originPudo || !destinationPudo) {
      const missing = [
        !originPudo ? "origin" : "",
        !destinationPudo ? "destination" : "",
      ].filter(Boolean).join(" and ");
      return NextResponse.json({
        error: "We could not find an approved, operational PUDO with route coordinates in the selected " +
          missing + " state. Please choose another city or try again later.",
      }, { status: 422 });
    }

    const routeProvider = configuration.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
    const calculateRoute = routeProvider === "google_maps" ? computeGoogleRoadRoute : computeOpenRouteServiceRoadRoute;
    const roadRoute = await calculateRoute({
      originCoordinates: originPudo.coordinates,
      destinationCoordinates: destinationPudo.coordinates,
      originEndpointRef: "landing-estimate:pudo:" + originPudo.locationId,
      destinationEndpointRef: "landing-estimate:pudo:" + destinationPudo.locationId,
    });
    const estimate = calculateLandingRouteEstimate({
      roadRoute,
      configuration: {
        routingProvider: configuration.routingProvider,
        baseRatePerKm: configuration.baseRatePerKm,
        packageRatesPerKgPerKm: configuration.packageRatesPerKgPerKm,
        volumetricDivisorCm3PerKg: configuration.volumetricDivisorCm3PerKg,
      },
      parcel: selectedParcel,
    });
    return NextResponse.json({
      success: true,
      origin: {
        city: originCity, state: originState,
        pudo: { name: originPudo.name, city: originPudo.city, state: originPudo.state },
      },
      destination: {
        city: destinationCity, state: destinationState,
        pudo: { name: destinationPudo.name, city: destinationPudo.city, state: destinationPudo.state },
      },
      ...estimate,
      note: "Indicative intercity transport component only, calculated between the selected nearby operational PUDO locations. PUDO partner service fees, optional local collection or delivery services, and final operational route selections are not included. The confirmed quotation is calculated in your customer workspace.",
    }, { headers: { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    console.error("Landing route estimate provider diagnostic", {
      code,
      message: error instanceof Error ? error.message : String(error),
    });
    if (code.endsWith("_RATE_LIMITED")) return NextResponse.json({ error: "The route service is busy. Please wait a moment and try again." }, { status: 503 });
    if (code.startsWith("OPENROUTESERVICE_") || code.startsWith("GOOGLE_MAPS_")) {
      return NextResponse.json({ error: "We could not calculate a road route for those PUDO locations right now. Please try again shortly." }, { status: 502 });
    }
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Landing route estimate failed:", error);
    return NextResponse.json({ error: "We could not calculate an estimate right now. Please try again shortly." }, { status: 503 });
  }
}
