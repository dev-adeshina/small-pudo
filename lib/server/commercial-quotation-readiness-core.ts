import type { Firestore, Transaction } from "firebase-admin/firestore";

export type CommercialServiceCode = "standard" | "express" | "scheduled";
export type CommercialEndpointType = "address" | "pudo";
export type CommercialEligibilityOutcome =
  | "pending_verification" | "eligible" | "conditionally_eligible" | "not_eligible" | "revoked";
type OperationalEvidenceKind = "service_coverage" | "operating_availability" | "capacity";
const SERVICES = new Set<CommercialServiceCode>(["standard", "express", "scheduled"]);
const ENDPOINTS = new Set<CommercialEndpointType>(["address", "pudo"]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
function keyFor(
  service: CommercialServiceCode,
  origin: CommercialEndpointType,
  destination: CommercialEndpointType,
  originPudoLocationId?: string,
  destinationPudoLocationId?: string,
): string {
  return [service, origin, destination, originPudoLocationId ?? "address", destinationPudoLocationId ?? "address"].join("__");
}

function dateMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date ? date.getTime() : null;
  }
  return null;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return "{" + entries.map(([key, item]) => JSON.stringify(key) + ":" + canonicalJson(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}



export function createCommercialQuotationReadinessStore({ db, now = () => new Date() }: {
  db: Firestore;
  now?: () => Date;
}) {
  const eligibility = db.collection("commercialServiceEndpointEligibility");
  const activations = db.collection("pudoLocationActivations");
  const approvals = db.collection("pudoLocationApprovals");
  const partnerAccounts = db.collection("pudoPartnerAccounts");
  const capabilities = db.collection("pudoLocationCapabilities");
  const locations = db.collection("pudoLocations");
  const operationalEvidence = db.collection("commercialOperationalEvidence");
  const operationalEvidenceReviews = db.collection("commercialOperationalEvidenceReviews");

  async function isActivePudo(locationId: string, transaction?: Transaction): Promise<boolean> {
    if (!ID.test(locationId)) return false;
    const candidateRef = locations.doc(locationId);
    const activationRef = activations.doc(locationId);
    const approvalRef = approvals.doc(locationId);
    const [candidate, activation, approval] = transaction
      ? await Promise.all([transaction.get(candidateRef), transaction.get(activationRef), transaction.get(approvalRef)])
      : await Promise.all([candidateRef.get(), activationRef.get(), approvalRef.get()]);
    const partnerUid = candidate.data()?.partnerUid;
    const partnerRef = typeof partnerUid === "string" ? partnerAccounts.doc(partnerUid) : null;
    const partner = partnerRef ? (transaction ? await transaction.get(partnerRef) : await partnerRef.get()) : null;
    return candidate.exists && candidate.data()?.lifecycle === "active" &&
      activation.exists && activation.data()?.status === "active" &&
      approval.exists && approval.data()?.status === "approved" &&
      Boolean(partner?.exists && partner.data()?.accountStatus === "approved");
  }

  async function loadApprovedOperationalEvidence(reference: string, transaction?: Transaction) {
    const segments = reference.split("/");
    if (segments.length !== 2 || segments[0] !== "commercialOperationalEvidence" || !ID.test(segments[1])) return null;
    const evidenceRef = operationalEvidence.doc(segments[1]);
    const reviewRef = operationalEvidenceReviews.doc(segments[1]);
    const [evidenceSnapshot, reviewSnapshot] = transaction
      ? await Promise.all([transaction.get(evidenceRef), transaction.get(reviewRef)])
      : await Promise.all([evidenceRef.get(), reviewRef.get()]);
    if (!evidenceSnapshot.exists || !reviewSnapshot.exists) return null;
    const evidence = evidenceSnapshot.data()!;
    const review = reviewSnapshot.data()!;
    const evidenceStart = dateMillis(evidence.validFrom);
    const evidenceEnd = dateMillis(evidence.validUntil);
    const reviewEnd = dateMillis(review.validUntil);
    if (review.status !== "approved" || review.decision !== "approve" ||
      review.evidenceId !== segments[1] || typeof review.reviewedBy !== "string" ||
      !review.reviewedBy || review.reviewedBy === evidence.recordedBy ||
      evidenceStart === null || evidenceEnd === null || reviewEnd === null ||
      evidenceStart > now().getTime() || evidenceEnd <= now().getTime() ||
      reviewEnd <= now().getTime() || reviewEnd > evidenceEnd ||
      canonicalJson(review.evidenceSnapshot) !== canonicalJson(evidence)) return null;
    return { evidenceId: segments[1], evidence, review };
  }

  function operationalEvidenceMatches(
    item: { evidence: Record<string, unknown> },
    kind: OperationalEvidenceKind,
    serviceCode: CommercialServiceCode,
    originId: string,
    destinationId: string,
  ): boolean {
    const evidence = item.evidence;
    if (evidence.kind !== kind || evidence.serviceCode !== serviceCode) return false;
    const scope = evidence.scope as Record<string, unknown> | undefined;
    if (!scope) return false;
    if (kind === "service_coverage") {
      if (scope.scopeType === "route") {
        return scope.originOperationalPointRef === originId &&
          scope.destinationOperationalPointRef === destinationId;
      }
      const points = scope.operationalPointRefs;
      return scope.scopeType === "area" && Array.isArray(points) &&
        points.includes(originId) && points.includes(destinationId);
    }
    return scope.locationId === originId || scope.locationId === destinationId;
  }

  return {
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
        const addressRef = eligibility.doc(keyFor(serviceCode, originType, destinationType, originPudoLocationId, destinationPudoLocationId));
        const addressRecord = transaction ? await transaction.get(addressRef) : await addressRef.get();
        const addressData = addressRecord.data();
        if (addressRecord.exists && (
          addressData?.serviceCode !== serviceCode ||
          addressData?.originType !== originType ||
          addressData?.destinationType !== destinationType ||
          addressData?.originPudoLocationId !== originPudoLocationId ||
          addressData?.destinationPudoLocationId !== destinationPudoLocationId
        )) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "The stored address eligibility decision does not match the requested endpoints." };
        }
        if (addressRecord.exists && (addressData?.outcome === "not_eligible" || addressData?.outcome === "revoked")) {
          return { eligible: false as const, outcome: addressData.outcome as CommercialEligibilityOutcome, reason: String(addressData.reason ?? "The service and endpoint combination is unavailable.") };
        }
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "Address endpoint eligibility requires an authoritative address-to-operational-point mapping." };
      }
      if (originType === "pudo" && (!originPudoLocationId || !(await isActivePudo(originPudoLocationId, transaction)))) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The origin PUDO is not active." };
      }
      if (destinationType === "pudo" && (!destinationPudoLocationId || !(await isActivePudo(destinationPudoLocationId, transaction)))) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The destination PUDO is not active." };
      }
      const eligibilityRef = eligibility.doc(keyFor(serviceCode, originType, destinationType, originPudoLocationId, destinationPudoLocationId));
      const record = transaction ? await transaction.get(eligibilityRef) : await eligibilityRef.get();
      if (!record.exists) return { eligible: false as const, outcome: "pending_verification" as const, reason: "No DEC-047 eligibility decision has been recorded." };
      const data = record.data()!;
      if (data.serviceCode !== serviceCode ||
        data.originType !== originType ||
        data.destinationType !== destinationType ||
        data.originPudoLocationId !== originPudoLocationId ||
        data.destinationPudoLocationId !== destinationPudoLocationId) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The stored eligibility decision does not match the requested service and exact endpoints." };
      }
      if (data.outcome === "pending_verification") {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: String(data.reason ?? "The service and endpoint combination remains pending verification.") };
      }
      if (data.outcome === "revoked" || data.outcome === "not_eligible") {
        return { eligible: false as const, outcome: data.outcome as CommercialEligibilityOutcome, reason: String(data.reason ?? "The service and endpoint combination is unavailable.") };
      }
      if (!Array.isArray(data.evidenceReferences) || data.evidenceReferences.length === 0) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The eligibility decision has no attributable evidence references." };
      }
      const evidenceReferences = data.evidenceReferences as string[];
      for (const reference of evidenceReferences) {
        if (typeof reference !== "string" || !(reference.split("/").length >= 2 && reference.split("/").length % 2 === 0 && reference.split("/").every((segment) => ID.test(segment)))) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "An eligibility evidence reference is malformed." };
        }
        const evidenceRef = db.doc(reference);
        const evidenceDocument = transaction ? await transaction.get(evidenceRef) : await evidenceRef.get();
        if (!evidenceDocument.exists) return { eligible: false as const, outcome: "pending_verification" as const, reason: "An eligibility evidence record is no longer available." };
        const evidenceData = evidenceDocument.data()!;
        if (["revoked", "inactive", "expired", "not_approved"].includes(String(evidenceData.status ?? ""))) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "An eligibility evidence record is no longer current." };
        }
        const evidenceExpiry = dateMillis(evidenceData.validUntil ?? evidenceData.expiresAt);
        if (evidenceExpiry !== null && evidenceExpiry <= now().getTime()) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "An eligibility evidence record has expired." };
        }
      }
      const serviceCoverageRefs = Array.isArray(data.serviceCoverageEvidenceReferences) ? data.serviceCoverageEvidenceReferences as string[] : [];
      const availabilityRefs = Array.isArray(data.operatingAvailabilityEvidenceReferences) ? data.operatingAvailabilityEvidenceReferences as string[] : [];
      const capacityRefs = Array.isArray(data.capacityEvidenceReferences) ? data.capacityEvidenceReferences as string[] : [];
      const originActions = Array.isArray(data.originRequiredActions) ? data.originRequiredActions as string[] : [];
      const destinationActions = Array.isArray(data.destinationRequiredActions) ? data.destinationRequiredActions as string[] : [];
      const categorizedRefs = [...serviceCoverageRefs, ...availabilityRefs, ...capacityRefs];
      if (serviceCoverageRefs.length === 0 || availabilityRefs.length === 0 || capacityRefs.length === 0 ||
        categorizedRefs.some((reference) => !evidenceReferences.includes(reference)) ||
        originActions.length === 0 || destinationActions.length === 0) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The eligibility decision is missing current coverage, availability, capacity or endpoint-action evidence." };
      }
      const endpoints = [originPudoLocationId!, destinationPudoLocationId!];
      const categoryDefinitions: Array<{ refs: string[]; kind: OperationalEvidenceKind }> = [
        { refs: serviceCoverageRefs, kind: "service_coverage" },
        { refs: availabilityRefs, kind: "operating_availability" },
        { refs: capacityRefs, kind: "capacity" },
      ];
      const typedOperationalEvidence: Array<Record<string, unknown>> = [];
      for (const category of categoryDefinitions) {
        const loaded = await Promise.all(category.refs.map((reference) => loadApprovedOperationalEvidence(reference, transaction)));
        if (loaded.some((item) => !item)) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "A required typed operational evidence record is missing, unapproved, expired, revoked or changed since review." };
        }
        const typed = loaded as Array<NonNullable<typeof loaded[number]>>;
        if (typed.some((item) => !operationalEvidenceMatches(item, category.kind, serviceCode, endpoints[0], endpoints[1]))) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "A typed operational evidence record does not match the exact service and PUDO endpoint scope." };
        }
        if (category.kind !== "service_coverage" &&
          endpoints.some((endpointId) => !typed.some((item) => item.evidence.scope.locationId === endpointId))) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "Current availability and capacity evidence is required for both exact PUDO endpoints." };
        }
        typedOperationalEvidence.push(...typed.map((item) => ({
          evidenceId: item.evidenceId, kind: item.evidence.kind, serviceCode: item.evidence.serviceCode,
          scope: item.evidence.scope, details: item.evidence.details,
          recordedBy: item.evidence.recordedBy, reviewedBy: item.review.reviewedBy,
          validUntil: item.evidence.validUntil,
        })));
      }
      const capabilityEvidence: Array<Record<string, unknown>> = [];
      for (const endpoint of [
        { locationId: originPudoLocationId, actions: originActions },
        { locationId: destinationPudoLocationId, actions: destinationActions },
      ]) {
        const capabilityId = endpoint.locationId + "__" + serviceCode;
        const capabilityPath = "pudoLocationServiceCapabilities/" + capabilityId;
        if (!evidenceReferences.includes(capabilityPath)) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "The eligibility decision does not reference the exact PUDO service capability record." };
        }
        const capabilityRef = capabilities.doc(capabilityId);
        const activationRef = activations.doc(endpoint.locationId!);
        const verificationRef = verifications.doc(endpoint.locationId!);
        const [capability, activation, verification] = transaction
          ? await Promise.all([
            transaction.get(capabilityRef), transaction.get(activationRef), transaction.get(verificationRef),
          ])
          : await Promise.all([capabilityRef.get(), activationRef.get(), verificationRef.get()]);
        const capabilityData = capability.data();
        const capabilityExpiry = dateMillis(capabilityData?.validUntil);
        if (!evidenceReferences.includes("pudoLocationActivations/" + endpoint.locationId) ||
          !evidenceReferences.includes("pudoLocationVerifications/" + endpoint.locationId) ||
          !activation.exists || activation.data()?.status !== "active" ||
          !verification.exists || verification.data()?.status !== "approved_to_activate" ||
          !capability.exists || !capabilityData || capabilityData.status !== "active" ||
          capabilityData.locationId !== endpoint.locationId ||
          capabilityData.serviceCode !== serviceCode ||
          capabilityExpiry === null || capabilityExpiry <= now().getTime() ||
          !Array.isArray(capabilityData.supportedActions) ||
          endpoint.actions.some((action) => !capabilityData.supportedActions.includes(action))) {
          return { eligible: false as const, outcome: "pending_verification" as const, reason: "A required PUDO activation, physical verification or service capability is missing, expired or does not support the required endpoint actions." };
        }
        capabilityEvidence.push({ capabilityId, ...capabilityData });
      }
      const expiry = dateMillis(data.validUntil);
      if (expiry === null || expiry <= now().getTime()) {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The eligibility decision is missing a current validity end or has expired." };
      }
      if (data.outcome !== "eligible" && data.outcome !== "conditionally_eligible") {
        return { eligible: false as const, outcome: "pending_verification" as const, reason: "The eligibility decision is not usable." };
      }
      const requiredConditions = Array.isArray(data.conditions) ? data.conditions as string[] : [];
      if (data.outcome === "conditionally_eligible" &&
        (requiredConditions.length === 0 ||
          requiredConditions.some((condition) =>
            typeof condition !== "string" ||
            !evidenceReferences.includes(condition) ||
            condition.split("/").length < 2 ||
            condition.split("/").length % 2 !== 0 ||
            !condition.split("/").every((segment) => ID.test(segment))
          ))) {
        return { eligible: false as const, outcome: "conditionally_eligible" as const, reason: "The conditional eligibility record has no valid current evidence references.", conditions: requiredConditions };
      }
      return {
        eligible: true as const,
        outcome: data.outcome as "eligible" | "conditionally_eligible",
        recordId: record.id,
        evidenceReferences,
        serviceCoverageEvidenceReferences: serviceCoverageRefs,
        operatingAvailabilityEvidenceReferences: availabilityRefs,
        capacityEvidenceReferences: capacityRefs,
        originRequiredActions: originActions,
        destinationRequiredActions: destinationActions,
        capabilityEvidence,
        operationalEvidence: typedOperationalEvidence,
        decidedBy: data.decidedBy,
        decidedAt: data.decidedAt,
        validUntil: data.validUntil,
        conditions: requiredConditions,
      };
    }
  };
}
