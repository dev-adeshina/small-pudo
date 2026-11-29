import type { DocumentData, FieldValue, Firestore } from "firebase-admin/firestore";

export const PUDO_PERSONNEL_ROLES = [
  "bike_rider",
  "driver",
  "parcel_handler",
  "collection_personnel",
  "delivery_personnel",
] as const;

export type PudoPersonnelRole = (typeof PUDO_PERSONNEL_ROLES)[number];

export interface PudoPersonnelInput {
  name: string;
  role: PudoPersonnelRole;
}

function assertId(value: string, label: string) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new TypeError(`A valid ${label} is required.`);
  }
}

function assertText(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new TypeError(`${label} is required and must be at most ${max} characters.`);
  }
}

function validateInput(input: PudoPersonnelInput) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !["name", "role"].includes(key))) {
    throw new TypeError("A valid personnel record is required.");
  }
  assertText(input.name, "Personnel name", 120);
  if (!PUDO_PERSONNEL_ROLES.includes(input.role as PudoPersonnelRole)) {
    throw new TypeError("Select a valid PUDO operational role.");
  }
}

function timestampMillis(value: unknown): number {
  if (value && typeof value === "object" && "toMillis" in value &&
      typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return 0;
}

/**
 * A PUDO partner manages a roster of named workers beneath each location.
 * Roster entries are not Firebase Auth identities and cannot sign in.
 * All operational API actions remain attributable to the partner account.
 */
export function createPudoPersonnelStore({
  db,
  serverTimestamp,
}: {
  db: Firestore;
  serverTimestamp: () => FieldValue;
}) {
  const partners = db.collection("pudoPartnerAccounts");
  const locations = db.collection("pudoLocations");
  const activations = db.collection("pudoLocationActivations");

  function assertPartnerCanManage(partner: { accountStatus?: unknown } | undefined) {
    if (partner?.accountStatus !== "approved") {
      throw new Error("An Admin-approved PUDO partner account is required to manage personnel.");
    }
  }

  function assertLocationActivated(
    location: { partnerUid?: unknown; lifecycle?: unknown } | undefined,
    activation: { status?: unknown } | undefined,
    partnerUid: string,
  ) {
    if (location?.partnerUid !== partnerUid) {
      throw new Error("This PUDO location is not available to your partner account.");
    }
    if (location.lifecycle !== "active" || activation?.status !== "active") {
      throw new Error("Personnel registration and management are available only after this PUDO location has been activated.");
    }
  }

  async function requireOwnedLocation(partnerUid: string, locationId: string) {
    assertId(partnerUid, "partner identity");
    assertId(locationId, "PUDO location ID");
    const [partner, location, activation] = await Promise.all([
      partners.doc(partnerUid).get(),
      locations.doc(locationId).get(),
      activations.doc(locationId).get(),
    ]);
    assertPartnerCanManage(partner.data());
    if (!location.exists) throw new Error("This PUDO location is not available to your partner account.");
    assertLocationActivated(location.data(), activation.data(), partnerUid);
    return locations.doc(locationId);
  }

  async function assertCanManageInTransaction(
    transaction: import("firebase-admin/firestore").Transaction,
    partnerUid: string,
    locationRef: import("firebase-admin/firestore").DocumentReference,
  ) {
    const [partner, location, activation] = await Promise.all([
      transaction.get(partners.doc(partnerUid)),
      transaction.get(locationRef),
      transaction.get(activations.doc(locationRef.id)),
    ]);
    assertPartnerCanManage(partner.data());
    if (!location.exists) throw new Error("This PUDO location is not available to your partner account.");
    assertLocationActivated(location.data(), activation.data(), partnerUid);
  }

  function mapPersonnel(id: string, data: DocumentData) {
    return {
      personnelId: id,
      name: data.name,
      role: data.role,
      status: data.status === "inactive" ? "inactive" as const : "active" as const,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
    };
  }

  return {
    async list(partnerUid: string, locationId: string) {
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      const snapshot = await locationRef.collection("personnel").limit(200).get();
      return snapshot.docs
        .map((doc) => mapPersonnel(doc.id, doc.data()))
        .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
    },

    async create(partnerUid: string, locationId: string, input: PudoPersonnelInput) {
      validateInput(input);
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      const personnelRef = locationRef.collection("personnel").doc();
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        transaction.create(personnelRef, {
          name: input.name.trim(),
          role: input.role.trim(),
          status: "active",
          partnerUid,
          createdBy: partnerUid,
          createdAt: now,
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "pudo_personnel_registered",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          personnelId: personnelRef.id,
          timestamp: now,
        });
      });
      return { personnelId: personnelRef.id, name: input.name.trim(), role: input.role.trim(), status: "active" as const };
    },

    async update(partnerUid: string, locationId: string, personnelId: string, input: PudoPersonnelInput) {
      validateInput(input);
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      assertId(personnelId, "personnel ID");
      const personnelRef = locationRef.collection("personnel").doc(personnelId);
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        const personnel = await transaction.get(personnelRef);
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        if (!personnel.exists || personnel.data()?.partnerUid !== partnerUid) {
          throw new Error("Personnel record not found for this PUDO location.");
        }
        if (personnel.data()?.status !== "active") {
          throw new Error("Inactive personnel records cannot be edited. Register a new record if needed.");
        }
        transaction.update(personnelRef, {
          name: input.name.trim(),
          role: input.role.trim(),
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "pudo_personnel_updated",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          personnelId,
          timestamp: now,
        });
      });
      return { personnelId, name: input.name.trim(), role: input.role.trim(), updated: true as const };
    },

    async deactivate(partnerUid: string, locationId: string, personnelId: string) {
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      assertId(personnelId, "personnel ID");
      const personnelRef = locationRef.collection("personnel").doc(personnelId);
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        const personnel = await transaction.get(personnelRef);
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        if (!personnel.exists || personnel.data()?.partnerUid !== partnerUid) {
          throw new Error("Personnel record not found for this PUDO location.");
        }
        if (personnel.data()?.status === "inactive") return;
        transaction.update(personnelRef, {
          status: "inactive",
          deactivatedBy: partnerUid,
          deactivatedAt: now,
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "pudo_personnel_deactivated",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          personnelId,
          timestamp: now,
        });
      });
      return { personnelId, status: "inactive" as const };
    },
  };
}
