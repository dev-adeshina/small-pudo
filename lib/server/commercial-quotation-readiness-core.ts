import { createHash } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { resolveCurrentAvailability } from "./pudo-location-operations-store-core.ts";

export type CommercialServiceCode = "standard" | "express" | "scheduled";
export type CommercialEndpointType = "address" | "pudo";
export type CommercialEligibilityOutcome =
  | "pending_verification" | "eligible" | "conditionally_eligible" | "not_eligible" | "revoked";

const SERVICES = new Set<CommercialServiceCode>(["standard", "express", "scheduled"]);
const ENDPOINTS = new Set<CommercialEndpointType>(["address", "pudo"]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;

type CapacityLimit = {
  capabilityId: string;
  maximum: number;
  unit: string;
  basis: "at_a_time" | "per_hour" | "per_day";
};

function configuredLimit(value: unknown, capabilityId: string): CapacityLimit | null {
  if (!Array.isArray(value)) return null;
  const item = value.find((entry) => entry && typeof entry === "object" &&
    !Array.isArray(entry) && (entry as Record<string, unknown>).capabilityId === capabilityId) as
    Record<string, unknown> | undefined;
  if (!item || typeof item.maximum !== "number" || !Number.isFinite(item.maximum) ||
      item.maximum <= 0 || typeof item.unit !== "string" || !item.unit.trim() ||
      !["at_a_time", "per_hour", "per_day"].includes(String(item.basis))) return null;
  return {
    capabilityId,
    maximum: item.maximum,
    unit: item.unit.trim(),
    basis: item.basis as CapacityLimit["basis"],
  };
}

async function read(ref: DocumentReference, transaction?: Transaction) {
  return transaction ? transaction.get(ref) : ref.get();
}

export function createCommercialQuotationReadinessStore({ db, now = () => new Date() }: {
  db: Firestore;
  now?: () => Date;
}) {
  const locations = db.collection("pudoLocations");
  const activations = db.collection("pudoLocationActivations");
  const approvals = db.collection("pudoLocationApprovals");
  const partnerAccounts = db.collection("pudoPartnerAccounts");
  const capabilities = db.collection("pudoLocationCapabilities");
  const operations = db.collection("pudoLocationOperations");

  async function evaluatePudoEndpoint(locationId: string, requiredAction: string, label: string, evaluatedAt: Date, transaction?: Transaction) {
    if (!ID.test(locationId)) {
      return { eligible: false as const, reason: label + " PUDO location ID is invalid." };
    }
    const [location, activation, approval, capability, operation] = await Promise.all([
      read(locations.doc(locationId), transaction),
      read(activations.doc(locationId), transaction),
      read(approvals.doc(locationId), transaction),
      read(capabilities.doc(locationId), transaction),
      read(operations.doc(locationId), transaction),
    ]);
    const locationData = location.data();
    const partnerUid = locationData?.partnerUid;
    const partner = typeof partnerUid === "string" && ID.test(partnerUid)
      ? await read(partnerAccounts.doc(partnerUid), transaction)
      : null;

    if (!location.exists || locationData?.lifecycle !== "active" ||
        !activation.exists || activation.data()?.status !== "active" ||
        !approval.exists || approval.data()?.status !== "approved") {
      return { eligible: false as const, reason: label + " PUDO must be Admin-approved and active." };
    }
    if (!partner?.exists || partner.data()?.accountStatus !== "approved") {
      return { eligible: false as const, reason: label + " PUDO partner account is not approved." };
    }
    const capabilityData = capability.data();
    const enabled = Array.isArray(capabilityData?.capabilities) ? capabilityData.capabilities : [];
    if (!capability.exists || !enabled.includes(requiredAction)) {
      return { eligible: false as const, reason: label + " PUDO does not support the required " + requiredAction.replaceAll("_", " ") + " action." };
    }
    if (!operation.exists) {
      return { eligible: false as const, reason: label + " PUDO availability and capacity have not been configured." };
    }
    const operationData = operation.data()!;
    const capabilityVersion = Number(capabilityData?.version ?? 0);
    if (Number(operationData.capabilityVersion ?? 0) !== capabilityVersion) {
      return { eligible: false as const, reason: label + " PUDO capacity configuration is stale and must be reconfirmed." };
    }
    const availability = resolveCurrentAvailability(operationData.availability, evaluatedAt);
    if (availability !== "open_now") {
      return { eligible: false as const, reason: label + " PUDO is not currently open (" + availability.replaceAll("_", " ") + ")." };
    }
    const capacity = configuredLimit(operationData.capacity, requiredAction);
    if (!capacity) {
      return { eligible: false as const, reason: label + " PUDO has no valid configured capacity limit for " + requiredAction.replaceAll("_", " ") + "." };
    }
    return {
      eligible: true as const,
      locationId,
      requiredAction,
      locationName: typeof locationData.name === "string" ? locationData.name : "PUDO location",
      availability,
      capacity,
      capabilityVersion,
      evidenceReferences: [
        "pudoLocations/" + locationId,
        "pudoPartnerAccounts/" + partnerUid,
        "pudoLocationApprovals/" + locationId,
        "pudoLocationActivations/" + locationId,
        "pudoLocationCapabilities/" + locationId,
        "pudoLocationOperations/" + locationId,
      ],
    };
  }

  return {
    async evaluateEndpoint(locationId: string, requiredAction: string, label = "Operational") {
      if (!["parcel_handover", "custody_acceptance", "walk_in_intake", "parcel_measurement"].includes(requiredAction)) {
        return { eligible: false as const, reason: "The requested PUDO action is unsupported." };
      }
      return evaluatePudoEndpoint(locationId, requiredAction, label, now());
    },

    async evaluateEligibility(input: {
      serviceCode: CommercialServiceCode;
      originType: CommercialEndpointType;
      destinationType: CommercialEndpointType;
      originPudoLocationId?: string;
      destinationPudoLocationId?: string;
    }, transaction?: Transaction) {
      const { serviceCode, originType, destinationType, originPudoLocationId, destinationPudoLocationId } = input;
      if (!SERVICES.has(serviceCode) || !ENDPOINTS.has(originType) || !ENDPOINTS.has(destinationType)) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The requested service or endpoint combination is unsupported." };
      }
      if (originType === "address" || destinationType === "address") {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "Address endpoints require an authoritative address-to-operational-point mapping before eligibility can be evaluated." };
      }
      if (!originPudoLocationId || !destinationPudoLocationId) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The exact origin and destination PUDO location IDs are required." };
      }
      if (originPudoLocationId === destinationPudoLocationId) {
        return { eligible: false as const, outcome: "not_eligible" as const, reason: "Origin and destination must be different PUDO locations." };
      }

      const evaluatedAt = now();
      const [origin, destination] = await Promise.all([
        evaluatePudoEndpoint(originPudoLocationId, "parcel_handover", "Origin", evaluatedAt, transaction),
        evaluatePudoEndpoint(destinationPudoLocationId, "custody_acceptance", "Destination", evaluatedAt, transaction),
      ]);
      if (!origin.eligible || !destination.eligible) {
        const reasons = [!origin.eligible ? origin.reason : null, !destination.eligible ? destination.reason : null].filter(Boolean);
        return { eligible: false as const, outcome: "pending_verification" as const, reason: reasons.join(" ") };
      }
      const evidenceReferences = [...origin.evidenceReferences, ...destination.evidenceReferences];
      const evaluatedAtIso = evaluatedAt.toISOString();
      const validUntil = new Date(evaluatedAt.getTime() + 5 * 60_000).toISOString();
      const recordId = createHash("sha256").update(JSON.stringify({
        serviceCode, origin, destination, evidenceReferences,
      })).digest("hex");
      const capabilityEvidence = [
        { endpoint: "origin", locationId: origin.locationId, capabilityVersion: origin.capabilityVersion, action: origin.requiredAction },
        { endpoint: "destination", locationId: destination.locationId, capabilityVersion: destination.capabilityVersion, action: destination.requiredAction },
      ];
      const operationalEvidence = [
        { endpoint: "origin", locationId: origin.locationId, availability: origin.availability, capacity: origin.capacity },
        { endpoint: "destination", locationId: destination.locationId, availability: destination.availability, capacity: destination.capacity },
      ];
      return {
        eligible: true as const,
        outcome: "eligible" as const,
        recordId,
        evaluatedBy: "pudo-availability-evaluator",
        evaluatedAt: evaluatedAtIso,
        validUntil,
        evidenceReferences,
        serviceCoverageEvidenceReferences: [],
        operatingAvailabilityEvidenceReferences: [
          "pudoLocationOperations/" + origin.locationId,
          "pudoLocationOperations/" + destination.locationId,
        ],
        capacityEvidenceReferences: [
          "pudoLocationOperations/" + origin.locationId,
          "pudoLocationOperations/" + destination.locationId,
        ],
        capabilityEvidence,
        operationalEvidence,
        originRequiredActions: [origin.requiredAction],
        destinationRequiredActions: [destination.requiredAction],
        origin: {
          locationId: origin.locationId, locationName: origin.locationName,
          availability: origin.availability, capacity: origin.capacity,
          capabilityVersion: origin.capabilityVersion,
        },
        destination: {
          locationId: destination.locationId, locationName: destination.locationName,
          availability: destination.availability, capacity: destination.capacity,
          capabilityVersion: destination.capabilityVersion,
        },
        capacityAssessment: "configured_limits_only" as const,
        confirmedAvailableCapacity: false as const,
        reason: "Both exact PUDO locations are Admin-approved, active, currently open and have configured capacity for the required handover actions. Configured limits are not live remaining-capacity reservations.",
      };
    },
  };
}
