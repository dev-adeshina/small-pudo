import type { FieldValue, Firestore } from "firebase-admin/firestore";
import {
  assertLocationId,
  requiredReason,
  validateAvailability,
  validateCapacity,
  type Availability,
  type CapacityLimit,
} from "./pudo-location-operations-store-core.ts";

type ServiceFees = {
  collectionFeeNgn: number;
  receivingFeeNgn: number;
  originAddressCollectionFeeNgn: number;
  originDispatchFeeNgn: number;
  destinationProviderCollectionFeeNgn: number;
  destinationAddressDeliveryFeeNgn: number;
};
function validateServiceFees(value: unknown): ServiceFees {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("PUDO service fees are required.");
  const row = value as Record<string, unknown>;
  const fields = [
    "collectionFeeNgn", "receivingFeeNgn", "originAddressCollectionFeeNgn",
    "originDispatchFeeNgn", "destinationProviderCollectionFeeNgn", "destinationAddressDeliveryFeeNgn",
  ] as const;
  if (Object.keys(row).some(key => !fields.includes(key as typeof fields[number]))) {
    throw new TypeError("PUDO service fee configuration contains an unsupported field.");
  }
  const validate = (amount: unknown, label: string, optional = false) => {
    const candidate = amount === undefined && optional ? 0 : amount;
    if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < 0 || candidate > 1_000_000_000) {
      throw new TypeError(`${label} must be a finite NGN amount of zero or more.`);
    }
    return candidate;
  };
  return {
    collectionFeeNgn: validate(row.collectionFeeNgn, "Base origin inspection, collection and acceptance fee"),
    receivingFeeNgn: validate(row.receivingFeeNgn, "Base destination receiving and inspection fee"),
    originAddressCollectionFeeNgn: validate(row.originAddressCollectionFeeNgn, "Optional origin address collection fee", true),
    originDispatchFeeNgn: validate(row.originDispatchFeeNgn, "Optional origin dispatch fee", true),
    destinationProviderCollectionFeeNgn: validate(row.destinationProviderCollectionFeeNgn, "Optional destination provider-station collection fee", true),
    destinationAddressDeliveryFeeNgn: validate(row.destinationAddressDeliveryFeeNgn, "Optional destination address delivery fee", true),
  };
}

function assertPartnerUid(uid: string) {
  if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    throw new TypeError("A valid authenticated PUDO partner identity is required.");
  }
}

function assertApprovedPartner(account: Record<string, unknown> | undefined) {
  if (!account) throw new Error("A registered PUDO partner account is required.");
  if (account.accountStatus !== "approved") {
    throw new Error("An Admin-approved PUDO partner account is required to manage availability and capacity.");
  }
}

function assertOperationalLocation(
  location: Record<string, unknown> | undefined,
  activation: Record<string, unknown> | undefined,
  approval: Record<string, unknown> | undefined,
  capability: Record<string, unknown> | undefined,
  partnerUid: string,
) {
  if (!location || location.partnerUid !== partnerUid) {
    throw new Error("This PUDO location is not available to your partner account.");
  }
  if (location.lifecycle !== "active" || activation?.status !== "active") {
    throw new Error("Availability and capacity management is available only after this PUDO location is activated and operationally active.");
  }
  if (approval?.status !== "approved") {
    throw new Error("Admin PUDO location approval is required before configuring availability and capacity.");
  }
  if (!Array.isArray(capability?.capabilities) || capability.capabilities.length === 0) {
    throw new Error("At least one approved PUDO capability is required before configuring capacity.");
  }
}

