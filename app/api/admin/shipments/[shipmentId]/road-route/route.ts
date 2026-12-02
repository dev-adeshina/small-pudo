import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { computeGoogleRoadRoute } from "@/lib/server/google-maps-routes.mjs";
import { computeOpenRouteServiceRoadRoute } from "@/lib/server/openrouteservice-routes.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";

import { calculateAddressTransportCharge } from "@/lib/shipment/address-transport-pricing.mjs";
import { resolveSelectedPudoServiceFees } from "@/lib/shipment/selected-pudo-service-fees.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ shipmentId: string }> };
type Row = Record<string, unknown>;
type PricingBasis = "estimate" | "final";

function id(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

function coordinate(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(label + " has no confirmed geographic coordinates.");
  }
  const geo = value as Row;
  if (typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
      geo.latitude < -90 || geo.latitude > 90 ||
      typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
      geo.longitude < -180 || geo.longitude > 180) {
    throw new Error(label + " has invalid registered WGS84 coordinates.");
  }
  return { latitude: geo.latitude, longitude: geo.longitude };
}

function assertSameFirebaseProject(projectId: string) {
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}

function routeProvider(configuration: Row) {
  return configuration.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
}

async function loadPudoServiceFees(db: Firestore, locationId: string, feeType: "collection" | "receiving") {
  const [snapshot, locationSnapshot] = await Promise.all([
    db.collection("pudoLocationOperations").doc(locationId).get(),
    db.collection("pudoLocations").doc(locationId).get(),
  ]);
  const fees = snapshot.data()?.serviceFees as Row | undefined;
  const ownerUid = locationSnapshot.data()?.partnerUid;
  const field = feeType === "collection" ? "collectionFeeNgn" : "receivingFeeNgn";
  const amount = fees?.[field];
  const version = fees?.version;
  if (!snapshot.exists || !locationSnapshot.exists || !fees || fees.currency !== "NGN" ||
      fees.configuredByType !== "pudo_partner" || fees.configuredBy !== ownerUid ||
      !Number.isSafeInteger(version) || Number(version) < 1 ||
      typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new TypeError("PUDO " + locationId + " must configure and save its " + feeType + " service fee before transport pricing can be calculated.");
  }
  const optionalFee = (field: string) => {
    const value = fees[field] ?? 0;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new TypeError("PUDO " + locationId + " has an invalid optional service fee: " + field + ".");
    return value;
  };
  return {
    locationId, feeType, amountNgn: amount, version: Number(version), currency: "NGN",
    configuredBy: fees.configuredBy, configuredByType: fees.configuredByType,
    originAddressCollectionFeeNgn: optionalFee("originAddressCollectionFeeNgn"),
    originDispatchFeeNgn: optionalFee("originDispatchFeeNgn"),
    destinationProviderCollectionFeeNgn: optionalFee("destinationProviderCollectionFeeNgn"),
    destinationAddressDeliveryFeeNgn: optionalFee("destinationAddressDeliveryFeeNgn"),
  };
}

async function loadApprovedPudoForRoute(db: Firestore, locationId: string, requiredActions: string[]) {
  const [location, activation, approval, capability] = await Promise.all([
    db.collection("pudoLocations").doc(locationId).get(),
    db.collection("pudoLocationActivations").doc(locationId).get(),
    db.collection("pudoLocationApprovals").doc(locationId).get(),
    db.collection("pudoLocationCapabilities").doc(locationId).get(),
  ]);
  const data = location.data() ?? {};
  const partnerUid = typeof data.partnerUid === "string" ? data.partnerUid : "";
  const partner = partnerUid ? await db.collection("pudoPartnerAccounts").doc(partnerUid).get() : null;
  const enabled = Array.isArray(capability.data()?.capabilities) ? capability.data()?.capabilities as string[] : [];
  if (!location.exists || data.lifecycle !== "active" ||
      !activation.exists || activation.data()?.status !== "active" ||
      !approval.exists || approval.data()?.status !== "approved" ||
      !partner?.exists || partner.data()?.accountStatus !== "approved") {
    throw new TypeError("Every route PUDO must be Admin-approved, activated and linked to an approved partner account.");
  }
  if (!requiredActions.every((action) => enabled.includes(action))) {
    throw new TypeError("A route PUDO is missing one or more required parcel-handling capabilities.");
  }
  return coordinate(data.geo, "PUDO " + locationId);
}

