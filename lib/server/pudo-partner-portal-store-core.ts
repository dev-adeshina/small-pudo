import type { FieldValue, Firestore } from "firebase-admin/firestore";
import { normalizeNigerianState, normalizePudoCity } from "@/lib/geo/nigeria-location";

export interface PudoPartnerProfileInput {
  businessName: string;
  contactName: string;
  phone: string;
}

export interface PudoPartnerIdentityProfileInput {
  legalName: string;
  nin: string;
  selfiePublicId: string;
}

export interface PudoPartnerApplicationInput {
  locationName: string;
  address: string;
  state: string;
  city: string;
  registrationNote?: string;
  latitude: number;
  longitude: number;
  captureMethod: "device" | "manual";
  accuracyMeters?: number;
}

function assertUid(uid: string) {
  if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    throw new TypeError("A valid partner identity is required.");
  }
}

function assertText(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new TypeError(`${label} is required and must be at most ${max} characters.`);
  }
}

function validateProfile(input: PudoPartnerProfileInput) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !["businessName", "contactName", "phone"].includes(key))) {
    throw new TypeError("A valid partner business profile is required.");
  }
  assertText(input.businessName, "Business name", 160);
  assertText(input.contactName, "Contact name", 120);
  assertText(input.phone, "Phone number", 25);
  if (!/^[+\d\s().-]+$/.test(input.phone.trim()) ||
      input.phone.replace(/\D/g, "").length < 7) {
    throw new TypeError("Please enter a valid phone number.");
  }
}

function validateApplication(input: PudoPartnerApplicationInput) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => ![
        "locationName", "address", "state", "city", "registrationNote", "latitude",
        "longitude", "captureMethod", "accuracyMeters",
      ].includes(key))) {
    throw new TypeError("A valid PUDO location application is required.");
  }
  assertText(input.locationName, "Location name", 160);
  assertText(input.address, "Physical address", 1000);
  if (!normalizeNigerianState(input.state)) throw new TypeError("Select a valid Nigerian state.");
  if (!normalizePudoCity(input.city)) throw new TypeError("Enter the city or area where this PUDO is located.");
  if (input.registrationNote !== undefined &&
      (typeof input.registrationNote !== "string" || input.registrationNote.length > 1000)) {
    throw new TypeError("Application notes must be at most 1000 characters.");
  }
  if (typeof input.latitude !== "number" || !Number.isFinite(input.latitude) ||
      input.latitude < -90 || input.latitude > 90 ||
      typeof input.longitude !== "number" || !Number.isFinite(input.longitude) ||
      input.longitude < -180 || input.longitude > 180) {
    throw new TypeError("Valid latitude and longitude are required.");
  }
  if (input.captureMethod !== "device" && input.captureMethod !== "manual") {
    throw new TypeError("Coordinate capture method must be device or manual.");
  }
  if (input.accuracyMeters !== undefined &&
      (input.captureMethod !== "device" || typeof input.accuracyMeters !== "number" ||
       !Number.isFinite(input.accuracyMeters) || input.accuracyMeters < 0)) {
    throw new TypeError("Device accuracy must be a non-negative number.");
  }
}

