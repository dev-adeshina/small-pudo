import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { evaluatePrepaymentInspection } from "@/lib/shipment/prepayment-inspection.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_SIZE = 5 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const endpointPudoId = (value: unknown) => {
  const endpoint = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return endpoint.type === "pudo" ? endpoint.pudoLocationId : endpoint.operationalPudoLocationId;
};

function imageType(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" && buffer.toString("ascii",8,12) === "WEBP") return "image/webp";
  return null;
}

function configureCloudinary() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) throw new Error("Private parcel photo storage is not configured.");
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
}

export async function POST(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  try {
    const form = await request.formData();
    const locationId = String(form.get("locationId") ?? "");
    const workerId = String(form.get("workerId") ?? "");
    const shipmentId = String(form.get("shipmentId") ?? "");
    const parcelId = String(form.get("parcelId") ?? "");
    const activityType = String(form.get("activityType") ?? "").trim();
    // Older/cached multipart clients may omit this field. Before payment, a photo upload
    // is only ever valid as inspection evidence; the timeline write independently
    // validates the actual activity type before attaching the photo to an event.
    const prepaymentActivityType = activityType || "inspection_recorded";
    const file = form.get("file");
    if (![locationId, workerId, shipmentId, parcelId].every(value => ID.test(value)) ||
        !file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      return response({ error: "Select the PUDO, registered worker, shipment, parcel and photograph." }, 400);
    }
    if (file.size <= 0 || file.size > MAX_SIZE) return response({ error: "Each parcel photograph must be 5MB or smaller." }, 413);
    const bytes = Buffer.from(await file.arrayBuffer());
    const detected = imageType(bytes);
    if (!detected || detected !== file.type) return response({ error: "Only valid JPG, PNG or WebP photographs are accepted." }, 400);

    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return response({ error: "Partner identity and shipment data must use the same configured Firebase project." }, 503);
    }
    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const locationRef = db.collection("pudoLocations").doc(locationId);
    const workerRef = locationRef.collection("personnel").doc(workerId);
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const parcelRef = root.collection("parcels").doc(parcelId);
    const [partner, location, approval, activation, worker, shipment, parcel] = await Promise.all([
      db.collection("pudoPartnerAccounts").doc(auth.uid).get(), locationRef.get(),
      db.collection("pudoLocationApprovals").doc(locationId).get(),
      db.collection("pudoLocationActivations").doc(locationId).get(),
      workerRef.get(), shipmentRef.get(), parcelRef.get(),
    ]);
    if (partner.data()?.accountStatus !== "approved" || !location.exists || location.data()?.partnerUid !== auth.uid) {
      return response({ error: "This PUDO location is not available to your partner account." }, 403);
    }
    if (location.data()?.lifecycle !== "active" || approval.data()?.status !== "approved" || activation.data()?.status !== "active" ||
        !worker.exists || worker.data()?.partnerUid !== auth.uid || worker.data()?.status !== "active") {
      return response({ error: "An active registered worker and Admin-approved PUDO location are required." }, 409);
    }
    if (!shipment.exists || !parcel.exists || parcel.data()?.shipmentId !== shipmentId) return response({ error: "The selected parcel was not found for this shipment." }, 404);
    const shipmentData = shipment.data() ?? {};
    const originId = endpointPudoId(shipmentData.origin);
    const destinationId = endpointPudoId(shipmentData.destination);
    if (originId !== locationId && destinationId !== locationId) return response({ error: "This PUDO is not a shipment endpoint." }, 403);
    const paidAndConfirmed = shipmentData.status === "Confirmed" &&
      shipmentData.paymentStatus === "successful" && Boolean(shipmentData.bookingConfirmedAt);
    if (!paidAndConfirmed) {
      const prepaymentInspection = evaluatePrepaymentInspection(shipmentData, locationId, prepaymentActivityType);
      if (prepaymentActivityType !== "inspection_recorded" || !prepaymentInspection.eligible) {
        return response({ error: prepaymentInspection.reason ?? "Pre-payment photographs are permitted only as evidence for origin-PUDO physical inspection." }, prepaymentInspection.status);
      }
    }

    configureCloudinary();
    const evidenceId = randomUUID();
    const folder = `verilyft/${runtime.config.environment}/parcel-evidence`;
    const publicId = await new Promise<string>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({
        folder, public_id: evidenceId, resource_type: "image", type: "authenticated",
        overwrite: false, invalidate: false,
      }, (error, result) => {
        if (error || !result?.public_id) reject(new Error("Cloudinary could not store the private parcel photograph."));
        else resolve(result.public_id);
      });
      Readable.from([bytes]).pipe(stream);
    });
    const evidenceRef = root.collection("parcelEvidence").doc(evidenceId);
    await db.runTransaction(async tx => {
      const [currentPartner, currentLocation, currentApproval, currentActivation, currentWorker, currentShipment, currentParcel] = await Promise.all([
        tx.get(db.collection("pudoPartnerAccounts").doc(auth.uid)), tx.get(locationRef),
        tx.get(db.collection("pudoLocationApprovals").doc(locationId)),
        tx.get(db.collection("pudoLocationActivations").doc(locationId)),
        tx.get(workerRef), tx.get(shipmentRef), tx.get(parcelRef),
      ]);
      const currentShipmentData = currentShipment.data() ?? {};
      const currentOriginId = endpointPudoId(currentShipmentData.origin);
      const currentDestinationId = endpointPudoId(currentShipmentData.destination);
      if (currentPartner.data()?.accountStatus !== "approved" || currentLocation.data()?.partnerUid !== auth.uid ||
          currentLocation.data()?.lifecycle !== "active" || currentApproval.data()?.status !== "approved" ||
          currentActivation.data()?.status !== "active" || currentWorker.data()?.partnerUid !== auth.uid ||
          currentWorker.data()?.status !== "active" || !currentShipment.exists ||
          ![currentOriginId, currentDestinationId].includes(locationId) ||
          !currentParcel.exists || currentParcel.data()?.shipmentId !== shipmentId) {
        throw new Error("PUDO access or shipment eligibility changed while the photograph was uploading. Please retry.");
      }
      const currentPaidAndConfirmed = currentShipmentData.status === "Confirmed" &&
        currentShipmentData.paymentStatus === "successful" && Boolean(currentShipmentData.bookingConfirmedAt);
      if (!currentPaidAndConfirmed) {
        const currentPrepaymentInspection = evaluatePrepaymentInspection(currentShipmentData, locationId, prepaymentActivityType);
        if (prepaymentActivityType !== "inspection_recorded" || !currentPrepaymentInspection.eligible) {
          throw new Error(currentPrepaymentInspection.reason ?? "Pre-payment photographs are permitted only as evidence for origin-PUDO physical inspection.");
        }
      }
      tx.create(evidenceRef, {
        evidenceId, partnerUid: auth.uid, locationId, workerId, shipmentId, parcelId,
        publicId, assetType: "authenticated_image", mimeType: detected, sizeBytes: bytes.length,
        createdAt: new Date().toISOString(),
      });
    });
    return response({ success: true, evidenceId, mimeType: detected });
  } catch (error) {
    console.error("Private parcel photo upload failed:", error);
    return response({ error: error instanceof Error ? error.message : "Unable to store the parcel photograph." }, 503);
  }
}

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  const evidenceId = new URL(request.url).searchParams.get("evidenceId") ?? "";
  if (!ID.test(evidenceId)) return response({ error: "A valid photo evidence ID is required." }, 400);
  try {
    configureCloudinary();
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) return response({ error: "Partner identity and shipment data must use the same configured Firebase project." }, 503);
    const root = runtime.db.collection("verilyftShipmentData").doc("v1");
    const [partner, evidence] = await Promise.all([
      runtime.db.collection("pudoPartnerAccounts").doc(auth.uid).get(),
      root.collection("parcelEvidence").doc(evidenceId).get(),
    ]);
    if (partner.data()?.accountStatus !== "approved" || !evidence.exists) return response({ error: "Photo evidence is not available to this partner account." }, 404);
    const record = evidence.data()!;
    const shipment = await root.collection("shipments").doc(String(record.shipmentId)).get();
    if (!shipment.exists) return response({ error: "Photo evidence is not available to this partner account." }, 404);
    const shipmentData = shipment.data() ?? {};
    const endpointIds = [
      (shipmentData.origin as Record<string, unknown> | undefined)?.pudoLocationId,
      (shipmentData.destination as Record<string, unknown> | undefined)?.pudoLocationId,
    ].filter((value): value is string => typeof value === "string");
    const endpointAccess = await Promise.all(endpointIds.map(async id => {
      const [location, approval, activation] = await Promise.all([
        runtime.db.collection("pudoLocations").doc(id).get(),
        runtime.db.collection("pudoLocationApprovals").doc(id).get(),
        runtime.db.collection("pudoLocationActivations").doc(id).get(),
      ]);
      return location.exists && location.data()?.partnerUid === auth.uid &&
        location.data()?.lifecycle === "active" && approval.data()?.status === "approved" &&
        activation.data()?.status === "active";
    }));
    if (!endpointAccess.some(Boolean)) return response({ error: "Photo evidence is not available to this partner account." }, 404);
    const format = record.mimeType === "image/png" ? "png" : record.mimeType === "image/webp" ? "webp" : "jpg";
    const url = cloudinary.utils.private_download_url(String(record.publicId), format, {
      type: "authenticated",
      expires_at: Math.floor(Date.now() / 1000) + 300,
    });
    return response({ url, expiresInSeconds: 300 });
  } catch (error) {
    console.error("Private parcel photo access failed:", error);
    return response({ error: "Unable to retrieve the parcel photograph." }, 503);
  }
}
