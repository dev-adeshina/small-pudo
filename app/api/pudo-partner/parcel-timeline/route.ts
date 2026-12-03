import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { DocumentSnapshot, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { custodyTransition, isAssignedParcelWorker, validateParcelActivity } from "@/lib/shipment/parcel-timeline.mjs";
import { evaluatePrepaymentInspection } from "@/lib/shipment/prepayment-inspection.mjs";
import { shipmentEventVisibility } from "@/lib/shipment/customer-tracking.mjs";
import { processShipmentMilestone } from "@/lib/shipment/phase7-delivery.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const eventIdFor = (uid: string, shipmentId: string, parcelId: string, locationId: string, key: string) => createHash("sha256").update(`parcel-activity:${uid}:${shipmentId}:${parcelId}:${locationId}:${key}`).digest("hex");

function httpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  const url = new URL(request.url);
  const shipmentId = url.searchParams.get("shipmentId") ?? "";
  const parcelId = url.searchParams.get("parcelId") ?? "";
  const reference = url.searchParams.get("reference")?.trim() ?? "";
  const locationId = url.searchParams.get("locationId") ?? "";
  if (reference && ID.test(locationId) && reference.length <= 128) {
    try {
      const runtime = createShipmentFirestoreRuntime();
      if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) return response({ error: "Partner identity and shipment data must use the same configured Firebase project." }, 503);
      const db = runtime.db;
      const root = db.collection("verilyftShipmentData").doc("v1");
      const [partner, location, approval, activation] = await Promise.all([
        db.collection("pudoPartnerAccounts").doc(auth.uid).get(),
        db.collection("pudoLocations").doc(locationId).get(),
        db.collection("pudoLocationApprovals").doc(locationId).get(),
        db.collection("pudoLocationActivations").doc(locationId).get(),
      ]);
      if (partner.data()?.accountStatus !== "approved" || !location.exists || location.data()?.partnerUid !== auth.uid) return response({ error: "This PUDO location is not available to your partner account." }, 403);
      if (location.data()?.lifecycle !== "active" || approval.data()?.status !== "approved" || activation.data()?.status !== "active") return response({ error: "This PUDO location must remain Admin-approved and active." }, 409);
      let shipment: DocumentSnapshot | undefined;
      const shipmentQuery = await root.collection("shipments").where("shipmentReference", "==", reference).limit(1).get();
      let parcels: QueryDocumentSnapshot[] = [];
      if (!shipmentQuery.empty) {
        shipment = shipmentQuery.docs[0];
        const parcelQuery = await root.collection("parcels").where("shipmentId", "==", shipment.id).get();
        parcels = parcelQuery.docs;
      } else {
        const parcelQuery = await root.collection("parcels").where("parcelReference", "==", reference).limit(2).get();
        if (parcelQuery.empty) return response({ error: "No matching shipment or parcel reference was found." }, 404);
        if (parcelQuery.size !== 1) return response({ error: "The parcel reference is ambiguous. Use the shipment reference." }, 409);
        parcels = [parcelQuery.docs[0]];
        shipment = await root.collection("shipments").doc(String(parcels[0].data().shipmentId ?? "")).get();
      }
      if (!shipment?.exists) return response({ error: "The shipment for this reference was not found." }, 404);
      const data = shipment.data() ?? {};
      const originEndpoint = row(data.origin);
      const destinationEndpoint = row(data.destination);
      const originPudoId = originEndpoint.type === "pudo" ? originEndpoint.pudoLocationId : originEndpoint.operationalPudoLocationId;
      const destinationPudoId = destinationEndpoint.type === "pudo" ? destinationEndpoint.pudoLocationId : destinationEndpoint.operationalPudoLocationId;
      const endpoint = locationId === originPudoId ? "origin" : locationId === destinationPudoId ? "destination" : null;
      if (!endpoint) return response({ error: "This PUDO is not an endpoint on the selected shipment." }, 403);
      const paidAndConfirmed = data.status === "Confirmed" && data.paymentStatus === "successful" && Boolean(data.bookingConfirmedAt);
      const prepaymentInspection = !paidAndConfirmed
        ? evaluatePrepaymentInspection(data, locationId, "worker_assigned")
        : { eligible: false, status: 409, reason: null };
      if (!paidAndConfirmed && (!prepaymentInspection.eligible || endpoint !== "origin")) {
        return response({ error: prepaymentInspection.reason ?? "Only confirmed, successfully paid shipments can enter post-payment parcel handling." }, prepaymentInspection.status);
      }
      return response({
        shipmentId: shipment.id, shipmentReference: data.shipmentReference ?? shipment.id,
        serviceType: data.serviceType ?? null,
        serviceOptions: data.serviceOptions ?? { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" },
        endpoint, prepaymentInspectionOnly: !paidAndConfirmed,
        parcels: parcels.map(doc => ({ parcelId: doc.id, parcelReference: doc.data().parcelReference ?? doc.id,
          packageType: doc.data().packageType ?? "other", description: doc.data().description ?? "",
          declaredWeight: doc.data().declaredWeight ?? null, dimensions: doc.data().dimensions ?? null })),
      });
    } catch (error) {
      console.error("Parcel reference lookup failed:", error);
      return response({ error: "Unable to find the parcel reference." }, 503);
    }
  }
  if (!ID.test(shipmentId) || !ID.test(parcelId)) return response({ error: "A shipment and parcel reference are required." }, 400);
  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) return response({ error: "Partner identity and shipment data must use the same configured Firebase project." }, 503);
    const db = runtime.db;
    const root = db.collection("verilyftShipmentData").doc("v1");
    const [partner, shipment, parcel] = await Promise.all([
      db.collection("pudoPartnerAccounts").doc(auth.uid).get(),
      root.collection("shipments").doc(shipmentId).get(),
      root.collection("parcels").doc(parcelId).get(),
    ]);
    if (partner.data()?.accountStatus !== "approved") return response({ error: "An approved PUDO partner account is required." }, 403);
    if (!shipment.exists || !parcel.exists || parcel.data()?.shipmentId !== shipmentId) return response({ error: "Parcel not found." }, 404);
    const shipmentData = row(shipment.data());
    const originEndpoint = row(shipmentData.origin);
    const destinationEndpoint = row(shipmentData.destination);
    const originId = originEndpoint.type === "pudo" ? originEndpoint.pudoLocationId : originEndpoint.operationalPudoLocationId;
    const destinationId = destinationEndpoint.type === "pudo" ? destinationEndpoint.pudoLocationId : destinationEndpoint.operationalPudoLocationId;
    const locationIds = [originId, destinationId].filter((value): value is string => typeof value === "string");
    const endpointAccess = await Promise.all(locationIds.map(async id => {
      const [location, approval, activation] = await Promise.all([
        db.collection("pudoLocations").doc(id).get(),
        db.collection("pudoLocationApprovals").doc(id).get(),
        db.collection("pudoLocationActivations").doc(id).get(),
      ]);
      return location.exists && location.data()?.partnerUid === auth.uid &&
        location.data()?.lifecycle === "active" && approval.data()?.status === "approved" &&
        activation.data()?.status === "active";
    }));
    if (!endpointAccess.some(Boolean)) {
      return response({ error: "This parcel timeline is not available to your partner account." }, 403);
    }
    const events = await root.collection("shipments").doc(shipmentId).collection("events")
      .where("parcelId", "==", parcelId).get();
    const timeline: Row[] = events.docs.map((doc): Row => ({ ...doc.data(), eventId: doc.id }))
      .sort((a, b) => String(a.occurredAt ?? "").localeCompare(String(b.occurredAt ?? "")));
    return response({ timeline, parcel: {
      parcelId,
      custodyStatus: parcel.data()?.custodyStatus ?? "none",
      custodyState: parcel.data()?.custodyState ?? parcel.data()?.custodyStatus ?? "none",
      currentCustodianType: parcel.data()?.currentCustodianType ?? null,
      currentCustodianWorkerId: parcel.data()?.currentCustodianWorkerId ?? null,
      currentCustodianLocationId: parcel.data()?.currentCustodianLocationId ?? null,
      currentCustodianProviderName: parcel.data()?.currentCustodianProviderName ?? null,
      movementAssignments: parcel.data()?.movementAssignments ?? {},
      destinationInspection: parcel.data()?.destinationInspection ?? null,
    } });
  } catch (error) {
    console.error("Parcel timeline read failed:", error);
    return response({ error: "Unable to load the parcel timeline." }, 503);
  }
}