export function createPudoPartnerOperationsStore({
  db,
  serverTimestamp,
}: {
  db: Firestore;
  serverTimestamp: () => FieldValue;
}) {
  const partners = db.collection("pudoPartnerAccounts");
  const locations = db.collection("pudoLocations");
  const activations = db.collection("pudoLocationActivations");
  const approvals = db.collection("pudoLocationApprovals");
  const capabilities = db.collection("pudoLocationCapabilities");
  const operations = db.collection("pudoLocationOperations");

  async function loadAccess(partnerUid: string, locationId: string) {
    assertPartnerUid(partnerUid);
    assertLocationId(locationId);
    const [partner, location, activation, approval, capability] = await Promise.all([
      partners.doc(partnerUid).get(),
      locations.doc(locationId).get(),
      activations.doc(locationId).get(),
      approvals.doc(locationId).get(),
      capabilities.doc(locationId).get(),
    ]);
    assertApprovedPartner(partner.data());
    assertOperationalLocation(
      location.data(), activation.data(), approval.data(), capability.data(), partnerUid,
    );
    return { location, activation, capability };
  }

  return {
    async getOperations(partnerUid: string, locationId: string) {
      const access = await loadAccess(partnerUid, locationId);
      const snapshot = await operations.doc(locationId).get();
      const data = snapshot.exists ? snapshot.data()! : null;
      const capabilityVersion = Number(access.capability.data()?.version ?? 0);
      const capacityConfigurationStale = Boolean(snapshot.exists &&
        Number(data?.capabilityVersion ?? 0) !== capabilityVersion);
      const history = snapshot.exists
        ? (await operations.doc(locationId).collection("versions")
          .orderBy("version", "desc").limit(25).get()).docs.map((item) => ({
            versionId: item.id, ...item.data(),
          }))
        : [];
      const location = access.location.data()!;
      return {
        location: {
          locationId,
          name: typeof location.name === "string" ? location.name : "PUDO location",
          address: typeof location.address === "string" ? location.address : "",
          operationalStatus: access.activation.data()?.status ?? "unknown",
        },
        capabilities: access.capability.data()?.capabilities,
        availability: data?.availability ?? null,
        serviceFees: data?.serviceFees ?? null,
        capacity: capacityConfigurationStale ? [] : (data?.capacity ?? []) as CapacityLimit[],
        capacityConfigurationStale,
        version: typeof data?.version === "number" ? data.version : 0,
        configuredAt: data?.configuredAt ?? null,
        reason: data?.reason ?? null,
        history,
      };
    },

    async saveOperations(partnerUid: string, locationId: string, input: {
      availability: unknown; capacity: unknown; reason: unknown;
    }) {
      assertPartnerUid(partnerUid);
      assertLocationId(locationId);
      const availability: Availability = validateAvailability(input?.availability);
      const reason = requiredReason(input?.reason);
      const partnerRef = partners.doc(partnerUid);
      const locationRef = locations.doc(locationId);
      const activationRef = activations.doc(locationId);
      const approvalRef = approvals.doc(locationId);
      const capabilityRef = capabilities.doc(locationId);
      const operationRef = operations.doc(locationId);
      const auditRef = locationRef.collection("auditEvents").doc();

      return db.runTransaction(async (transaction) => {
        const [partner, location, activation, approval, capability, current] = await Promise.all([
          transaction.get(partnerRef),
          transaction.get(locationRef),
          transaction.get(activationRef),
          transaction.get(approvalRef),
          transaction.get(capabilityRef),
          transaction.get(operationRef),
        ]);
        assertApprovedPartner(partner.data());
        assertOperationalLocation(
          location.data(), activation.data(), approval.data(), capability.data(), partnerUid,
        );
        const capacity: CapacityLimit[] = validateCapacity(input?.capacity, capability.data()?.capabilities);
        const previous = current.exists ? current.data()! : null;
        const version = Number(previous?.version ?? 0) + 1;
        const capabilityVersion = Number(capability.data()?.version ?? 0);
        const now = serverTimestamp();
        const versionDocument = operationRef.collection("versions").doc(`v${String(version).padStart(6, "0")}`);
        const versionData = {
          locationId, version, capabilityVersion, availability, capacity, serviceFees: previous?.serviceFees ?? null, reason,
          configuredBy: partnerUid, configuredByType: "pudo_partner", configuredAt: now, schemaVersion: 1,
        };
        transaction.set(operationRef, versionData);
        transaction.create(versionDocument, versionData);
        transaction.create(auditRef, {
          action: "availability_capacity_configured",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          timestamp: now,
          version,
          availabilityStatus: availability.status,
          capacityLimitCount: capacity.length,
          reason,
        });
        return { locationId, version, availability, capacity, serviceFees: previous?.serviceFees ?? null };
      });
    },

    async saveServiceFees(partnerUid: string, locationId: string, input: { serviceFees: unknown; reason: unknown }) {
      assertPartnerUid(partnerUid);
      assertLocationId(locationId);
      const serviceFees = validateServiceFees(input?.serviceFees);
      const reason = requiredReason(input?.reason);
      const partnerRef = partners.doc(partnerUid);
      const locationRef = locations.doc(locationId);
      const activationRef = activations.doc(locationId);
      const approvalRef = approvals.doc(locationId);
      const capabilityRef = capabilities.doc(locationId);
      const operationRef = operations.doc(locationId);
      const auditRef = locationRef.collection("auditEvents").doc();
      return db.runTransaction(async (transaction) => {
        const [partner, location, activation, approval, capability, current] = await Promise.all([
          transaction.get(partnerRef), transaction.get(locationRef), transaction.get(activationRef),
          transaction.get(approvalRef), transaction.get(capabilityRef), transaction.get(operationRef),
        ]);
        assertApprovedPartner(partner.data());
        assertOperationalLocation(location.data(), activation.data(), approval.data(), capability.data(), partnerUid);
        const previous = current.exists ? current.data()! : {};
        const previousFees = previous.serviceFees && typeof previous.serviceFees === "object" ? previous.serviceFees as Record<string, unknown> : {};
        const version = Number(previousFees.version ?? 0) + 1;
        const now = serverTimestamp();
        const feeRecord = {
          ...serviceFees, currency: "NGN", version, reason,
          configuredBy: partnerUid, configuredByType: "pudo_partner", configuredAt: now, schemaVersion: 1,
        };
        const versionDocument = operationRef.collection("serviceFeeVersions").doc(`v${String(version).padStart(6, "0")}`);
        transaction.set(operationRef, { ...previous, locationId, serviceFees: feeRecord });
        transaction.create(versionDocument, { locationId, ...feeRecord });
        transaction.create(auditRef, {
          action: "pudo_service_fees_configured", actorType: "pudo_partner", actorUid: partnerUid,
          locationId, timestamp: now, version, collectionFeeNgn: serviceFees.collectionFeeNgn,
          receivingFeeNgn: serviceFees.receivingFeeNgn, reason,
        });
        return { locationId, serviceFees: { ...serviceFees, currency: "NGN", version, reason } };
      });
    },
  };
}