export async function POST(request: Request, context: Context) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to calculate shipment transport charges.");
  if (!authorization.ok) return authorization.response;

  const { shipmentId } = await context.params;
  if (!shipmentId || !/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) {
    return NextResponse.json({ error: "A valid shipment ID is required." }, { status: 400 });
  }

  let pricingBasis: PricingBasis = "estimate";
  try {
    const rawBody = await request.text();
    if (rawBody.trim()) {
      const body = JSON.parse(rawBody) as Row;
      if (Object.keys(body).some((key) => key !== "pricingBasis") ||
          (body.pricingBasis !== "estimate" && body.pricingBasis !== "final")) {
        return NextResponse.json({ error: "Choose estimate or final pricing basis." }, { status: 400 });
      }
      pricingBasis = body.pricingBasis;
    }
  } catch {
    return NextResponse.json({ error: "The route calculation request is invalid." }, { status: 400 });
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
    const parcelSnapshot = await root.collection("parcels").where("shipmentId", "==", shipmentId).get();
    const destination = shipment.destination as Row | undefined;
    const origin = shipment.origin as Row | undefined;
    const addressOrigin = origin?.type === "address";
    const addressDestination = destination?.type === "address";
    const destinationId = addressDestination
      ? id(destination?.operationalPudoLocationId)
      : destination?.type === "pudo" ? id(destination.pudoLocationId) : null;
    const collectionPudoId = addressOrigin
      ? id(origin?.operationalPudoLocationId)
      : origin?.type === "pudo" ? id(origin.pudoLocationId) : null;
    if (!collectionPudoId || !destinationId || collectionPudoId === destinationId) {
      return NextResponse.json({ error: "The shipment must have distinct, confirmed operational collection and destination PUDO locations." }, { status: 409 });
    }

    const configuration = await createTransportPricingStore(db).getCurrent();
    if (!configuration) {
      return NextResponse.json({ error: "Admin must create, publish and activate a new parcel-based pricing profile before calculating transport charges. Legacy additive pricing profiles are not reused." }, { status: 409 });
    }
    const provider = routeProvider(configuration);
    for (const [endpoint, locationId, label] of [[origin, collectionPudoId, "origin"], [destination, destinationId, "destination"]] as const) {
      if (endpoint?.type === "address") {
        const selection = endpoint.operationalPudoSelection as Row | undefined;
        if (!selection || selection.locationId !== locationId || selection.provider !== provider) {
          return NextResponse.json({ error: "The selected " + label + " PUDO was ranked using a different or missing routing-provider snapshot. Reconfirm the operational PUDO for that address before calculating this route." }, { status: 409 });
        }
      }
    }
    const requiredPudoActions = ["parcel_handover", "custody_acceptance"];
    const [collectionPudoCoordinates, destinationPudoCoordinates, originServiceFee, destinationServiceFee] = await Promise.all([
      loadApprovedPudoForRoute(db, collectionPudoId, requiredPudoActions),
      loadApprovedPudoForRoute(db, destinationId, requiredPudoActions),
      loadPudoServiceFees(db, collectionPudoId, "collection"),
      loadPudoServiceFees(db, destinationId, "receiving"),
    ]);

    const calculateRoute = provider === "google_maps" ? computeGoogleRoadRoute : computeOpenRouteServiceRoadRoute;
    const legs: Row[] = [];
    const addLeg = async (from: { coordinates: { latitude: number; longitude: number }; ref: string }, to: { coordinates: { latitude: number; longitude: number }; ref: string }) => {
      const result = await calculateRoute({
        originCoordinates: from.coordinates,
        destinationCoordinates: to.coordinates,
        originEndpointRef: from.ref,
        destinationEndpointRef: to.ref,
      });
      legs.push(result as unknown as Row);
    };

    const customerId = id(shipment.customerId);
    const collectionRef = "pudoLocations/" + collectionPudoId;
    const destinationRef = "pudoLocations/" + destinationId;
    let originAddressCoordinates: { latitude: number; longitude: number } | null = null;
    let destinationAddressCoordinates: { latitude: number; longitude: number } | null = null;
    let originAddressRef = "";
    let destinationAddressRef = "";
    if (addressOrigin) {
      const geo = origin?.geo as Row | undefined;
      originAddressCoordinates = coordinate(geo, "Customer collection address");
      const addressId = id(origin?.addressId);
      if (!addressId || !customerId || geo?.provider !== "openrouteservice_geocoder") {
        return NextResponse.json({ error: "The sender collection address must retain its confirmed address-book geocode reference." }, { status: 409 });
      }
      originAddressRef = "users/" + customerId + "/shipmentAddressBook/" + addressId;
      await addLeg({ coordinates: collectionPudoCoordinates, ref: collectionRef }, { coordinates: originAddressCoordinates, ref: originAddressRef });
      await addLeg({ coordinates: originAddressCoordinates, ref: originAddressRef }, { coordinates: collectionPudoCoordinates, ref: collectionRef });
    }
    const transportLegIndex = legs.length;
    await addLeg(
      { coordinates: collectionPudoCoordinates, ref: collectionRef },
      { coordinates: destinationPudoCoordinates, ref: destinationRef },
    );
    if (addressDestination) {
      const geo = destination?.geo as Row | undefined;
      destinationAddressCoordinates = coordinate(geo, "Recipient delivery address");
      const addressId = id(destination?.addressId);
      if (!addressId || !customerId || geo?.provider !== "openrouteservice_geocoder") {
        return NextResponse.json({ error: "The recipient delivery address must retain its confirmed address-book geocode reference." }, { status: 409 });
      }
      destinationAddressRef = "users/" + customerId + "/shipmentAddressBook/" + addressId;
      await addLeg({ coordinates: destinationPudoCoordinates, ref: destinationRef }, { coordinates: destinationAddressCoordinates, ref: destinationAddressRef });
      await addLeg({ coordinates: destinationAddressCoordinates, ref: destinationAddressRef }, { coordinates: destinationPudoCoordinates, ref: destinationRef });
    }

    const totalDistanceMeters = legs.reduce((sum, leg) => sum + Number(leg.distanceMeters), 0);
    if (!Number.isSafeInteger(totalDistanceMeters) || totalDistanceMeters <= 0) {
      throw new TypeError("The provider did not return a valid aggregate road distance.");
    }
    const originCoordinates = originAddressCoordinates ?? collectionPudoCoordinates;
    const destinationCoordinates = destinationAddressCoordinates ?? destinationPudoCoordinates;
    const originEndpointRef = addressOrigin ? originAddressRef : collectionRef;
    const destinationEndpointRef = addressDestination ? destinationAddressRef : destinationRef;
    const roadRoute = Object.freeze({
      method: "road_network",
      provider: legs[0].provider,
      distanceMeters: totalDistanceMeters,
      originEndpointRef,
      destinationEndpointRef,
      originCoordinates,
      destinationCoordinates,
      retrievedAt: new Date().toISOString(),
      legs: Object.freeze(legs),
    });

    const parcels = parcelSnapshot.docs.map((document: { id: string; data(): Row }) => {
      const parcel = document.data();
      const packageType = parcel.packageType;
      if (!["document", "parcel", "box", "other"].includes(String(packageType))) {
        throw new TypeError("Every parcel needs a supported package classification before transport pricing.");
      }
      const quantity = Number(parcel.quantity ?? 1);
      if (!Number.isSafeInteger(quantity) || quantity < 1) throw new TypeError("Every parcel needs a valid quantity.");
      if (pricingBasis === "final") {
        const measured = parcel.intakeMeasurements as Row | undefined;
        const measurementReview = parcel.measurementReview as Row | undefined;
        const measuredBy = measured?.measuredBy as Row | undefined;
        const photoEvidenceRefs = measured?.photoEvidenceRefs;
        if (measurementReview?.status !== "closed" || !measurementReview.lockedAt || !measured ||
            typeof measured.measuredAt !== "string" || !measuredBy?.id ||
            !Array.isArray(photoEvidenceRefs) || photoEvidenceRefs.length === 0) {
          throw new TypeError("Final transport pricing requires locked physical inspection measurements, worker attribution, timestamp and parcel photo evidence for every parcel.");
        }
        return {
          parcelId: document.id,
          packageType,
          actualWeight: measured.measuredWeight,
          weightUnit: measured.weightUnit,
          dimensions: measured.dimensions,
          quantity,
          measurementBasis: "measured",
        };
      }
      return {
        parcelId: document.id,
        packageType,
        declaredWeight: parcel.declaredWeight,
        weightUnit: parcel.weightUnit,
        dimensions: { ...((parcel.dimensions as Row | undefined) ?? {}), unit: (parcel.dimensions as Row | undefined)?.unit ?? "cm" },
        quantity,
        measurementBasis: "declared",
      };
    });
    // Optional address legs are recorded for evidence and priced through
    // the corresponding partner service fee. The central tariff prices only
    // the intercity road leg between the two operational PUDO locations.
    const transportLeg = legs[transportLegIndex];
    if (!transportLeg) throw new TypeError("The inter-PUDO transport leg is missing from the provider route.");
    const transportRoadRoute = Object.freeze({
      ...transportLeg,
      retrievedAt: roadRoute.retrievedAt,
    });
    const rawServiceOptions = shipment.serviceOptions;
    if (rawServiceOptions != null && (typeof rawServiceOptions !== "object" || Array.isArray(rawServiceOptions))) {
      throw new TypeError("The shipment's provider handover selections are invalid. Update the shipment before calculating pricing.");
    }
    const selectedPudoFees = resolveSelectedPudoServiceFees({
      serviceType: String(shipment.serviceType ?? ""),
      serviceOptions: (rawServiceOptions ?? {}) as Row,
      originFees: originServiceFee,
      destinationFees: destinationServiceFee,
    });
    const charge = calculateAddressTransportCharge({
      roadRoute,
      transportRoadRoute,
      parcels,
      pricingBasis,
      configuration: {
        routingProvider: configuration.routingProvider,
        baseRatePerKm: configuration.baseRatePerKm,
        packageRatesPerKgPerKm: configuration.packageRatesPerKgPerKm,
        volumetricDivisorCm3PerKg: configuration.volumetricDivisorCm3PerKg,
      },
      originCollectionFee: originServiceFee.amountNgn,
      destinationReceivingFee: destinationServiceFee.amountNgn,
      originAddressCollectionFee: selectedPudoFees.originAddressCollectionFee,
      originDispatchFee: selectedPudoFees.originDispatchFee,
      destinationProviderCollectionFee: selectedPudoFees.destinationProviderCollectionFee,
      destinationAddressDeliveryFee: selectedPudoFees.destinationAddressDeliveryFee,
      upliftRate: 0.10,
    });

    const snapshotRef = shipmentRef.collection("roadRouteSnapshots").doc();
    const recordedAt = new Date().toISOString();
    const record = {
      schemaVersion: 3,
      shipmentId,
      route: roadRoute,
      pricing: {
        pricingProfileId: configuration.profileId,
        pricingProfileName: configuration.profileName,
        configurationVersionId: configuration.versionId,
        configurationVersionNumber: configuration.versionNumber,
        pricingBasis: charge.pricingBasis,
        baseRatePerKm: charge.baseRatePerKm,
        packageRatesPerKgPerKm: configuration.packageRatesPerKgPerKm,
        volumetricDivisorCm3PerKg: charge.volumetricDivisorCm3PerKg,
        transportRoute: charge.transportRoadRoute,
        transportDistanceKm: charge.transportDistanceKm,
        parcelCharges: charge.parcelCharges,
        centralTransportTotal: charge.centralTransportTotal,
        originCollectionFee: charge.originCollectionFee,
        destinationReceivingFee: charge.destinationReceivingFee,
        originAddressCollectionFee: charge.originAddressCollectionFee,
        originDispatchFee: charge.originDispatchFee,
        destinationProviderCollectionFee: charge.destinationProviderCollectionFee,
        destinationAddressDeliveryFee: charge.destinationAddressDeliveryFee,
        optionalPudoServiceFeesTotal: charge.optionalPudoServiceFeesTotal,
        serviceOptions: selectedPudoFees.serviceOptions,
        pudoServiceFeeSnapshot: { origin: originServiceFee, destination: destinationServiceFee },
        subtotal: charge.subtotal,
        upliftRate: charge.upliftRate,
        upliftPercent: charge.upliftPercent,
        upliftAmount: charge.upliftAmount,
        total: charge.total,
      },
      recordedAt,
      recordedBy: authorization.uid,
      createdAt: FieldValue.serverTimestamp(),
    };
    await db.runTransaction(async (transaction) => transaction.create(snapshotRef, record));

    return NextResponse.json({
      success: true,
      snapshotId: snapshotRef.id,
      snapshot: { ...record, createdAt: recordedAt },
      charge,
      currency: "NGN",
      quotationIssued: false,
      note: "The central transport tariff applies only to the intercity PUDO-to-PUDO road leg. Base origin and destination PUDO fees, address collection/delivery fees selected by the endpoint service, and provider-station dispatch/collection fees selected by the customer are included before the 10% customer pricing uplift. Partner fee versions and the selected provider handover arrangements are retained in this immutable route snapshot.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    if (code === "OPENROUTESERVICE_NOT_CONFIGURED" || code === "GOOGLE_MAPS_NOT_CONFIGURED") {
      return NextResponse.json({ error: error instanceof Error ? error.message : "The selected routing provider is not configured on this server." }, { status: 503 });
    }
    if (code.endsWith("_RATE_LIMITED")) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "The selected routing provider rate limit was reached." }, { status: 503 });
    }
    if (code.startsWith("OPENROUTESERVICE_") || code.startsWith("GOOGLE_MAPS_")) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Road-route calculation failed." }, { status: 502 });
    }
    if (error instanceof TypeError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Shipment road-route calculation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to calculate this shipment's road distance." }, { status: 503 });
  }
}
