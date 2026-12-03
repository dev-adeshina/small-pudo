import { NextResponse } from "next/server";

import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { searchOpenRouteServiceAddressCandidates } from "@/lib/server/openrouteservice-address-routing.mjs";
import { computeGoogleRoadRoute } from "@/lib/server/google-maps-routes.mjs";
import { computeOpenRouteServiceRoadRoute } from "@/lib/server/openrouteservice-routes.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { calculateLandingRouteEstimate } from "@/lib/shipment/landing-route-estimate.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
type GeocodeCandidate = { label: string; locality?: string | null; region?: string | null; coordinates: { longitude: number; latitude: number } };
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
  return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
async function resolveCity(city: string, state: string) {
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
  if (!match) throw new TypeError("We could not confirm a road-map location for " + city + ", " + state + ". Please choose another nearby city or try again.");
  return match.coordinates;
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
    const originCity = clean(origin.city, "Origin city");
    const originState = clean(origin.state, "Origin state");
    const destinationCity = clean(destination.city, "Destination city");
    const destinationState = clean(destination.state, "Destination state");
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
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== shipmentRuntime.config.projectId) {
      return NextResponse.json({ error: "Route estimation is temporarily unavailable." }, { status: 503 });
    }
    const configuration = await createTransportPricingStore(shipmentRuntime.db).getCurrent();
    if (!configuration) {
      return NextResponse.json({ error: "A published Admin transport-pricing profile is not available yet. Please try again later." }, { status: 503 });
    }

    const [originCoordinates, destinationCoordinates] = await Promise.all([
      resolveCity(originCity, originState),
      resolveCity(destinationCity, destinationState),
    ]);
    const routeProvider = configuration.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
    const calculateRoute = routeProvider === "google_maps" ? computeGoogleRoadRoute : computeOpenRouteServiceRoadRoute;
    const roadRoute = await calculateRoute({
      originCoordinates,
      destinationCoordinates,
      originEndpointRef: "landing-estimate:origin:" + normalized(originCity) + ":" + normalized(originState),
      destinationEndpointRef: "landing-estimate:destination:" + normalized(destinationCity) + ":" + normalized(destinationState),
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
      origin: { city: originCity, state: originState },
      destination: { city: destinationCity, state: destinationState },
      ...estimate,
      note: "Indicative intercity transport component only. PUDO partner service fees, optional local collection or delivery services, and final operational route selections are not included. The confirmed quotation is calculated in your customer workspace.",
    }, { headers: { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code.endsWith("_RATE_LIMITED")) return NextResponse.json({ error: "The route service is busy. Please wait a moment and try again." }, { status: 503 });
    if (code.startsWith("OPENROUTESERVICE_") || code.startsWith("GOOGLE_MAPS_")) {
      return NextResponse.json({ error: "We could not calculate a road route for those cities right now. Please try again shortly." }, { status: 502 });
    }
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Landing route estimate failed:", error);
    return NextResponse.json({ error: "We could not calculate an estimate right now. Please try again shortly." }, { status: 503 });
  }
}
