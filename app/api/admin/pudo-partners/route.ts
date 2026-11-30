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

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;

  try {
    const snapshot = await adminDb.collection("pudoPartnerAccounts")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();
    const partners = snapshot.docs.map((document) => {
      const data = document.data();
      const ninLast4 = typeof data.ninLast4 === "string" && /^\d{4}$/.test(data.ninLast4)
        ? data.ninLast4
        : null;
      const selfiePublicId = typeof data.selfiePublicId === "string" ? data.selfiePublicId : "";
      return {
        uid: document.id,
        businessName: typeof data.businessName === "string" ? data.businessName : "",
        contactName: typeof data.contactName === "string" ? data.contactName : "",
        email: typeof data.email === "string" ? data.email : "",
        phone: typeof data.phone === "string" ? data.phone : "",
        legalName: typeof data.legalName === "string" ? data.legalName : "",
        ninMasked: ninLast4 ? `•••••••${ninLast4}` : null,
        selfieSubmitted: selfiePublicId.startsWith(`pudo-partner-identity/${document.id}/`),
        profileCompletionStatus: data.profileCompletionStatus === "complete" ? "complete" : "incomplete",
        identitySubmissionStatus: data.identitySubmissionStatus === "submitted" ? "submitted" : "not_submitted",
        identityVerificationStatus: typeof data.identityVerificationStatus === "string"
          ? data.identityVerificationStatus
          : "not_started",
        accountStatus: data.accountStatus === "approved" || data.accountStatus === "suspended" || data.accountStatus === "revoked" ? data.accountStatus : "pending",
        reportStatus: data.reportStatus === "flagged" ? "flagged" : "clear",
        createdAt: timestamp(data.createdAt),
        profileCompletedAt: timestamp(data.profileCompletedAt),
      };
    });

    return NextResponse.json({ partners, limit: 100 }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch {
    return NextResponse.json(
      { error: "Unable to retrieve PUDO partner records." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
