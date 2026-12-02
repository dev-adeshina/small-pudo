import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { getParcelHandoverRule, transitionParcelCustody } from "@/lib/shipment/parcel-movement.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const text = (value: unknown, max = 160): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const ORIGIN_STAGES = new Set(["origin_collection", "origin_collection_arrived", "origin_dispatch", "provider_pickup", "provider_received_from_origin_dispatch"]);
const isDestinationStage = (stage: string) => !ORIGIN_STAGES.has(stage);
const LOCAL_WORKER_STAGES = new Set(["origin_collection", "origin_dispatch", "destination_collection", "destination_delivery"]);
const PROVIDER_STAGES = new Set(["provider_pickup", "provider_received_from_origin_dispatch", "provider_delivery", "destination_collection"]);
const PUDO_RECEIVER_STAGES = new Set(["origin_collection_arrived", "provider_delivery", "destination_collection_received"]);
const TRANSPORT_MODES = new Set(["bike", "car", "van", "other"]);
const WORKER_ROLES = new Set(["bike_rider", "driver", "collection_personnel", "delivery_personnel"]);

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function endpointPudoId(endpoint: unknown): string | null {
  const value = row(endpoint);
  if (value.type === "pudo" && typeof value.pudoLocationId === "string") return value.pudoLocationId;
  if (value.type === "address" && typeof value.operationalPudoLocationId === "string") return value.operationalPudoLocationId;
  return null;
}

