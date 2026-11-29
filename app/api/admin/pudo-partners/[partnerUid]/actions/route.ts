import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedActions = ["approve", "suspend", "revoke", "reinstate", "report"] as const;
type Action = typeof allowedActions[number];

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
}

export async function GET(request: Request, context: { params: Promise<{ partnerUid: string }> }) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;
  const { partnerUid } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(partnerUid)) return response({ error: "A valid partner account is required." }, 400);
  try {
    const [events, reports] = await Promise.all([
      adminDb.collection("pudoPartnerAccountAuditEvents").where("partnerUid", "==", partnerUid).limit(100).get(),
      adminDb.collection("pudoPartnerAccountReports").where("partnerUid", "==", partnerUid).limit(100).get(),
    ]);
    const history = [
      ...events.docs.map((doc) => ({ id: doc.id, type: "account_action", ...doc.data() })),
      ...reports.docs.map((doc) => ({ id: doc.id, type: "report", ...doc.data() })),
    ];
    return response({ history });
  } catch {
    return response({ error: "Unable to retrieve partner account history." }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ partnerUid: string }> }) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return response({ error: authorization.error }, authorization.status);
  const { partnerUid } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(partnerUid)) return response({ error: "A valid partner account is required." }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return response({ error: "A valid JSON body is required." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return response({ error: "A valid Admin action is required." }, 400);
  const action = (body as { action?: unknown }).action;
  const reason = (body as { reason?: unknown }).reason;
  if (typeof action !== "string" || !allowedActions.includes(action as Action)) return response({ error: "Choose a valid partner account action." }, 400);
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 2000) return response({ error: "A reason is required (maximum 2,000 characters)." }, 400);

  const accountRef = adminDb.collection("pudoPartnerAccounts").doc(partnerUid);
  const auditRef = adminDb.collection("pudoPartnerAccountAuditEvents").doc();
  const reportRef = adminDb.collection("pudoPartnerAccountReports").doc();
  const now = new Date();
  try {
    const result = await adminDb.runTransaction(async (tx) => {
      const snapshot = await tx.get(accountRef);
      if (!snapshot.exists) throw new Error("PUDO partner account not found.");
      const account = snapshot.data()!;
      const storedStatus = typeof account.accountStatus === "string" ? account.accountStatus : "pending";
      const previousStatus = storedStatus === "active" ? "pending" : storedStatus;
      let nextStatus = previousStatus;
      if (action === "approve") {
        if (previousStatus !== "pending") throw new Error("Only a pending partner account can be approved.");
        nextStatus = "approved";
      } else if (action === "suspend") {
        if (previousStatus !== "approved") throw new Error("Only an approved partner account can be suspended.");
        nextStatus = "suspended";
      } else if (action === "revoke") {
        if (!["approved", "suspended"].includes(previousStatus)) throw new Error("Only an approved or suspended partner account can be revoked.");
        nextStatus = "revoked";
      } else if (action === "reinstate") {
        if (previousStatus !== "suspended") throw new Error("Only a suspended partner account can be reinstated.");
        nextStatus = "approved";
      }

      if (action === "report") {
        tx.update(accountRef, { reportStatus: "flagged", updatedAt: now });
        tx.create(reportRef, { partnerUid, reason: reason.trim(), actorUid: authorization.uid, status: "open", createdAt: now });
      } else {
        tx.update(accountRef, {
          accountStatus: nextStatus,
          accountStatusUpdatedAt: now,
          accountStatusUpdatedBy: authorization.uid,
          accountStatusReason: reason.trim(),
          updatedAt: now,
        });
      }
      tx.create(auditRef, {
        partnerUid,
        action: action === "report" ? "partner_reported" : `partner_${action === "reinstate" ? "reinstated" : action === "approve" ? "approved" : action === "suspend" ? "suspended" : "revoked"}`,
        previousStatus: storedStatus,
        newStatus: action === "report" ? storedStatus : nextStatus,
        reason: reason.trim(),
        actorUid: authorization.uid,
        ...(action === "report" ? { reportId: reportRef.id } : {}),
        createdAt: now,
      });
      return { uid: partnerUid, accountStatus: nextStatus, reportStatus: action === "report" ? "flagged" : (account.reportStatus ?? "clear") };
    });
    return response({ result });
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : "Unable to update partner account." }, 400);
  }
}
