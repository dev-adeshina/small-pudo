import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { computeGoogleRoadRoute } from "@/lib/server/google-maps-routes.mjs";
import { computeOpenRouteServiceRoadRoute } from "@/lib/server/openrouteservice-routes.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { calculateTransportCharge } from "@/lib/shipment/transport-pricing.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ shipmentId: string }> };
type Row = Record<string, unknown>;
type SupportedPackageType = "document" | "parcel" | "box" | "other";

function endpointPudoId(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const endpoint = value as Row;
  return endpoint.type === "pudo" && typeof endpoint.pudoLocationId === "string"
    ? endpoint.pudoLocationId
    : null;
}

function coordinate(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(label + " PUDO has no authoritative registered coordinates.");
  }
  const geo = value as Row;
  if (typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
      geo.latitude < -90 || geo.latitude > 90 ||
      typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
      geo.longitude < -180 || geo.longitude > 180) {
    throw new Error(label + " PUDO has invalid registered WGS84 coordinates.");
  }
  return { latitude: geo.latitude, longitude: geo.longitude };
}

function assertSameFirebaseProject(projectId: string) {
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}

export async function POST(request: Request, context: Context) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to calculate shipment transport charges.");
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    assertSameFirebaseProject(shipmentRuntime.config.projectId);
    const db = shipmentRuntime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const shipmentSnapshot = await shipmentRef.get();
    if (!shipmentSnapshot.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });

    const shipment = shipmentSnapshot.data() ?? {};
    const parcelSnapshot = await db.collection("verilyftShipmentData").doc("v1").collection("parcels").where("shipmentId", "==", shipmentId).get();
    if (shipment.serviceType !== "pudo_to_pudo") {
      return NextResponse.json({ error: "Road-distance pricing for staging currently requires a PUDO-to-PUDO shipment. Door endpoints remain blocked until authoritative address-to-operational-point mapping is implemented." }, { status: 409 });
    }
    const originId = endpointPudoId(shipment.origin);
    const destinationId = endpointPudoId(shipment.destination);
    if (!originId || !destinationId) {
      return NextResponse.json({
        error: "Road-distance pricing currently requires two PUDO endpoints. Address endpoints remain blocked until authoritative address-to-operational-point mapping is implemented.",
      }, { status: 409 });
    }
    if (originId === destinationId) {
      return NextResponse.json({ error: "Origin and destination must be different PUDO locations." }, { status: 409 });
    }

    const [originSnapshot, destinationSnapshot, originActivation, destinationActivation, originApproval, destinationApproval] = await Promise.all([
      db.collection("pudoLocations").doc(originId).get(),
      db.collection("pudoLocations").doc(destinationId).get(),
      db.collection("pudoLocationActivations").doc(originId).get(),
      db.collection("pudoLocationActivations").doc(destinationId).get(),
      db.collection("pudoLocationApprovals").doc(originId).get(),
      db.collection("pudoLocationApprovals").doc(destinationId).get(),
    ]);
    const originPartnerUid = originSnapshot.data()?.partnerUid;
    const destinationPartnerUid = destinationSnapshot.data()?.partnerUid;
    const [originPartner, destinationPartner] = await Promise.all([
      typeof originPartnerUid === "string" ? db.collection("pudoPartnerAccounts").doc(originPartnerUid).get() : Promise.resolve(null),
      typeof destinationPartnerUid === "string" ? db.collection("pudoPartnerAccounts").doc(destinationPartnerUid).get() : Promise.resolve(null),
    ]);
    if (!originSnapshot.exists || !destinationSnapshot.exists ||
        !originActivation.exists || !destinationActivation.exists ||
        !originApproval.exists || !destinationApproval.exists ||
        originSnapshot.data()?.lifecycle !== "active" ||
        destinationSnapshot.data()?.lifecycle !== "active" ||
        originActivation.data()?.status !== "active" ||
        destinationActivation.data()?.status !== "active" ||
        originApproval.data()?.status !== "approved" ||
        destinationApproval.data()?.status !== "approved" ||
        !originPartner?.exists || originPartner.data()?.accountStatus !== "approved" ||
        !destinationPartner?.exists || destinationPartner.data()?.accountStatus !== "approved") {
      return NextResponse.json({ error: "Both exact shipment PUDO endpoints must be Admin-approved, activated, and owned by approved PUDO partner accounts." }, { status: 409 });
    }

    const originCoordinates = coordinate(originSnapshot.data()?.geo, "Origin");
    const destinationCoordinates = coordinate(destinationSnapshot.data()?.geo, "Destination");
    const configuration = await createTransportPricingStore(db).getCurrent();
    if (!configuration) {
      return NextResponse.json({ error: "Admin must publish the base rate, package and weight rates, and both PUDO fees before calculating a transport charge." }, { status: 409 });
    }

    const routeInput = {
      originCoordinates, destinationCoordinates,
      originEndpointRef: "pudoLocations/" + originId,
      destinationEndpointRef: "pudoLocations/" + destinationId,
    };
    const routingProvider = configuration.routingProvider ?? "openrouteservice";
    const roadRoute = routingProvider === "google_maps"
      ? await computeGoogleRoadRoute(routeInput)
      : await computeOpenRouteServiceRoadRoute(routeInput);
    const packages = parcelSnapshot.docs.map((doc: { data(): Row }) => {
      const parcel = doc.data();
      const rawPackageType = parcel.packageType;
      if (rawPackageType !== "document" && rawPackageType !== "parcel" &&
          rawPackageType !== "box" && rawPackageType !== "other") {
        throw new TypeError("A shipment parcel is missing a supported package classification. Update its package type before calculating transport pricing.");
      }
      const packageType: SupportedPackageType = rawPackageType;
      const weight = Number(parcel.declaredWeight);
      const weightKg = parcel.weightUnit === "g" ? weight / 1000 : weight;
      return { packageType, weightKg, quantity: Number(parcel.quantity ?? 1) };
    });
    const charge = calculateTransportCharge({
      roadRoute,
      packages,
      configuration: {
        ratePerKm: configuration.ratePerKm,
        documentRatePerKm: configuration.documentRatePerKm,
        parcelRatePerKm: configuration.parcelRatePerKm,
        boxRatePerKm: configuration.boxRatePerKm,
        weightRatePerKgPerKm: configuration.weightRatePerKgPerKm,
        collectionPudoFee: configuration.collectionPudoFee,
        deliveryPudoFee: configuration.deliveryPudoFee,
      },
      originIsPudo: true,
      destinationIsPudo: true,
    });

    const snapshotRef = shipmentRef.collection("roadRouteSnapshots").doc();
    const recordedAt = new Date().toISOString();
    const record = {
      schemaVersion: 1,
      shipmentId,
      route: roadRoute,
      pricing: {
        pricingProfileId: configuration.profileId ?? "legacy-current",
        pricingProfileName: configuration.profileName ?? "Transport Pricing 1",
        configurationVersionId: configuration.versionId,
        configurationVersionNumber: configuration.versionNumber ?? null,
        ratePerKm: charge.ratePerKm,
        packageDistanceCharge: charge.packageDistanceCharge,
        totalWeightKg: charge.totalWeightKg,
        weightRatePerKgPerKm: charge.weightRatePerKgPerKm,
        weightCharge: charge.weightCharge,
        collectionPudoFee: charge.collectionPudoFee,
        deliveryPudoFee: charge.deliveryPudoFee,
        distanceCharge: charge.distanceCharge,
        subtotal: charge.subtotal,
        tenPercent: charge.tenPercent,
        total: charge.total,
      },
      recordedAt,
      recordedBy: authorization.uid,
      createdAt: FieldValue.serverTimestamp(),
    };
    await db.runTransaction(async (transaction) => {
      transaction.create(snapshotRef, record);
    });

    return NextResponse.json({
      success: true,
      snapshotId: snapshotRef.id,
      snapshot: { ...record, createdAt: recordedAt },
      charge,
      currency: null,
      quotationIssued: false,
      note: "This is an Admin calculation preview only. It does not issue a quotation, establish DEC-047 eligibility, or initialize payment.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    if (code === "OPENROUTESERVICE_NOT_CONFIGURED") {
      return NextResponse.json({ error: "OpenRouteService is selected but not configured. Set OPENROUTESERVICE_API_KEY on the staging server." }, { status: 503 });
    }
    if (code === "OPENROUTESERVICE_RATE_LIMITED") {
      return NextResponse.json({ error: "OpenRouteService request limit was reached. Try again later." }, { status: 503 });
    }
    if (code.startsWith("OPENROUTESERVICE_")) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "OpenRouteService route calculation failed." }, { status: 502 });
    }
    if (code === "GOOGLE_MAPS_NOT_CONFIGURED") {
      return NextResponse.json({ error: "Google Maps Routes API is not configured. Set GOOGLE_MAPS_ROUTES_API_KEY on the staging server." }, { status: 503 });
    }
    if (code === "GOOGLE_MAPS_RATE_LIMITED") {
      return NextResponse.json({ error: "Google Maps route quota was reached. Try again later." }, { status: 503 });
    }
    if (code.startsWith("GOOGLE_MAPS_")) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Google Maps route calculation failed." }, { status: 502 });
    }
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Shipment road-route calculation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to calculate this shipment's road distance." }, { status: 503 });
  }
}
