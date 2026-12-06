import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { evaluateIncomingPudoShipment, parcelReferenceMatches, validateIdentificationPhotoMap } from "@/lib/shipment/pudo-parcel-identification.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
const ID = /^[A-Za-z0-9_-]{1,160}$/;

function row(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}
function eventId(partnerUid: string, locationId: string, shipmentId: string, parcelId: string, reference: string, key: string) {
  return createHash("sha256").update(`pudo-parcel-identification:${partnerUid}:${locationId}:${shipmentId}:${parcelId}:${reference}:${key}`).digest("hex");
}
function safeParcel(document: { id: string; data(): Row }) {
  const parcel = document.data();
  return {
    parcelId: document.id,
    parcelReference: parcel.parcelReference ?? document.id,
    packageType: parcel.packageType ?? "other",
    description: parcel.description ?? "",
    quantity: parcel.quantity ?? 1,
    declaredWeight: parcel.declaredWeight ?? null,
    weightUnit: parcel.weightUnit ?? null,
    dimensions: parcel.dimensions ?? null,
  };
}

export async function POST(request: Request) {
  const authorization = await authorizePudoPartner(request);
  if (!authorization.ok) return response({ error: authorization.error }, authorization.status);

  let input: unknown;
  try { input = await request.json(); }
  catch { return response({ error: "A valid parcel identification request is required." }, 400); }
  const body = row(input);
  if (input === null || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(body).some(key => !["locationId", "workerId", "reference", "photoEvidenceIdsByParcel"].includes(key)) ||
      typeof body.locationId !== "string" || !ID.test(body.locationId) ||
      typeof body.workerId !== "string" || !ID.test(body.workerId) ||
      typeof body.reference !== "string" || !body.reference.trim() || body.reference.trim().length > 128) {
    return response({ error: "A valid PUDO location, active worker and shipment or parcel reference are required." }, 400);
  }

  const suppliedKey = request.headers.get("idempotency-key")?.trim();
  if (!suppliedKey || suppliedKey.length > 160 || /[\r\n]/.test(suppliedKey)) {
    return response({ error: "A valid identification idempotency key is required." }, 400);
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return response({ error: "Partner authentication and shipment data must use the same explicitly configured Firebase project." }, 503);
    }

    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const reference = body.reference.trim();
    let shipmentDocument: { id: string; exists: boolean; data(): Row | undefined; ref: { path: string } } | null = null;
    let selectedParcelSnapshots: Array<{ id: string; ref: { path: string }; data(): Row }> = [];
    let matchedBy: "shipment" | "parcel" = "shipment";

    const shipmentQuery = await root.collection("shipments")
      .where("shipmentReference", "==", reference).limit(1).get();
    if (!shipmentQuery.empty) {
      shipmentDocument = shipmentQuery.docs[0];
      const parcelQuery = await root.collection("parcels").where("shipmentId", "==", shipmentDocument.id).get();
      selectedParcelSnapshots = parcelQuery.docs;
    } else {
      const parcelQuery = await root.collection("parcels").where("parcelReference", "==", reference).limit(2).get();
      if (parcelQuery.empty) return response({ error: "No matching shipment or parcel reference was found." }, 404);
      if (parcelQuery.size !== 1) return response({ error: "The parcel reference is ambiguous. Use the shipment reference or ask Admin to resolve the duplicate." }, 409);
      matchedBy = "parcel";
      const parcelDocument = parcelQuery.docs[0];
      const shipmentId = String(parcelDocument.data().shipmentId ?? "");
      if (!ID.test(shipmentId)) return response({ error: "The parcel is not linked to a valid shipment." }, 409);
      shipmentDocument = await root.collection("shipments").doc(shipmentId).get();
      selectedParcelSnapshots = [parcelDocument];
    }

    if (!shipmentDocument?.exists) return response({ error: "The shipment for this reference no longer exists." }, 404);
    const shipmentId = shipmentDocument.id;
    const selectedShipment = row(shipmentDocument.data());
    const initialEligibility = evaluateIncomingPudoShipment(selectedShipment, body.locationId);
    if (!initialEligibility.eligible) return response({ error: initialEligibility.reason }, initialEligibility.status);
    if (!selectedParcelSnapshots.length) return response({ error: "No parcel records are linked to this shipment." }, 409);

    const evidenceByParcel = row(body.photoEvidenceIdsByParcel);
    const expectedParcelIds = selectedParcelSnapshots.map(parcel => parcel.id).sort();
    const photoValidation = validateIdentificationPhotoMap(expectedParcelIds, evidenceByParcel);
    if (!photoValidation.valid || photoValidation.evidenceIds?.some(id => !ID.test(id))) {
      return response({ error: photoValidation.reason ?? "A valid photograph reference is required for every parcel." }, 400);
    }
    const allEvidenceIds = photoValidation.evidenceIds ?? [];

    const locationId = body.locationId;
    const workerId = body.workerId;
    const eventIds = selectedParcelSnapshots.map(parcel =>
      eventId(authorization.uid, locationId, shipmentId, parcel.id, reference, suppliedKey)
    );
    const locationRef = db.collection("pudoLocations").doc(locationId);
    const partnerRef = db.collection("pudoPartnerAccounts").doc(authorization.uid);
    const activationRef = db.collection("pudoLocationActivations").doc(locationId);
    const approvalRef = db.collection("pudoLocationApprovals").doc(locationId);
    const capabilityRef = db.collection("pudoLocationCapabilities").doc(locationId);
    const workerRef = locationRef.collection("personnel").doc(workerId);
    const shipmentRef = root.collection("shipments").doc(shipmentId);
    const eventRefs = eventIds.map(id => shipmentRef.collection("events").doc(id));
    const now = new Date().toISOString();

    const result = await db.runTransaction(async transaction => {
      const reads = await Promise.all([
        transaction.get(partnerRef),
        transaction.get(locationRef),
        transaction.get(activationRef),
        transaction.get(approvalRef),
        transaction.get(capabilityRef),
        transaction.get(workerRef),
        transaction.get(shipmentRef),
        ...eventRefs.map(ref => transaction.get(ref)),
        ...selectedParcelSnapshots.map(document => transaction.get(db.doc(document.ref.path))),
        ...allEvidenceIds.map(id => transaction.get(root.collection("parcelEvidence").doc(id))),
      ]);
      const [partner, location, activation, approval, capability, worker, currentShipment] = reads;
      const eventSnapshots = reads.slice(7, 7 + eventRefs.length);
      const parcelStart = 7 + eventRefs.length;
      const parcels = reads.slice(parcelStart, parcelStart + selectedParcelSnapshots.length);
      const evidenceSnapshots = reads.slice(parcelStart + selectedParcelSnapshots.length);
      const partnerData = row(partner.data());
      const locationData = row(location.data());
      const workerData = row(worker.data());
      const capabilityData = row(capability.data());
      if (partnerData.accountStatus !== "approved") throw Object.assign(new Error("An Admin-approved PUDO partner account is required."), { status: 403 });
      if (!location.exists || locationData.partnerUid !== authorization.uid) throw Object.assign(new Error("This PUDO location is not available to your partner account."), { status: 403 });
      if (locationData.lifecycle !== "active" || row(activation.data()).status !== "active" ||
          row(approval.data()).status !== "approved") {
        throw Object.assign(new Error("The PUDO location must remain Admin-approved and active."), { status: 409 });
      }
      if (!Array.isArray(capabilityData.capabilities) || !capabilityData.capabilities.includes("parcel_handover")) {
        throw Object.assign(new Error("This PUDO location is not enabled for parcel handover."), { status: 409 });
      }
      if (!worker.exists || workerData.partnerUid !== authorization.uid ||
          workerData.status !== "active") {
        throw Object.assign(new Error("Select an active worker registered at this PUDO location."), { status: 409 });
      }
      if (!currentShipment.exists) throw Object.assign(new Error("The shipment no longer exists."), { status: 404 });
      const current = row(currentShipment.data());
      const currentEligibility = evaluateIncomingPudoShipment(current, locationId);
      if (!currentEligibility.eligible) {
        throw Object.assign(new Error(currentEligibility.reason ?? "The shipment is no longer eligible for identification."), { status: currentEligibility.status });
      }
      if (parcels.some(parcel => !parcel.exists || row(parcel.data()).shipmentId !== shipmentId ||
          (matchedBy === "parcel" && !parcelReferenceMatches(row(parcel.data()), reference, shipmentId)))) {
        throw Object.assign(new Error("One or more parcel records changed. Search again before continuing."), { status: 409 });
      }
      if (eventSnapshots.every(snapshot => snapshot.exists)) return { alreadyRecorded: true, identifiedByWorker: { workerId, name: workerData.name ?? null, role: workerData.role ?? null } };
      if (eventSnapshots.some(snapshot => snapshot.exists)) {
        throw Object.assign(new Error("A partial parcel-identification history exists. Ask Admin to review the shipment timeline."), { status: 409 });
      }
      const evidenceMatchesParcel = expectedParcelIds.every(parcelId =>
        (evidenceByParcel[parcelId] as string[]).every(evidenceId => {
          const evidenceIndex = allEvidenceIds.indexOf(evidenceId);
          return evidenceIndex >= 0 &&
            row(evidenceSnapshots[evidenceIndex]?.data()).parcelId === parcelId;
        })
      );
      if (evidenceSnapshots.length !== allEvidenceIds.length || !evidenceMatchesParcel ||
          evidenceSnapshots.some(snapshot => !snapshot.exists || row(snapshot.data()).partnerUid !== authorization.uid ||
            row(snapshot.data()).locationId !== locationId || row(snapshot.data()).workerId !== workerId ||
            row(snapshot.data()).shipmentId !== shipmentId ||
            !expectedParcelIds.includes(String(row(snapshot.data()).parcelId)) ||
            row(snapshot.data()).attachedToEventId)) {
        throw Object.assign(new Error("Every identification photograph must belong to the selected parcel, worker, PUDO and partner and must not already be attached."), { status: 409 });
      }

      selectedParcelSnapshots.forEach((parcel, index) => {
        transaction.create(eventRefs[index], {
          eventId: eventIds[index],
          shipmentId,
          parcelId: parcel.id,
          eventType: "parcel_identified_at_origin_pudo",
          actor: { type: "pudo_partner", id: authorization.uid },
          performedByWorkerId: workerId,
          performedByWorkerName: workerData.name ?? null,
          performedByWorkerRole: workerData.role ?? null,
          locationId,
          matchedBy,
          matchedReference: reference,
          occurredAt: now,
          visibility: ["pudo", "admin"],
          summary: "Incoming parcel reference identified at the origin PUDO. No physical custody is implied.",
          photoEvidenceIds: evidenceByParcel[parcel.id],
          evidenceRefs: evidenceByParcel[parcel.id],
          idempotencyKey: suppliedKey,
        });
        for (const evidenceId of evidenceByParcel[parcel.id] as string[]) {
          transaction.update(root.collection("parcelEvidence").doc(evidenceId), {
            attachedToEventId: eventIds[index],
            attachedAt: now,
          });
        }
      });
      return { alreadyRecorded: false, eventIds, identifiedByWorker: { workerId, name: workerData.name ?? null, role: workerData.role ?? null } };
    });

    return response({
      success: true,
      alreadyRecorded: result.alreadyRecorded,
      identification: {
        shipmentId,
        shipmentReference: selectedShipment.shipmentReference ?? shipmentId,
        serviceType: selectedShipment.serviceType ?? null,
        serviceCode: selectedShipment.serviceCode ?? null,
        status: selectedShipment.status,
        origin: row(selectedShipment.origin).type === "pudo"
          ? { type: "pudo", pudoLocationId: locationId }
          : { type: "address", addressId: row(selectedShipment.origin).addressId, operationalPudoLocationId: locationId },
        destination: row(selectedShipment.destination).type === "pudo"
          ? { type: "pudo", pudoLocationId: row(selectedShipment.destination).pudoLocationId }
          : { type: "address", addressId: row(selectedShipment.destination).addressId, operationalPudoLocationId: row(selectedShipment.destination).operationalPudoLocationId ?? null },
        parcels: selectedParcelSnapshots.map(safeParcel),
        identifiedByWorker: result.identifiedByWorker,
        custodyAccepted: false,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to identify this incoming parcel.";
    const status = typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status: unknown }).status)
      : 503;
    if (status >= 400 && status < 500) return response({ error: message }, status);
    console.error("PUDO incoming parcel identification failed:", error);
    return response({ error: "Unable to identify this incoming parcel." }, 503);
  }
}