export async function POST(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let input: unknown;
  try { input = await request.json(); } catch { return response({ error: "A valid parcel movement request is required." }, 400); }
  const body = row(input);
  const actionType = body.actionType;
  const handoverType = String(body.handoverType ?? "");
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !["movement_worker_assigned", "custody_handover_recorded", "destination_inspection_recorded"].includes(String(actionType)) ||
      !ID.test(String(body.shipmentId)) || !ID.test(String(body.parcelId)) ||
      !ID.test(String(body.locationId)) || !ID.test(String(body.workerId))) {
    return response({ error: "The parcel movement request is incomplete or unsupported." }, 400);
  }
  const allowed = new Set([
    "actionType", "handoverType", "shipmentId", "parcelId", "locationId", "workerId",
    "assignedWorkerId", "receivingWorkerId", "providerName", "providerRepresentativeName",
    "providerRepresentativePhone", "recipientName", "recipientPhone", "transportMode",
    "receiverAcknowledged", "photoEvidenceIds", "measurements", "condition", "packagingCondition",
    "inspectionResult", "contentsMatch", "visibleDamage", "discrepancy",
  ]);
  if (Object.keys(body).some(key => !allowed.has(key))) return response({ error: "The parcel movement contains unsupported fields." }, 400);
  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!text(idempotencyKey, 160) || /[\r\n]/.test(idempotencyKey)) return response({ error: "A valid movement idempotency key is required." }, 400);
  if (!getParcelHandoverRule(handoverType)) return response({ error: "Select a supported parcel movement stage." }, 400);

  const photos = Array.isArray(body.photoEvidenceIds) ? body.photoEvidenceIds : [];
  if (["custody_handover_recorded", "destination_inspection_recorded"].includes(String(actionType)) &&
      (photos.length < 1 || photos.length > 8 || photos.some(id => !ID.test(String(id))) || new Set(photos).size !== photos.length)) {
    return response({ error: "Attach between one and eight unique parcel photographs for the physical handover." }, 400);
  }
  if (actionType === "movement_worker_assigned" && (!ID.test(String(body.assignedWorkerId)) || !LOCAL_WORKER_STAGES.has(handoverType))) {
    return response({ error: "Select an active registered worker for a local transport stage." }, 400);
  }
  if (actionType === "destination_inspection_recorded") {
    const measurements = row(body.measurements);
    const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
    const discrepancy = body.contentsMatch !== true || body.visibleDamage === true || body.condition !== "good" || body.packagingCondition !== "intact";
    if (!positive(measurements.weight) || !positive(measurements.length) || !positive(measurements.width) || !positive(measurements.height) ||
        !["kg", "g"].includes(String(measurements.weightUnit)) || !["cm", "m"].includes(String(measurements.dimensionUnit)) ||
        !["good", "damaged", "opened", "tampered"].includes(String(body.condition)) ||
        !["intact", "damaged", "repacked"].includes(String(body.packagingCondition)) ||
        !["passed", "failed", "held"].includes(String(body.inspectionResult)) ||
        (body.inspectionResult === "passed" && discrepancy) ||
        (discrepancy && !text(body.discrepancy, 500))) {
      return response({ error: "Record valid destination measurements, condition, packaging, contents match and any discrepancy. A discrepant parcel cannot pass inspection." }, 400);
    }
  }
  if (actionType === "custody_handover_recorded" && PUDO_RECEIVER_STAGES.has(handoverType) && !ID.test(String(body.receivingWorkerId))) {
    return response({ error: "Select the registered PUDO worker who physically received the parcel." }, 400);
  }
  if (actionType === "custody_handover_recorded" && body.receiverAcknowledged !== true) {
    return response({ error: "The receiving person must acknowledge the physical handover." }, 400);
  }
  if (PROVIDER_STAGES.has(handoverType) &&
      (!text(body.providerName, 120) || !text(body.providerRepresentativeName, 120))) {
    return response({ error: "Record the independent transport provider and the representative physically handing over or receiving the parcel." }, 400);
  }
  if (["recipient_delivery", "recipient_collection"].includes(handoverType) &&
      (!text(body.recipientName, 120) || !text(body.recipientPhone, 40))) {
    return response({ error: "Record the recipient's name and phone number." }, 400);
  }
  if (LOCAL_WORKER_STAGES.has(handoverType) &&
      (!text(body.transportMode, 20) || !TRANSPORT_MODES.has(String(body.transportMode)))) {
    return response({ error: "Select the local transport method: bike, car, van or other." }, 400);
  }

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return response({ error: "Partner identity and shipment data must use the same configured Firebase project." }, 503);
    }
    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const shipmentRef = root.collection("shipments").doc(String(body.shipmentId));
    const parcelRef = root.collection("parcels").doc(String(body.parcelId));
    const locationRef = db.collection("pudoLocations").doc(String(body.locationId));
    const workerRef = locationRef.collection("personnel").doc(String(body.workerId));
    const assignedWorkerId = actionType === "movement_worker_assigned" ? String(body.assignedWorkerId) : "";
    const receivingWorkerId = typeof body.receivingWorkerId === "string" ? body.receivingWorkerId : "";
    const otherWorkerId = actionType === "movement_worker_assigned" ? assignedWorkerId : receivingWorkerId;
    const otherWorkerRef = otherWorkerId ? locationRef.collection("personnel").doc(otherWorkerId) : null;
    const partnerRef = db.collection("pudoPartnerAccounts").doc(auth.uid);
    const approvalRef = db.collection("pudoLocationApprovals").doc(String(body.locationId));
    const activationRef = db.collection("pudoLocationActivations").doc(String(body.locationId));
    const eventId = hash("parcel-movement:" + auth.uid + ":" + body.shipmentId + ":" + body.parcelId + ":" + body.locationId + ":" + idempotencyKey);
    const eventRef = shipmentRef.collection("events").doc(eventId);
    const photoRefs = photos.map(id => root.collection("parcelEvidence").doc(String(id)));
    const now = new Date().toISOString();

    const result = await db.runTransaction(async tx => {
      const refs = [partnerRef, locationRef, approvalRef, activationRef, workerRef, shipmentRef, parcelRef, eventRef,
        ...(otherWorkerRef ? [otherWorkerRef] : []), ...photoRefs];
      const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
      const [partner, location, approval, activation, worker, shipment, parcel, existing] = snapshots;
      const otherWorker = otherWorkerRef ? snapshots[8] : null;
      const photoSnapshots = snapshots.slice(otherWorkerRef ? 9 : 8);
      if (!partner.exists || partner.data()?.accountStatus !== "approved") fail("An Admin-approved PUDO partner account is required.", 403);
      if (!location.exists || location.data()?.partnerUid !== auth.uid || location.data()?.lifecycle !== "active" ||
          approval.data()?.status !== "approved" || activation.data()?.status !== "active") {
        fail("This PUDO location must be owned by the partner and remain Admin-approved and active.", 403);
      }
      if (!worker.exists || worker.data()?.partnerUid !== auth.uid || worker.data()?.status !== "active") {
        fail("Select an active registered worker at this PUDO location.", 409);
      }
      if (otherWorkerRef && (!otherWorker?.exists || otherWorker.data()?.partnerUid !== auth.uid ||
          otherWorker.data()?.status !== "active" || (actionType === "movement_worker_assigned" && !WORKER_ROLES.has(String(otherWorker.data()?.role))))) {
        fail("The selected local transport worker must be active and registered at this PUDO location.", 409);
      }
      if (existing.exists) {
        if (existing.data()?.parcelId !== String(body.parcelId) || existing.data()?.eventType !== String(actionType) || existing.data()?.handoverType !== handoverType) {
          fail("This idempotency key was already used for another parcel movement.", 409);
        }
        return { alreadyRecorded: true, eventId };
      }
      if (!shipment.exists || !parcel.exists || parcel.data()?.shipmentId !== String(body.shipmentId)) fail("The selected parcel is not linked to this shipment.", 404);
      const shipmentData = row(shipment.data());
      if (shipmentData.status !== "Confirmed" || shipmentData.paymentStatus !== "successful" || !shipmentData.bookingConfirmedAt) {
        fail("Only confirmed, successfully paid shipments can enter parcel movement.", 409);
      }
      const serviceType = String(shipmentData.serviceType ?? "");
      const serviceOptions = row(shipmentData.serviceOptions);
      const originProviderHandover = serviceOptions.originProviderHandover === "pudo_dispatch" ? "pudo_dispatch" : "provider_pickup";
      const destinationProviderHandover = serviceOptions.destinationProviderHandover === "pudo_collection" ? "pudo_collection" : "provider_delivery";
      if ((["origin_dispatch", "provider_received_from_origin_dispatch"].includes(handoverType) && originProviderHandover !== "pudo_dispatch") ||
          (handoverType === "provider_pickup" && originProviderHandover !== "provider_pickup") ||
          (["destination_collection", "destination_collection_received"].includes(handoverType) && destinationProviderHandover !== "pudo_collection") ||
          (handoverType === "provider_delivery" && destinationProviderHandover !== "provider_delivery")) {
        fail("This physical handover does not match the provider arrangement selected and priced by the customer.", 409);
      }
      const originId = endpointPudoId(shipmentData.origin);
      const destinationId = endpointPudoId(shipmentData.destination);
      const isOriginStage = ORIGIN_STAGES.has(handoverType);
      const expectedLocationId = isOriginStage ? originId : destinationId;
      if (!expectedLocationId || expectedLocationId !== String(body.locationId)) {
        fail("This movement must be recorded at the operational PUDO assigned to the relevant shipment endpoint.", 403);
      }
      const parcelData = row(parcel.data());
      const assignments = row(parcelData.movementAssignments);
      const currentCustody = String(parcelData.custodyState ?? parcelData.custodyStatus ?? "none");
      const rule = getParcelHandoverRule(handoverType);
      if (!rule.service.includes(serviceType)) fail("This movement is not part of the selected shipment service.", 409);
      if (photoSnapshots.length !== photos.length || photoSnapshots.some(snapshot => !snapshot.exists || snapshot.data()?.partnerUid !== auth.uid ||
          snapshot.data()?.locationId !== String(body.locationId) || snapshot.data()?.shipmentId !== String(body.shipmentId) ||
          snapshot.data()?.parcelId !== String(body.parcelId) || snapshot.data()?.workerId !== String(body.workerId) || snapshot.data()?.attachedToEventId)) {
        fail("Every photograph must be uploaded for this parcel by your partner at this PUDO.", 409);
      }
      if (actionType === "destination_inspection_recorded") {
        if (handoverType !== "destination_inspection_recorded" || !isDestinationStage(handoverType) || currentCustody !== "destination_pudo" || parcelData.destinationInspection) {
          fail("Destination inspection can only be recorded once, after the parcel physically reaches the destination PUDO.", 409);
        }
        const event = {
          eventId, shipmentId: String(body.shipmentId), parcelId: String(body.parcelId),
          eventType: "destination_inspection_recorded", handoverType, actor: { type: "pudo_partner", id: auth.uid },
          performedByWorkerId: String(body.workerId), performedByWorkerName: worker.data()?.name ?? null,
          performedByWorkerRole: worker.data()?.role ?? null, locationId: String(body.locationId), occurredAt: now,
          measurements: body.measurements, condition: body.condition, packagingCondition: body.packagingCondition,
          inspectionResult: body.inspectionResult, contentsMatch: body.contentsMatch === true,
          visibleDamage: body.visibleDamage === true, discrepancy: body.discrepancy ?? null,
          photoEvidenceIds: photos, visibility: ["pudo", "admin"],
          summary: "Destination PUDO physical inspection recorded; parcel custody remains with the destination PUDO.",
        };
        tx.update(parcelRef, { destinationInspection: {
          measurements: body.measurements, condition: body.condition, packagingCondition: body.packagingCondition,
          result: body.inspectionResult, contentsMatch: body.contentsMatch === true, visibleDamage: body.visibleDamage === true,
          discrepancy: body.discrepancy ?? null, inspectedAt: now, inspectedByWorkerId: String(body.workerId), inspectionEventId: eventId,
        } });
        tx.create(eventRef, event);
        photoSnapshots.forEach((snapshot, index) => tx.update(photoRefs[index], { attachedToEventId: eventId, attachedAt: now }));
        return { alreadyRecorded: false, eventId, custodyChanged: false, currentCustody };
      }

      if (actionType === "movement_worker_assigned") {
        const requiredCustody: Record<string, string> = {
          origin_collection: "none",
          origin_dispatch: "origin_pudo",
          destination_collection: "intercity_transport_provider",
          destination_delivery: "destination_pudo",
        };
        if (currentCustody !== requiredCustody[handoverType]) {
          fail("A local transport worker can only be assigned when the parcel reaches that operational stage.", 409);
        }
        const event = {
          eventId, shipmentId: String(body.shipmentId), parcelId: String(body.parcelId),
          eventType: "movement_worker_assigned", handoverType, actor: { type: "pudo_partner", id: auth.uid },
          performedByWorkerId: String(body.workerId), performedByWorkerName: worker.data()?.name ?? null,
          locationId: String(body.locationId), assignedWorkerId, assignedWorkerName: otherWorker?.data()?.name ?? null,
          assignedWorkerRole: otherWorker?.data()?.role ?? null,
          assignment: { assignedWorkerId, assignedWorkerName: otherWorker?.data()?.name ?? null, assignedWorkerRole: otherWorker?.data()?.role ?? null },
          occurredAt: now, visibility: ["pudo", "admin"],
        };
        const assignmentPatch: Row = { movementAssignments: { ...assignments, [handoverType]: {
          workerId: assignedWorkerId, workerName: otherWorker?.data()?.name ?? null,
          role: otherWorker?.data()?.role ?? null, locationId: String(body.locationId), transportMode: body.transportMode, assignedAt: now,
        } } };
        if (handoverType === "origin_collection") {
          assignmentPatch.assignedWorkerId = assignedWorkerId;
          assignmentPatch.assignedWorkerLocationId = String(body.locationId);
          assignmentPatch.assignedWorkerAt = now;
        }
        tx.update(parcelRef, assignmentPatch);
        tx.create(eventRef, event);
        return { alreadyRecorded: false, eventId, custodyChanged: false };
      }

      const currentWorkerCustody = String(parcelData.currentCustodianWorkerId ?? "");
      const requiresAssignedSender = ["origin_collection_arrived", "provider_received_from_origin_dispatch", "destination_collection_received", "recipient_delivery"].includes(handoverType);
      const requiresAssignedReceiver = ["origin_collection", "origin_dispatch", "destination_collection", "destination_delivery"].includes(handoverType);
      if (requiresAssignedSender && row(assignments[handoverType === "origin_collection_arrived" ? "origin_collection" :
          handoverType === "provider_received_from_origin_dispatch" ? "origin_dispatch" :
          handoverType === "destination_collection_received" ? "destination_collection" : "destination_delivery"]).workerId !== String(body.workerId)) {
        fail("The worker performing this movement must be the worker assigned to that stage.", 409);
      }
      if (requiresAssignedSender && currentWorkerCustody && currentWorkerCustody !== String(body.workerId)) {
        fail("The selected worker is not the parcel's current physical custodian.", 409);
      }
      if (requiresAssignedReceiver && row(assignments[handoverType]).workerId !== receivingWorkerId) {
        fail("Assign the receiving local transport worker before recording this physical handover.", 409);
      }
      if (requiresAssignedReceiver && (!receivingWorkerId || receivingWorkerId !== assignedWorkerId && assignedWorkerId)) {
        fail("The receiving worker does not match the active stage assignment.", 409);
      }
      if (handoverType === "origin_collection" && currentCustody !== "none") fail("Origin collection can only begin before the parcel enters physical handling.", 409);
      if (handoverType === "origin_collection_arrived" && (currentCustody !== "origin_local_transport" || parcelData.originPudoArrivalAt)) fail("The assigned collection worker must hold the parcel on its first arrival at the origin PUDO.", 409);
      if (handoverType === "origin_dispatch" && currentCustody !== "origin_pudo") fail("The origin PUDO must accept the parcel before dispatch.", 409);
      if (handoverType === "provider_pickup" && currentCustody !== "origin_pudo") fail("The origin PUDO must accept the parcel before provider pickup.", 409);
      if (handoverType === "provider_received_from_origin_dispatch" && currentCustody !== "origin_dispatch_transport") fail("The assigned PUDO dispatch worker must hold the parcel before provider receipt.", 409);
      if (handoverType === "provider_delivery" && currentCustody !== "intercity_transport_provider") fail("The independent transport provider must hold the parcel before destination receipt.", 409);
      if (handoverType === "destination_collection" && currentCustody !== "intercity_transport_provider") fail("The independent transport provider must hold the parcel before destination collection.", 409);
      if (handoverType === "destination_collection_received" && currentCustody !== "destination_collection_transport") fail("The assigned destination collection worker must hold the parcel before PUDO receipt.", 409);
      if (handoverType === "destination_delivery" && currentCustody !== "destination_pudo") fail("The destination PUDO must receive the parcel before final delivery.", 409);
      if (handoverType === "recipient_delivery" && currentCustody !== "destination_delivery_transport") fail("The assigned delivery worker must hold the parcel before recipient delivery.", 409);
      if (handoverType === "recipient_collection" && currentCustody !== "destination_pudo") fail("The destination PUDO must hold the parcel before recipient collection.", 409);

      const nextCustody = transitionParcelCustody({ handoverType, currentCustody, serviceType });
      const receiverType = rule.receiver;
      const nextWorkerId = receiverType === "worker" ? receivingWorkerId :
        receiverType === "pudo" ? (receivingWorkerId || String(body.workerId)) :
        receiverType === "recipient" ? "" : "";
      const nextCustodianType = nextCustody === "intercity_transport_provider" ? "transport_provider" :
        nextCustody === "recipient" ? "recipient" :
        nextCustody === "origin_pudo" || nextCustody === "destination_pudo" ? "pudo" : "pudo_local_transport";
      const nextPatch: Row = {
        custodyState: nextCustody, custodyStatus: nextCustody,
        currentCustodianType: nextCustodianType,
        currentCustodianWorkerId: nextWorkerId || null,
        currentCustodianLocationId: ["origin_pudo", "destination_pudo"].includes(nextCustody) ? String(body.locationId) : null,
        currentCustodianProviderName: nextCustody === "intercity_transport_provider" ? String(body.providerName).trim() : null,
        currentCustodianName: nextCustody === "recipient" ? String(body.recipientName).trim() : null,
        currentCustodianPhone: nextCustody === "recipient" ? String(body.recipientPhone).trim() : null,
        custodyUpdatedAt: now,
      };
      const changesCustody = nextCustody !== currentCustody;
      const event = {
        eventId, shipmentId: String(body.shipmentId), parcelId: String(body.parcelId),
        eventType: handoverType === "origin_collection_arrived" ? "pudo_arrival_recorded" : "custody_handover_recorded",
        handoverType, actor: { type: "pudo_partner", id: auth.uid },
        performedByWorkerId: String(body.workerId), performedByWorkerName: worker.data()?.name ?? null,
        locationId: String(body.locationId), fromCustody: currentCustody, toCustody: nextCustody,
        transportMode: body.transportMode ?? (row(assignments[handoverType === "origin_collection_arrived" ? "origin_collection" : handoverType === "provider_received_from_origin_dispatch" ? "origin_dispatch" : handoverType === "destination_collection_received" ? "destination_collection" : handoverType === "recipient_delivery" ? "destination_delivery" : handoverType]).transportMode) ?? null,
        providerName: body.providerName ?? null,
        providerRepresentativeName: body.providerRepresentativeName ?? null,
        providerRepresentativePhone: body.providerRepresentativePhone ?? null,
        recipientName: body.recipientName ?? null, recipientPhone: body.recipientPhone ?? null,
        receivedByWorkerId: receivingWorkerId || null,
        receivedByWorkerName: otherWorker?.data()?.name ?? (receiverType === "pudo" ? worker.data()?.name : null),
        receiverAcknowledged: true, photoEvidenceIds: photos, occurredAt: now, visibility: ["pudo", "admin"],
        summary: changesCustody
          ? "Physical parcel handover recorded; custody transferred to the acknowledged receiving party."
          : "Collected parcel arrived at the origin PUDO for inspection; the assigned collection worker remains responsible until intake acceptance.",
      };
      if (changesCustody) tx.update(parcelRef, nextPatch);
      else if (handoverType === "origin_collection_arrived") tx.update(parcelRef, { originPudoArrivalAt: now, originPudoArrivalByWorkerId: receivingWorkerId });
      tx.create(eventRef, event);
      photoSnapshots.forEach((snapshot, index) => {
        if (!snapshot.exists || snapshot.data()?.partnerUid !== auth.uid ||
            snapshot.data()?.locationId !== String(body.locationId) ||
            snapshot.data()?.shipmentId !== String(body.shipmentId) ||
            snapshot.data()?.parcelId !== String(body.parcelId) ||
            snapshot.data()?.workerId !== String(body.workerId) || snapshot.data()?.attachedToEventId) {
          fail("Every photograph must be uploaded for this parcel by your partner at this PUDO.", 409);
        }
        tx.update(photoRefs[index], { attachedToEventId: eventId, attachedAt: now });
      });
      return { alreadyRecorded: false, eventId, custodyChanged: changesCustody, currentCustody: nextCustody };
    });
    return response({ success: true, ...result });
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : 503;
    if (status >= 400 && status < 500) return response({ error: error instanceof Error ? error.message : "Invalid parcel movement." }, status);
    console.error("Parcel movement write failed:", error);
    return response({ error: "Unable to record the parcel movement." }, 503);
  }
}
