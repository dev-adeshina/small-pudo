import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function timestamp(value: unknown): string | null {
  if (value && typeof value === "object" && "toDate" in value &&
      typeof value.toDate === "function") {
    const date = (value.toDate as () => Date)();
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

function safeRecord(data: Record<string, unknown> | undefined) {
  if (!data) return null;
  return {
    status: typeof data.status === "string" ? data.status : "not_recorded",
    reason: typeof data.reason === "string" ? data.reason :
      typeof data.decisionReason === "string" ? data.decisionReason :
      typeof data.statusReason === "string" ? data.statusReason : "",
    actorUid: typeof data.actorUid === "string" ? data.actorUid :
      typeof data.reviewedBy === "string" ? data.reviewedBy :
      typeof data.approvedBy === "string" ? data.approvedBy :
      typeof data.activatedBy === "string" ? data.activatedBy : null,
    createdAt: timestamp(data.createdAt ?? data.submittedAt),
    updatedAt: timestamp(data.updatedAt),
    validUntil: timestamp(data.validUntil),
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ partnerUid: string }> },
) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;
  const { partnerUid } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(partnerUid)) {
    return NextResponse.json({ error: "A valid partner account is required." }, { status: 400 });
  }

  try {
    const partnerRef = adminDb.collection("pudoPartnerAccounts").doc(partnerUid);
    const partnerSnapshot = await partnerRef.get();
    if (!partnerSnapshot.exists) {
      return NextResponse.json({ error: "PUDO partner account not found." }, { status: 404 });
    }
    const account = partnerSnapshot.data()!;
    const [locationSnapshot, applicationSnapshot, actionSnapshot, reportSnapshot] = await Promise.all([
      adminDb.collection("pudoLocations").where("partnerUid", "==", partnerUid).limit(100).get(),
      adminDb.collection("pudoPartnerApplications").where("partnerUid", "==", partnerUid).limit(100).get(),
      adminDb.collection("pudoPartnerAccountAuditEvents").where("partnerUid", "==", partnerUid).limit(100).get(),
      adminDb.collection("pudoPartnerAccountReports").where("partnerUid", "==", partnerUid).limit(100).get(),
    ]);

    const applications = new Map(applicationSnapshot.docs.map((doc) => [doc.id, doc.data()]));
    const locations = await Promise.all(locationSnapshot.docs.map(async (document) => {
      const [approval, verification, activation, capability, operations, audit] = await Promise.all([
        adminDb.collection("pudoLocationApprovals").doc(document.id).get(),
        adminDb.collection("pudoLocationVerifications").doc(document.id).get(),
        adminDb.collection("pudoLocationActivations").doc(document.id).get(),
        adminDb.collection("pudoLocationCapabilities").doc(document.id).get(),
        adminDb.collection("pudoLocationOperations").doc(document.id).get(),
        adminDb.collection("pudoLocations").doc(document.id).collection("auditEvents").limit(50).get(),
      ]);
      const data = document.data();
      const geo = data.geo && typeof data.geo === "object" ? data.geo as Record<string, unknown> : null;
      const approvalData = approval.exists ? approval.data() : undefined;
      const verificationData = verification.exists ? verification.data() : undefined;
      const activationData = activation.exists ? activation.data() : undefined;
      const capabilityData = capability.exists ? capability.data() : undefined;
      const operationData = operations.exists ? operations.data() : undefined;
      return {
        locationId: document.id,
        name: typeof data.name === "string" ? data.name : "",
        partnerBusinessName: typeof data.partnerBusinessName === "string" ? data.partnerBusinessName : "",
        address: typeof data.address === "string" ? data.address : "",
        registrationNote: typeof data.registrationNote === "string" ? data.registrationNote : "",
        lifecycle: typeof data.lifecycle === "string" ? data.lifecycle : "unknown",
        createdAt: timestamp(data.createdAt),
        submittedAt: timestamp(data.submittedAt),
        updatedAt: timestamp(data.updatedAt),
        geo: geo ? {
          latitude: typeof geo.latitude === "number" ? geo.latitude : null,
          longitude: typeof geo.longitude === "number" ? geo.longitude : null,
          captureMethod: typeof geo.captureMethod === "string" ? geo.captureMethod : null,
          accuracyMeters: typeof geo.accuracyMeters === "number" ? geo.accuracyMeters : null,
        } : null,
        application: applications.has(document.id) ? {
          status: typeof applications.get(document.id)?.status === "string" ? applications.get(document.id)!.status : "submitted",
          createdAt: timestamp(applications.get(document.id)?.createdAt),
          updatedAt: timestamp(applications.get(document.id)?.updatedAt),
        } : null,
        approval: safeRecord(approvalData),
        verification: safeRecord(verificationData),
        activation: safeRecord(activationData),
        capabilities: Array.isArray(capabilityData?.capabilities) ? capabilityData.capabilities.filter((item): item is string => typeof item === "string") : [],
        capabilityVersion: typeof capabilityData?.version === "number" ? capabilityData.version : null,
        operations: operationData ? {
          availability: operationData.availability ?? null,
          capacity: Array.isArray(operationData.capacity) ? operationData.capacity : [],
          version: typeof operationData.version === "number" ? operationData.version : null,
          capabilityVersion: typeof operationData.capabilityVersion === "number" ? operationData.capabilityVersion : null,
        } : null,
        auditHistory: audit.docs.map((event) => {
          const entry = event.data();
          return {
            id: event.id,
            action: typeof entry.action === "string" ? entry.action : "event",
            actorUid: typeof entry.actorUid === "string" ? entry.actorUid : null,
            reason: typeof entry.reason === "string" ? entry.reason : "",
            timestamp: timestamp(entry.timestamp ?? entry.createdAt),
          };
        }),
      };
    }));

    const historyEntries = [
      ...actionSnapshot.docs.map((doc) => ({
        id: doc.id,
        type: "account_action",
        data: doc.data() as Record<string, unknown>,
      })),
      ...reportSnapshot.docs.map((doc) => ({
        id: doc.id,
        type: "report",
        data: doc.data() as Record<string, unknown>,
      })),
    ];
    const history = historyEntries.map(({ id, type, data }) => ({
      id,
      type,
      action: typeof data.action === "string" ? data.action : type,
      previousStatus: typeof data.previousStatus === "string" ? data.previousStatus : null,
      newStatus: typeof data.newStatus === "string" ? data.newStatus : null,
      reason: typeof data.reason === "string" ? data.reason : "",
      actorUid: typeof data.actorUid === "string" ? data.actorUid : null,
      createdAt: timestamp(data.createdAt),
    }));

    const ninLast4 = typeof account.ninLast4 === "string" && /^\d{4}$/.test(account.ninLast4)
      ? account.ninLast4 : null;
    return NextResponse.json({
      partner: {
        uid: partnerUid,
        businessName: typeof account.businessName === "string" ? account.businessName : "",
        contactName: typeof account.contactName === "string" ? account.contactName : "",
        email: typeof account.email === "string" ? account.email : "",
        phone: typeof account.phone === "string" ? account.phone : "",
        legalName: typeof account.legalName === "string" ? account.legalName : "",
        ninMasked: ninLast4 ? `•••••••${ninLast4}` : null,
        selfieSubmitted: typeof account.selfiePublicId === "string" &&
          account.selfiePublicId.startsWith(`pudo-partner-identity/${partnerUid}/`),
        profileCompletionStatus: account.profileCompletionStatus === "complete" ? "complete" : "incomplete",
        identitySubmissionStatus: account.identitySubmissionStatus === "submitted" ? "submitted" : "not_submitted",
        identityVerificationStatus: typeof account.identityVerificationStatus === "string" ? account.identityVerificationStatus : "not_started",
        accountStatus: ["approved", "suspended", "revoked"].includes(String(account.accountStatus)) ? account.accountStatus : "pending",
        reportStatus: account.reportStatus === "flagged" ? "flagged" : "clear",
        accountStatusReason: typeof account.accountStatusReason === "string" ? account.accountStatusReason : "",
        createdAt: timestamp(account.createdAt),
        updatedAt: timestamp(account.updatedAt),
        profileCompletedAt: timestamp(account.profileCompletedAt),
      },
      locations: locations.sort((a, b) => a.name.localeCompare(b.name)),
      history,
    }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
  } catch (error) {
    console.error("Admin PUDO partner detail retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve full PUDO partner details." }, { status: 503 });
  }
}
