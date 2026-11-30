import type { FieldValue, Firestore } from "firebase-admin/firestore";

export const DEFAULT_PUDO_LOCATION_CAPABILITIES = [
  "walk_in_intake",
  "parcel_measurement",
  "custody_acceptance",
  "parcel_handover",
] as const;

interface Dependencies {
  db: Firestore;
  serverTimestamp: () => FieldValue;
}

function assertActor(uid: string): void {
  if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    throw new TypeError("A valid authenticated Admin identity is required.");
  }
}

function assertLocationId(id: string): void {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new TypeError("A valid PUDO location ID is required.");
  }
}

function assertReason(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 1000) {
    throw new TypeError("An approval reason is required (maximum 1000 characters).");
  }
}

export function createAdminPudoLocationApprovalStore({
  db,
  serverTimestamp,
}: Dependencies) {
  const locations = db.collection("pudoLocations");
  const applications = db.collection("pudoPartnerApplications");
  const partners = db.collection("pudoPartnerAccounts");
  const verifications = db.collection("pudoLocationVerifications");
  const activations = db.collection("pudoLocationActivations");
  const capabilities = db.collection("pudoLocationCapabilities");

  return {
    async listPendingLocations(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("List limit must be between 1 and 100.");
      }

      const snapshot = await locations
        .where("lifecycle", "==", "submitted")
        .limit(limit)
        .get();

      return Promise.all(snapshot.docs.map(async (document) => {
        const data = document.data();
        const partnerUid = typeof data.partnerUid === "string" ? data.partnerUid : "";
        const [application, partner] = await Promise.all([
          applications.doc(document.id).get(),
          partnerUid ? partners.doc(partnerUid).get() : Promise.resolve(null),
        ]);
        const account = partner?.data();
        const applicationData = application.data();
        const geo = data.geo && typeof data.geo === "object"
          ? data.geo as Record<string, unknown>
          : {};

        return {
          locationId: document.id,
          name: typeof data.name === "string" ? data.name : "Unnamed PUDO location",
          address: typeof data.address === "string" ? data.address : "",
          registrationNote: typeof data.registrationNote === "string" ? data.registrationNote : "",
          partnerUid,
          partnerBusinessName: typeof data.partnerBusinessName === "string"
            ? data.partnerBusinessName
            : typeof account?.businessName === "string" ? account.businessName : "",
          partnerAccountStatus: typeof account?.accountStatus === "string"
            ? account.accountStatus : "unknown",
          applicationStatus: typeof applicationData?.status === "string"
            ? applicationData.status : "not_recorded",
          submittedAt: data.submittedAt ?? null,
          latitude: typeof geo.latitude === "number" ? geo.latitude : null,
          longitude: typeof geo.longitude === "number" ? geo.longitude : null,
          captureMethod: typeof geo.captureMethod === "string" ? geo.captureMethod : null,
        };
      }));
    },

    async approveLocation(actorUid: string, locationId: string, reasonValue: unknown) {
      assertActor(actorUid);
      assertLocationId(locationId);
      assertReason(reasonValue);
      const reason = reasonValue.trim();

      const locationRef = locations.doc(locationId);
      const applicationRef = applications.doc(locationId);
      const verificationRef = verifications.doc(locationId);
      const activationRef = activations.doc(locationId);
      const capabilityRef = capabilities.doc(locationId);
      const auditRef = locationRef.collection("auditEvents").doc();

      return db.runTransaction(async (transaction) => {
        const [location, application, verification, activation, capability] =
          await Promise.all([
            transaction.get(locationRef),
            transaction.get(applicationRef),
            transaction.get(verificationRef),
            transaction.get(activationRef),
            transaction.get(capabilityRef),
          ]);

        if (!location.exists) throw new Error("PUDO location not found.");
        const locationData = location.data()!;
        if (locationData.lifecycle !== "submitted") {
          throw new Error("Only submitted PUDO locations can be approved.");
        }

        const partnerUid = typeof locationData.partnerUid === "string"
          ? locationData.partnerUid
          : "";
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(partnerUid)) {
          throw new Error("This PUDO location has no valid partner owner.");
        }
        const partnerRef = partners.doc(partnerUid);
        const partner = await transaction.get(partnerRef);
        if (!partner.exists) throw new Error("The owning PUDO partner account was not found.");
        if (partner.data()?.accountStatus !== "approved") {
          throw new Error("The partner account must be Admin-approved before its location can be approved and activated.");
        }
        if (!application.exists || application.data()?.partnerUid !== partnerUid) {
          throw new Error("The matching PUDO partner application could not be verified.");
        }
        if (activation.exists) {
          throw new Error("An activation record already exists for this PUDO location.");
        }

        const previousCapabilities = Array.isArray(capability.data()?.capabilities)
          ? capability.data()!.capabilities.filter((item: unknown): item is string => typeof item === "string")
          : [];
        const capabilityVersion = Number(capability.data()?.version ?? 0) + 1;
        const now = serverTimestamp();
        const defaultCapabilities = [...DEFAULT_PUDO_LOCATION_CAPABILITIES];

        transaction.set(verificationRef, {
          locationId,
          status: "approved_to_activate",
          approvalType: "admin_location_approval",
          decisionType: "admin_location_approval",
          reason,
          actorUid,
          reviewedBy: actorUid,
          reviewedAt: now,
          createdAt: verification.exists ? verification.data()?.createdAt ?? now : now,
          updatedAt: now,
          schemaVersion: 1,
        }, { merge: true });

        transaction.set(activationRef, {
          locationId,
          status: "active",
          activationType: "admin_location_approval",
          activatedBy: actorUid,
          activatedAt: now,
          statusChangedBy: actorUid,
          statusChangedAt: now,
          statusReason: reason,
          verificationStatus: "approved_to_activate",
          schemaVersion: 1,
        });

        const capabilityVersionRef = capabilityRef.collection("versions")
          .doc(`v${String(capabilityVersion).padStart(6, "0")}`);
        const capabilityVersionData = {
          locationId,
          version: capabilityVersion,
          capabilities: defaultCapabilities,
          previousCapabilities,
          reason: "Standard default capabilities granted automatically on Admin location approval.",
          configuredBy: actorUid,
          configuredAt: now,
          configurationSource: "admin_location_approval",
          schemaVersion: 1,
        };
        transaction.set(capabilityRef, {
          locationId,
          version: capabilityVersion,
          capabilities: defaultCapabilities,
          reason: capabilityVersionData.reason,
          configuredBy: actorUid,
          configuredAt: now,
          configurationSource: "admin_location_approval",
          schemaVersion: 1,
        });
        transaction.create(capabilityVersionRef, capabilityVersionData);

        transaction.update(locationRef, {
          lifecycle: "active",
          approvalStatus: "approved",
          approvedBy: actorUid,
          approvedAt: now,
          approvalReason: reason,
          activatedBy: actorUid,
          activatedAt: now,
          updatedBy: actorUid,
          updatedAt: now,
        });
        transaction.update(applicationRef, {
          status: "approved",
          reviewedBy: actorUid,
          reviewedAt: now,
          reviewReason: reason,
          updatedAt: now,
        });
        transaction.create(auditRef, {
          action: "admin_location_approved_activated",
          locationId,
          actorUid,
          actorType: "admin",
          timestamp: now,
          reason,
          previousLifecycle: locationData.lifecycle,
          lifecycle: "active",
          activationStatus: "active",
          capabilities: defaultCapabilities,
          capabilityVersion,
          previousCapabilities,
        });

        return {
          locationId,
          lifecycle: "active" as const,
          approvalStatus: "approved" as const,
          activationStatus: "active" as const,
          capabilities: defaultCapabilities,
          capabilityVersion,
          partnerAccountStatus: partner.data()?.accountStatus ?? "unknown",
        };
      });
    },
  };
}
