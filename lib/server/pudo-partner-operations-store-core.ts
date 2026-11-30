import type { FieldValue, Firestore } from "firebase-admin/firestore";
import {
  assertLocationId,
  requiredReason,
  validateAvailability,
  validateCapacity,
  type Availability,
  type CapacityLimit,
} from "./pudo-location-operations-store-core.ts";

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
  verification: Record<string, unknown> | undefined,
  capability: Record<string, unknown> | undefined,
  partnerUid: string,
) {
  if (!location || location.partnerUid !== partnerUid) {
    throw new Error("This PUDO location is not available to your partner account.");
  }
  if (location.lifecycle !== "active" || activation?.status !== "active") {
    throw new Error("Availability and capacity management is available only after this PUDO location is activated and operationally active.");
  }
  if (verification?.status !== "approved_to_activate") {
    throw new Error("Operations verification approval is required before configuring availability and capacity.");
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
  const verifications = db.collection("pudoLocationVerifications");
  const capabilities = db.collection("pudoLocationCapabilities");
  const operations = db.collection("pudoLocationOperations");

  async function loadAccess(partnerUid: string, locationId: string) {
    assertPartnerUid(partnerUid);
    assertLocationId(locationId);
    const [partner, location, activation, verification, capability] = await Promise.all([
      partners.doc(partnerUid).get(),
      locations.doc(locationId).get(),
      activations.doc(locationId).get(),
      verifications.doc(locationId).get(),
      capabilities.doc(locationId).get(),
    ]);
    assertApprovedPartner(partner.data());
    assertOperationalLocation(
      location.data(), activation.data(), verification.data(), capability.data(), partnerUid,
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
      const verificationRef = verifications.doc(locationId);
      const capabilityRef = capabilities.doc(locationId);
      const operationRef = operations.doc(locationId);
      const auditRef = locationRef.collection("auditEvents").doc();

      return db.runTransaction(async (transaction) => {
        const [partner, location, activation, verification, capability, current] = await Promise.all([
          transaction.get(partnerRef),
          transaction.get(locationRef),
          transaction.get(activationRef),
          transaction.get(verificationRef),
          transaction.get(capabilityRef),
          transaction.get(operationRef),
        ]);
        assertApprovedPartner(partner.data());
        assertOperationalLocation(
          location.data(), activation.data(), verification.data(), capability.data(), partnerUid,
        );
        const capacity: CapacityLimit[] = validateCapacity(input?.capacity, capability.data()?.capabilities);
        const previous = current.exists ? current.data()! : null;
        const version = Number(previous?.version ?? 0) + 1;
        const capabilityVersion = Number(capability.data()?.version ?? 0);
        const now = serverTimestamp();
        const versionDocument = operationRef.collection("versions").doc(`v${String(version).padStart(6, "0")}`);
        const versionData = {
          locationId, version, capabilityVersion, availability, capacity, reason,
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
        return { locationId, version, availability, capacity };
      });
    },
  };
}