export function createPudoPartnerPortalStore({
  db,
  serverTimestamp,
}: {
  db: Firestore;
  serverTimestamp: () => FieldValue;
}) {
  const partners = db.collection("pudoPartnerAccounts");
  const applications = db.collection("pudoPartnerApplications");
  const locations = db.collection("pudoLocations");
  const verifications = db.collection("pudoLocationVerifications");
  const approvals = db.collection("pudoLocationApprovals");
  const activations = db.collection("pudoLocationActivations");

  async function requirePartner(uid: string) {
    assertUid(uid);
    const snapshot = await partners.doc(uid).get();
    const account = snapshot.data();
    if (!snapshot.exists || !account) throw new Error("A registered PUDO partner account is required.");
    if (account.accountStatus === "suspended") throw new Error("Your PUDO partner account is suspended. Contact VeriLyft Admin.");
    if (account.accountStatus === "revoked") throw new Error("Your PUDO partner account approval has been revoked.");
    return account;
  }

  async function requireApprovedPartner(uid: string) {
    const account = await requirePartner(uid);
    if (account.accountStatus !== "approved") throw new Error("Your PUDO partner account is pending Admin approval. You cannot proceed with PUDO onboarding until it is approved.");
    return account;
  }

  return {
    async registerPartner(uid: string, email: string, input: PudoPartnerProfileInput) {
      assertUid(uid);
      validateProfile(input);
      assertText(email, "Email address", 254);
      const ref = partners.doc(uid);
      const now = serverTimestamp();
      await db.runTransaction(async (tx) => {
        const existing = await tx.get(ref);
        if (existing.exists) {
          throw new Error("A PUDO partner account already exists for this sign-in.");
        }
        tx.create(ref, {
          uid,
          email: email.trim().toLowerCase(),
          businessName: input.businessName.trim(),
          contactName: input.contactName.trim(),
          phone: input.phone.trim(),
          profileCompletionStatus: "incomplete",
          identityVerificationStatus: "not_started",
          accountStatus: "pending",
          reportStatus: "clear",
          createdAt: now,
          updatedAt: now,
        });
      });
      return { uid, businessName: input.businessName.trim(), accountStatus: "pending" as const };
    },

    async getPartner(uid: string) {
      const profile = await requirePartner(uid);
      return {
        uid,
        email: profile.email,
        businessName: profile.businessName,
        contactName: profile.contactName,
        phone: profile.phone,
        legalName: profile.legalName ?? "",
        ninMasked: typeof profile.ninLast4 === "string" ? `•••••••${profile.ninLast4}` : "",
        selfieSubmitted: typeof profile.selfiePublicId === "string" && profile.selfiePublicId.length > 0,
        profileCompletionStatus: profile.profileCompletionStatus === "complete" ? "complete" : "incomplete",
        identitySubmissionStatus: profile.identitySubmissionStatus ?? "not_submitted",
        identityVerificationStatus: profile.identityVerificationStatus ?? "not_started",
        accountStatus: ["approved", "suspended", "revoked"].includes(String(profile.accountStatus)) ? profile.accountStatus : "pending",
        reportStatus: profile.reportStatus === "flagged" ? "flagged" : "clear",
      };
    },

    async completePartnerProfile(uid: string, input: PudoPartnerIdentityProfileInput) {
      assertUid(uid);
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).some((key) => !["legalName", "nin", "selfiePublicId"].includes(key))) {
        throw new TypeError("A valid identity profile is required.");
      }
      assertText(input.legalName, "Legal name", 160);
      const nin = typeof input.nin === "string" ? input.nin.replace(/\s/g, "") : "";
      if (!/^\d{11}$/.test(nin)) throw new TypeError("NIN must contain exactly 11 digits.");
      const expectedPrefix = `pudo-partner-identity/${uid}/`;
      if (typeof input.selfiePublicId !== "string" ||
          !input.selfiePublicId.startsWith(expectedPrefix) ||
          !/^[A-Za-z0-9_-]{36}$/.test(input.selfiePublicId.slice(expectedPrefix.length))) {
        throw new TypeError("Upload a valid partner selfie before completing your profile.");
      }

      const ref = partners.doc(uid);
      const now = serverTimestamp();
      await db.runTransaction(async (tx) => {
        const account = await tx.get(ref);
        if (!account.exists || ["suspended", "revoked"].includes(String(account.data()?.accountStatus))) {
          throw new Error("A registered PUDO partner account is required.");
        }
        tx.update(ref, {
          legalName: input.legalName.trim(),
          nin,
          ninLast4: nin.slice(-4),
          selfiePublicId: input.selfiePublicId,
          profileCompletionStatus: "complete",
          identitySubmissionStatus: "submitted",
          identityVerificationStatus: "not_started",
          profileCompletedAt: now,
          updatedAt: now,
        });
      });
      return {
        profileCompletionStatus: "complete" as const,
        identitySubmissionStatus: "submitted" as const,
        identityVerificationStatus: "not_started" as const,
        ninMasked: `•••••••${nin.slice(-4)}`,
        selfieSubmitted: true,
      };
    },

    async createApplication(uid: string, input: PudoPartnerApplicationInput) {
      validateApplication(input);
      const profile = await requireApprovedPartner(uid);
      const locationRef = locations.doc();
      const applicationRef = applications.doc(locationRef.id);
      const auditRef = locationRef.collection("auditEvents").doc();
      const now = serverTimestamp();

      await db.runTransaction(async (tx) => {
        const account = await tx.get(partners.doc(uid));
        if (!account.exists || account.data()?.accountStatus !== "approved") {
          throw new Error("Your PUDO partner account must be approved by Admin before registering a PUDO location.");
        }
        tx.create(locationRef, {
          name: input.locationName.trim(),
          partnerBusinessName: profile.businessName,
          address: input.address.trim(),
          state: normalizeNigerianState(input.state),
          city: normalizePudoCity(input.city),
          registrationNote: input.registrationNote?.trim() ?? "",
          geo: {
            latitude: input.latitude,
            longitude: input.longitude,
            captureMethod: input.captureMethod,
            capturedAt: now,
            capturedBy: uid,
            ...(input.accuracyMeters !== undefined ? { accuracyMeters: input.accuracyMeters } : {}),
          },
          lifecycle: "submitted",
          partnerUid: uid,
          submittedBy: uid,
          submittedAt: now,
          createdBy: uid,
          createdAt: now,
          updatedBy: uid,
          updatedAt: now,
        });
        tx.create(applicationRef, {
          locationId: locationRef.id,
          partnerUid: uid,
          businessName: profile.businessName,
          contactName: profile.contactName,
          email: profile.email,
          phone: profile.phone,
          status: "submitted",
          createdAt: now,
          updatedAt: now,
        });
        tx.create(auditRef, {
          action: "partner_application_submitted",
          actorUid: uid,
          locationId: locationRef.id,
          timestamp: now,
        });
      });
      return { locationId: locationRef.id, status: "submitted" as const };
    },

    async listApplications(uid: string) {
      await requirePartner(uid);
      // Keep this on the partner ownership filter only; sort the bounded
      // result set in memory so the portal does not depend on a new index.
      const snapshot = await applications.where("partnerUid", "==", uid).limit(100).get();
      const rows = await Promise.all(snapshot.docs.map(async (doc) => {
        const data = doc.data();
        const [approval, verification, location, activation] = await Promise.all([
          approvals.doc(doc.id).get(),
          verifications.doc(doc.id).get(),
          locations.doc(doc.id).get(),
          activations.doc(doc.id).get(),
        ]);
        const approvalData = approval.exists ? approval.data()! : null;
        const verificationData = verification.exists ? verification.data()! : null;
        const locationData = location.exists ? location.data()! : null;
        const activationData = activation.exists ? activation.data()! : null;
        return {
          locationId: doc.id,
          locationName: locationData?.name ?? "",
          businessName: data.businessName,
          status: approvalData?.status ?? verificationData?.status ?? data.status ?? "submitted",
          lifecycle: locationData?.lifecycle ?? "submitted",
          operationalStatus: activationData?.status ?? "not_activated",
          decisionReason: verificationData?.status === "clarification_required"
            ? verificationData.decisionReason ?? ""
            : "",
          createdAt: data.createdAt,
          updatedAt: approvalData?.updatedAt ?? verificationData?.updatedAt ?? activationData?.updatedAt ?? data.updatedAt,
        };
      }));
      const timestamp = (value: unknown): number => {
        if (value && typeof value === "object" && "toMillis" in value &&
            typeof value.toMillis === "function") return value.toMillis();
        if (value instanceof Date) return value.getTime();
        const parsed = Date.parse(String(value ?? ""));
        return Number.isFinite(parsed) ? parsed : 0;
      };
      return rows.sort((left, right) => timestamp(right.createdAt) - timestamp(left.createdAt));
    },

    async getApplication(uid: string, locationId: string) {
      await requirePartner(uid);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(locationId)) throw new TypeError("A valid application ID is required.");
      const [application, location, approval, verification] = await Promise.all([
        applications.doc(locationId).get(),
        locations.doc(locationId).get(),
        approvals.doc(locationId).get(),
        verifications.doc(locationId).get(),
      ]);
      if (!application.exists || application.data()?.partnerUid !== uid || !location.exists ||
          location.data()?.partnerUid !== uid) {
        return null;
      }
      const approvalData = approval.exists ? approval.data()! : null;
      const verificationData = verification.exists ? verification.data()! : null;
      const responses = await applications.doc(locationId).collection("partnerResponses")
        .orderBy("createdAt", "asc").get();
      return {
        locationId,
        application: application.data(),
        location: {
          name: location.data()?.name ?? "",
          address: location.data()?.address ?? "",
          state: location.data()?.state ?? "",
          city: location.data()?.city ?? "",
          registrationNote: location.data()?.registrationNote ?? "",
          geo: location.data()?.geo ?? null,
        },
        status: approvalData?.status ?? verificationData?.status ?? application.data()?.status ?? "submitted",
        decisionReason: verificationData?.status === "clarification_required"
          ? verificationData.decisionReason ?? ""
          : "",
        responses: responses.docs.map((doc) => ({ responseId: doc.id, ...doc.data() })),
      };
    },

    async submitClarificationResponse(uid: string, locationId: string, message: string) {
      await requirePartner(uid);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(locationId)) throw new TypeError("A valid application ID is required.");
      assertText(message, "Response", 3000);
      const applicationRef = applications.doc(locationId);
      const verificationRef = verifications.doc(locationId);
      const responseRef = applicationRef.collection("partnerResponses").doc();
      const eventRef = locations.doc(locationId).collection("auditEvents").doc();
      const now = serverTimestamp();
      await db.runTransaction(async (tx) => {
        const [application, verification, location] = await Promise.all([
          tx.get(applicationRef), tx.get(verificationRef), tx.get(locations.doc(locationId)),
        ]);
        if (!application.exists || application.data()?.partnerUid !== uid ||
            !location.exists || location.data()?.partnerUid !== uid) {
          throw new Error("PUDO application not found.");
        }
        if (!verification.exists || verification.data()?.status !== "clarification_required") {
          throw new Error("A partner response is only available when clarification has been requested.");
        }
        tx.create(responseRef, {
          partnerUid: uid,
          message: message.trim(),
          createdAt: now,
        });
        tx.update(applicationRef, { lastPartnerResponseAt: now, updatedAt: now });
        tx.create(eventRef, {
          action: "partner_clarification_response_submitted",
          actorUid: uid,
          locationId,
          responseId: responseRef.id,
          timestamp: now,
        });
      });
      return { responseId: responseRef.id, submitted: true as const };
    },
  };
}
