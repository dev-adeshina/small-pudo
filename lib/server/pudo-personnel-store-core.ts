import type { DocumentData, DocumentReference, FieldValue, Firestore, Transaction } from "firebase-admin/firestore";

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
  phone: string;
  email?: string;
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
      Object.keys(input).some((key) => !["name", "phone", "email", "role"].includes(key))) {
    throw new TypeError("A valid worker profile is required.");
  }
  assertText(input.name, "Worker full name", 120);
  assertText(input.phone, "Worker phone number", 30);
  if (!/^[+]?[0-9\s().-]{7,30}$/.test(input.phone.trim())) {
    throw new TypeError("Enter a valid worker phone number.");
  }
  if (input.email !== undefined && input.email !== "") {
    assertText(input.email, "Worker email", 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
      throw new TypeError("Enter a valid worker email address.");
    }
  }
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

function normalizedInput(input: PudoPersonnelInput) {
  return {
    name: input.name.trim(),
  if (!/^[+]?[0-9\s().-]{7,30}$/.test(input.phone.trim())) {
    email: input.email?.trim().toLowerCase() || null,
    role: input.role,
  };
}

/** Partner-owned worker profiles. Workers are operational records, not Firebase Auth users. */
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
  const approvals = db.collection("pudoLocationApprovals");

  function assertPartnerCanManage(partner: { accountStatus?: unknown } | undefined) {
    if (partner?.accountStatus !== "approved") {
      throw new Error("An Admin-approved PUDO partner account is required to manage workers.");
    }
  }

  function assertLocationActivated(
    location: { partnerUid?: unknown; lifecycle?: unknown } | undefined,
    activation: { status?: unknown } | undefined,
    approval: { status?: unknown } | undefined,
    partnerUid: string,
  ) {
    if (location?.partnerUid !== partnerUid) {
      throw new Error("This PUDO location is not available to your partner account.");
    }
    if (location.lifecycle !== "active" || activation?.status !== "active" || approval?.status !== "approved") {
      throw new Error("Worker registration and management are available only after this PUDO location has been activated.");
    }
  }

  async function requireOwnedLocation(partnerUid: string, locationId: string) {
    assertId(partnerUid, "partner identity");
    assertId(locationId, "PUDO location ID");
    const [partner, location, activation, approval] = await Promise.all([
      partners.doc(partnerUid).get(),
      locations.doc(locationId).get(),
      activations.doc(locationId).get(),
      approvals.doc(locationId).get(),
    ]);
    assertPartnerCanManage(partner.data());
    if (!location.exists) throw new Error("This PUDO location is not available to your partner account.");
    assertLocationActivated(location.data(), activation.data(), approval.data(), partnerUid);
    return locations.doc(locationId);
  }

  async function assertCanManageInTransaction(
    transaction: Transaction,
    partnerUid: string,
    locationRef: DocumentReference,
  ) {
    const [partner, location, activation, approval] = await Promise.all([
      transaction.get(partners.doc(partnerUid)),
      transaction.get(locationRef),
      transaction.get(activations.doc(locationRef.id)),
      transaction.get(approvals.doc(locationRef.id)),
    ]);
    assertPartnerCanManage(partner.data());
    if (!location.exists) throw new Error("This PUDO location is not available to your partner account.");
    assertLocationActivated(location.data(), activation.data(), approval.data(), partnerUid);
  }

  function mapPersonnel(id: string, data: DocumentData) {
    return {
      personnelId: id,
      name: data.name,
      phone: typeof data.phone === "string" ? data.phone : "",
      email: typeof data.email === "string" ? data.email : "",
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
      const profile = normalizedInput(input);
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      const personnelRef = locationRef.collection("personnel").doc();
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        transaction.create(personnelRef, {
          ...profile,
          status: "active",
          partnerUid,
          locationId,
          createdBy: partnerUid,
          createdAt: now,
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "pudo_worker_registered",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          workerId: personnelRef.id,
          timestamp: now,
        });
      });
      return { personnelId: personnelRef.id, ...profile, status: "active" as const };
    },

    async update(partnerUid: string, locationId: string, personnelId: string, input: PudoPersonnelInput) {
      validateInput(input);
      const profile = normalizedInput(input);
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      assertId(personnelId, "worker ID");
      const personnelRef = locationRef.collection("personnel").doc(personnelId);
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        const personnel = await transaction.get(personnelRef);
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        if (!personnel.exists || personnel.data()?.partnerUid !== partnerUid) {
          throw new Error("Worker profile not found for this PUDO location.");
        }
        if (personnel.data()?.status !== "active") {
          throw new Error("Inactive worker profiles cannot be edited. Reactivate the worker first.");
        }
        transaction.update(personnelRef, {
          ...profile,
          locationId,
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "pudo_worker_profile_updated",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          workerId: personnelId,
          timestamp: now,
        });
      });
      return { personnelId, ...profile, updated: true as const };
    },

    async setStatus(partnerUid: string, locationId: string, personnelId: string, status: "active" | "inactive") {
      if (status !== "active" && status !== "inactive") throw new TypeError("Select a valid worker status.");
      const locationRef = await requireOwnedLocation(partnerUid, locationId);
      assertId(personnelId, "worker ID");
      const personnelRef = locationRef.collection("personnel").doc(personnelId);
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (transaction) => {
        const personnel = await transaction.get(personnelRef);
        await assertCanManageInTransaction(transaction, partnerUid, locationRef);
        if (!personnel.exists || personnel.data()?.partnerUid !== partnerUid) {
          throw new Error("Worker profile not found for this PUDO location.");
        }
        if (personnel.data()?.status === status) return;
        transaction.update(personnelRef, {
          status,
          ...(status === "inactive" ? { deactivatedBy: partnerUid, deactivatedAt: now } : { reactivatedBy: partnerUid, reactivatedAt: now }),
          updatedBy: partnerUid,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: status === "inactive" ? "pudo_worker_deactivated" : "pudo_worker_reactivated",
          actorType: "pudo_partner",
          actorUid: partnerUid,
          locationId,
          workerId: personnelId,
          timestamp: now,
        });
      });
      return { personnelId, status };
    },
  };
}