export async function POST(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let input: unknown;
  try { input = await request.json(); } catch { return response({ error: "A valid parcel activity request is required." }, 400); }
  const body = row(input);
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(body).some(key => ![
        "activityType", "shipmentId", "parcelId", "locationId", "workerId", "photoEvidenceIds",
        "measurements", "condition", "packagingCondition", "inspectionResult", "contentsMatch",
        "visibleDamage", "discrepancy", "reason", "driverWorkerId", "receiverAcknowledged",
      ].includes(key))) {
    return response({ error: "The parcel activity contains unsupported fields." }, 400);
  }
  const suppliedKey = request.headers.get("idempotency-key")?.trim();
  if (!suppliedKey || suppliedKey.length > 160 || /[\\r\\n]/.test(suppliedKey)) {
    return response({ error: "A valid activity idempotency key is required." }, 400);
  }
  const validation = validateParcelActivity(body);
  if (!validation.valid) return response({ error: validation.reason }, 400);
  if (Array.isArray(body.photoEvidenceIds) && (body.photoEvidenceIds.length > 8 ||
      body.photoEvidenceIds.some(id => typeof id !== "string" || !ID.test(id)) ||
      new Set(body.photoEvidenceIds).size !== body.photoEvidenceIds.length)) {
    return response({ error: "Attach between one and eight unique parcel photographs per physical activity." }, 400);
  }
  if (["driver_assigned", "custody_transferred_to_driver"].includes(String(body.activityType)) &&
      (typeof body.driverWorkerId !== "string" || !ID.test(body.driverWorkerId))) {
    return response({ error: "Select a valid registered driver." }, 400);
  }
  for (const field of ["shipmentId", "parcelId", "locationId", "workerId"]) {
    if (!ID.test(String(body[field]))) return response({ error: `A valid ${field} is required.` }, 400);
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
    const locationId = String(body.locationId);
    const workerId = String(body.workerId);
    const locationRef = db.collection("pudoLocations").doc(locationId);
    const workerRef = locationRef.collection("personnel").doc(workerId);
    const driverWorkerId = typeof body.driverWorkerId === "string" ? body.driverWorkerId : "";
    const driverRef = driverWorkerId ? locationRef.collection("personnel").doc(driverWorkerId) : null;
    const partnerRef = db.collection("pudoPartnerAccounts").doc(auth.uid);
    const approvalRef = db.collection("pudoLocationApprovals").doc(locationId);
    const activationRef = db.collection("pudoLocationActivations").doc(locationId);
    const eventId = eventIdFor(auth.uid, String(body.shipmentId), String(body.parcelId), locationId, suppliedKey);
    const eventRef = shipmentRef.collection("events").doc(eventId);
    const now = new Date().toISOString();

    const result = await db.runTransaction(async tx => {
      const reads = await Promise.all([
        tx.get(partnerRef), tx.get(locationRef), tx.get(approvalRef), tx.get(activationRef),
        tx.get(workerRef), tx.get(shipmentRef), tx.get(parcelRef), tx.get(eventRef),
        ...(driverRef ? [tx.get(driverRef)] : []),
        ...((Array.isArray(body.photoEvidenceIds) ? body.photoEvidenceIds : []).map(id =>
          tx.get(root.collection("parcelEvidence").doc(String(id))))),
      ]);
      const [partner, location, approval, activation, worker, shipment, parcel, existing] = reads;
      const driver = driverRef ? reads[8] : null;
      const evidenceStart = driverRef ? 9 : 8;
      const evidenceSnapshots = reads.slice(evidenceStart);
      if (!partner.exists || partner.data()?.accountStatus !== "approved") throw httpError("An Admin-approved PUDO partner account is required.", 403);
      if (!location.exists || location.data()?.partnerUid !== auth.uid) throw httpError("This PUDO location is not owned by your partner account.", 403);
      if (location.data()?.lifecycle !== "active" || approval.data()?.status !== "approved" || activation.data()?.status !== "active") {
        throw httpError("The PUDO location must remain Admin-approved and active.", 409);
      }
      if (!worker.exists || worker.data()?.partnerUid !== auth.uid || worker.data()?.status !== "active") {
        throw httpError("Select an active worker registered at this PUDO location.", 409);
      }
      if (existing.exists) {
        if (existing.data()?.parcelId !== String(body.parcelId) || existing.data()?.eventType !== String(body.activityType)) {
          throw httpError("This idempotency key was already used for a different parcel activity.", 409);
        }
        return { alreadyRecorded: true, eventId };
      }
      if (!shipment.exists || !parcel.exists || parcel.data()?.shipmentId !== String(body.shipmentId)) {
        throw httpError("The selected parcel is not linked to this shipment.", 404);
      }
      const shipmentData = row(shipment.data());
      const originEndpoint = row(shipmentData.origin);
      const destinationEndpoint = row(shipmentData.destination);
      const originId = originEndpoint.type === "pudo" ? originEndpoint.pudoLocationId : originEndpoint.operationalPudoLocationId;
      const destinationId = destinationEndpoint.type === "pudo" ? destinationEndpoint.pudoLocationId : destinationEndpoint.operationalPudoLocationId;
      const isOrigin = originId === locationId;
      const isDestination = destinationId === locationId;
      if (!isOrigin && !isDestination) throw httpError("This PUDO is not an endpoint on the selected shipment.", 403);
      const activityType = String(body.activityType);
      const paidAndConfirmed = shipmentData.status === "Confirmed" &&
        shipmentData.paymentStatus === "successful" && Boolean(shipmentData.bookingConfirmedAt);
      if (!paidAndConfirmed) {
        const prepaymentInspection = evaluatePrepaymentInspection(shipmentData, locationId, activityType);
        if (!prepaymentInspection.eligible || !isOrigin) {
          throw httpError(prepaymentInspection.reason ?? "Only confirmed and paid shipments can enter post-payment parcel handling.", prepaymentInspection.status);
        }
      }
      if (["inspection_recorded", "intake_accepted", "intake_refused", "intake_held", "intake_resolution_recorded", "driver_assigned", "custody_transferred_to_driver"].includes(activityType) && !isOrigin) {
        throw httpError("This activity must be recorded at the origin PUDO.", 403);
      }
      if (activityType === "destination_received" && !isDestination) throw httpError("Destination receipt must be recorded at the booked destination PUDO.", 403);

      const parcelData = row(parcel.data());
      if (activityType !== "worker_assigned" &&
          !isAssignedParcelWorker(parcelData, workerId, locationId)) {
        throw httpError("Assign this registered worker to the parcel before recording their activity.", 409);
      }
      if (activityType === "inspection_recorded" && !isOrigin) throw httpError("Inspection must be recorded at the origin PUDO.", 403);
      
      if (activityType === "inspection_recorded" && parcelData.custodyStatus &&
          !["none", "origin_local_transport"].includes(String(parcelData.custodyStatus))) {
        throw httpError("Initial intake inspection is closed after the parcel enters origin PUDO custody.", 409);
      }
      if (activityType === "inspection_recorded" && parcelData.custodyStatus === "origin_local_transport" && !parcelData.originPudoArrivalAt) {
        throw httpError("Record the assigned collection worker's arrival at the origin PUDO before inspection.", 409);
      }
      if (parcelData.intakeStatus === "refused" && activityType !== "intake_resolution_recorded") {
        throw httpError("This parcel was refused. Record an explicit resolution before continuing intake.", 409);
      }
      if (parcelData.intakeStatus === "held" && activityType !== "intake_resolution_recorded") {
        throw httpError("This parcel has an unresolved intake decision. Record its resolution before continuing intake.", 409);
      }
      if (activityType === "intake_accepted") {
        if (parcelData.custodyStatus === "origin_local_transport" && !parcelData.originPudoArrivalAt) {
          throw httpError("Record the collection worker's arrival at the origin PUDO before accepting intake.", 409);
        }
        const inspection = row(parcelData.intakeInspection);
        if (inspection.result !== "passed" || inspection.contentsMatch !== true || inspection.visibleDamage === true || inspection.condition !== "good" || inspection.packagingCondition !== "intact") {
          throw httpError("A passed physical intake inspection with no unresolved discrepancy is required before accepting intake.", 409);
        }
      }
      if (activityType === "intake_resolution_recorded" && !["held", "refused"].includes(String(parcelData.intakeStatus))) {
        throw httpError("Only a held or refused parcel can have its intake decision resolved.", 409);
      }
      if (["intake_refused", "intake_held"].includes(activityType) &&
          parcelData.custodyStatus && !["none", "origin_local_transport"].includes(String(parcelData.custodyStatus))) {
        throw httpError("A parcel already accepted into PUDO custody cannot be refused or held as a new intake.", 409);
      }
      if (activityType === "custody_transferred_to_driver") {
        if (!driver || !driver.exists || driver.data()?.partnerUid !== auth.uid || driver.data()?.status !== "active" ||
            !["driver", "bike_rider"].includes(String(driver.data()?.role))) {
          throw httpError("The receiving driver must be an active registered driver at the origin PUDO.", 409);
        }
        if (parcelData.assignedDriverWorkerId !== driverWorkerId) throw httpError("Assign this driver to the parcel before recording physical handover.", 409);
      }
      if (activityType === "destination_received" &&
          (parcelData.custodyStatus !== "driver" ||
           !parcelData.assignedDriverWorkerId ||
           parcelData.currentCustodianWorkerId !== parcelData.assignedDriverWorkerId)) {
        throw httpError("The parcel must be in the custody of its assigned driver before destination receipt.", 409);
      }
      if (activityType === "driver_assigned") {
        if (parcelData.custodyStatus !== "origin_pudo") {
          throw httpError("Accept the parcel into origin-PUDO custody before assigning it for dispatch.", 409);
        }
        if (!driver || !driver.exists || driver.data()?.partnerUid !== auth.uid || driver.data()?.status !== "active" ||
            !["driver", "bike_rider"].includes(String(driver.data()?.role))) {
          throw httpError("Select an active registered driver or bike rider for dispatch.", 409);
        }
      }
      if (evidenceSnapshots.length !== (Array.isArray(body.photoEvidenceIds) ? body.photoEvidenceIds.length : 0) ||
          evidenceSnapshots.some(snapshot => !snapshot.exists || snapshot.data()?.partnerUid !== auth.uid ||
            snapshot.data()?.locationId !== locationId || snapshot.data()?.shipmentId !== String(body.shipmentId) ||
            snapshot.data()?.parcelId !== String(body.parcelId) || snapshot.data()?.workerId !== workerId ||
            snapshot.data()?.attachedToEventId)) {
        throw httpError("Every photograph must be uploaded for this parcel by your partner at this PUDO.", 409);
      }

      let custodyStatus = String(parcelData.custodyStatus ?? "none");
      const event: Row = {
        eventId, shipmentId: String(body.shipmentId), parcelId: String(body.parcelId),
        eventType: activityType, actor: { type: "pudo_partner", id: auth.uid },
        performedByWorkerId: workerId, performedByWorkerName: worker.data()?.name ?? null,
        performedByWorkerRole: worker.data()?.role ?? null, locationId, occurredAt: now,
        visibility: shipmentEventVisibility(activityType), photoEvidenceIds: body.photoEvidenceIds ?? [],
      };
      if (activityType === "worker_assigned") {
        tx.update(parcelRef, { assignedWorkerId: workerId, assignedWorkerLocationId: locationId, assignedWorkerAt: now });
        event.assignment = { assignedWorkerId: workerId, assignedWorkerName: worker.data()?.name ?? null, assignedWorkerRole: worker.data()?.role ?? null };
      } else if (activityType === "inspection_recorded") {
        event.measurements = body.measurements;
        event.condition = body.condition;
        event.packagingCondition = body.packagingCondition;
        event.inspectionResult = body.inspectionResult;
        event.contentsMatch = body.contentsMatch === true;
        event.visibleDamage = body.visibleDamage === true;
        event.discrepancy = typeof body.discrepancy === "string" ? body.discrepancy.trim() : null;
        if (!paidAndConfirmed) {
          event.inspectionPhase = "quotation";
          event.summary = "Pre-payment parcel measurements recorded for quotation review.";
          tx.update(parcelRef, {
            actualMeasurements: body.measurements, condition: body.condition,
            packagingCondition: body.packagingCondition, inspectionResult: body.inspectionResult,
            lastInspectedAt: now, lastInspectedByWorkerId: workerId,
          });
        } else {
          event.inspectionPhase = "physical_intake";
          event.summary = "Origin PUDO physical parcel inspection recorded.";
          tx.update(parcelRef, {
            intakeInspection: {
              measurements: body.measurements, condition: body.condition,
              packagingCondition: body.packagingCondition, result: body.inspectionResult,
              contentsMatch: body.contentsMatch === true, visibleDamage: body.visibleDamage === true,
              discrepancy: typeof body.discrepancy === "string" ? body.discrepancy.trim() : null,
              inspectedAt: now, inspectedByWorkerId: workerId, inspectionEventId: eventId,
            },
          });
        }
      } else if (activityType === "intake_accepted") {
        custodyStatus = custodyTransition(activityType, custodyStatus);
        event.summary = "Parcel physically accepted into origin PUDO custody.";
        event.intakeOutcome = "accepted";
        tx.update(parcelRef, { intakeStatus: "accepted", custodyState: custodyStatus, custodyStatus, currentCustodianType: "pudo", currentCustodianLocationId: locationId, currentCustodianWorkerId: workerId, custodyAcceptedAt: now });
      } else if (activityType === "intake_refused" || activityType === "intake_held") {
        event.reason = String(body.reason).trim();
        event.intakeOutcome = activityType === "intake_refused" ? "refused" : "held";
        event.summary = activityType === "intake_refused" ? "Origin PUDO refused parcel intake." : "Origin PUDO placed parcel intake on hold.";
        tx.update(parcelRef, { intakeStatus: event.intakeOutcome, intakeDecisionAt: now, intakeDecisionByWorkerId: workerId });
      } else if (activityType === "intake_resolution_recorded") {
        event.reason = String(body.reason).trim();
        event.intakeOutcome = "resolved";
        event.resolvedFromOutcome = parcelData.intakeStatus;
        event.summary = "The previous origin PUDO intake decision was resolved by registered personnel.";
        tx.update(parcelRef, { intakeStatus: "pending", intakeDecisionResolvedAt: now, intakeDecisionResolvedByWorkerId: workerId });
      } else if (activityType === "driver_assigned") {
        tx.update(parcelRef, { assignedDriverWorkerId: driverWorkerId, assignedDriverLocationId: locationId, driverAssignedAt: now });
        event.assignment = { driverWorkerId, driverName: driver?.data()?.name ?? null, driverRole: driver?.data()?.role ?? null };
      } else if (activityType === "custody_transferred_to_driver") {
        custodyStatus = custodyTransition(activityType, custodyStatus);
        tx.update(parcelRef, { custodyStatus, currentCustodianType: "driver", currentCustodianLocationId: locationId, currentCustodianWorkerId: driverWorkerId, custodyTransferredAt: now });
        event.receivedByWorkerId = driverWorkerId;
        event.receivedByWorkerName = driver?.data()?.name ?? null;
        event.receivedByWorkerRole = driver?.data()?.role ?? null;
        event.receiverAcknowledged = true;
      } else if (activityType === "destination_received") {
        custodyStatus = custodyTransition(activityType, custodyStatus, {
          assignedDriverWorkerId: parcelData.assignedDriverWorkerId,
          currentCustodianWorkerId: parcelData.currentCustodianWorkerId,
        });
        tx.update(parcelRef, { custodyStatus, currentCustodianType: "pudo", currentCustodianLocationId: locationId, currentCustodianWorkerId: workerId, destinationReceivedAt: now });
        event.receivedFromWorkerId = parcelData.currentCustodianWorkerId ?? null;
        event.receivedFromLocationId = parcelData.currentCustodianLocationId ?? null;
        event.receiverAcknowledged = true;
      }
      tx.create(eventRef, event);
      evidenceSnapshots.forEach((snapshot, index) => {
        if (Array.isArray(body.photoEvidenceIds)) {
          tx.update(root.collection("parcelEvidence").doc(String(body.photoEvidenceIds[index])), {
            attachedToEventId: eventId, attachedAt: now,
          });
        }
      });
      return { alreadyRecorded: false, eventId };
    });
    if (!result.alreadyRecorded && result.eventId) {
      try { await processShipmentMilestone({ runtime, shipmentId: String(body.shipmentId), eventId: result.eventId }); }
      catch (deliveryError) { console.error("Shipment intake document/email processing failed:", deliveryError); }
    }
    return response({ success: true, ...result });
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : 503;
    if (status >= 400 && status < 500) return response({ error: error instanceof Error ? error.message : "Invalid parcel activity." }, status);
    console.error("Parcel activity write failed:", error);
    return response({ error: "Unable to record this parcel activity." }, 503);
  }
}
