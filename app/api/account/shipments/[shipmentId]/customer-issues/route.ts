import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ shipmentId: string }> };
type Row = Record<string, unknown>;
function assertMatchingFirebaseEnvironment(projectId: string) {
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== projectId) {
    throw new Error("Customer authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}\nfunction safeText(value: unknown, max: number) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function stableId(scope: string, actor: string, shipment: string, key: string) {
  return createHash("sha256").update([scope, actor, shipment, key].join(":")).digest("hex");
}
function iso(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") return value.toDate().toISOString();
  return null;
}
async function authenticate(request: Request) {
  return authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
}

export async function GET(request: Request, context: Context) {
  const customer = await authenticate(request);
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(runtime.config.projectId);
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const shipment = await shipmentRef.get();
    if (!shipment.exists || shipment.data()?.customerId !== customer.uid) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    const issueSnapshot = await shipmentRef.collection("customerIssues").orderBy("publishedAt", "asc").get();
    const issues = await Promise.all(issueSnapshot.docs.map(async (doc: { id: string; data(): Row; ref: any }) => {
      const [responses, resolutions] = await Promise.all([
        doc.ref.collection("responses").orderBy("submittedAt", "asc").get(),
        doc.ref.collection("resolutions").orderBy("resolvedAt", "asc").get(),
      ]);
      const issue = doc.data();
      const resolved = resolutions.docs.length > 0;
      return {
        issueId: doc.id, category: issue.category, title: issue.title, message: issue.message,
        instructions: issue.instructions ?? "", publishedAt: iso(issue.publishedAt),
        status: resolved ? "resolved" : responses.docs.length ? "customer_responded" : "open",
        responses: responses.docs.filter((item: { data(): Row }) => item.data().customerId === customer.uid)
          .map((item: { id: string; data(): Row }) => ({ responseId: item.id, message: item.data().message, submittedAt: iso(item.data().submittedAt) })),
      };
    }));
    return NextResponse.json({ success: true, issues }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Customer issue retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve shipment action requests." }, { status: 500 });
  }
}

export async function POST(request: Request, context: Context) {
  const customer = await authenticate(request);
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "A valid response is required." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A valid response is required." }, { status: 400 });
  const input = body as Row;
  if (Object.keys(input).some(key => !["issueId", "message"].includes(key)) || !("issueId" in input) || !("message" in input)) {
    return NextResponse.json({ error: "The response payload is invalid." }, { status: 400 });
  }
  const issueId = safeText(input.issueId, 64);
  const message = safeText(input.message, 2000);
  if (!/^[a-f0-9]{64}$/.test(issueId) || message.length < 3) return NextResponse.json({ error: "Enter a response to the requested information." }, { status: 400 });
  const key = request.headers.get("idempotency-key")?.trim() || randomUUID();
  if (key.length > 160 || /[\r\n]/.test(key)) return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    assertMatchingFirebaseEnvironment(runtime.config.projectId);
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const issueRef = shipmentRef.collection("customerIssues").doc(issueId);
    const responseRef = issueRef.collection("responses").doc(stableId("customer-issue-response", customer.uid, shipmentId, key));
    const eventRef = shipmentRef.collection("events").doc(stableId("customer-issue-response-event", customer.uid, shipmentId, key));
    const submittedAt = new Date().toISOString();
    const result = await runtime.db.runTransaction(async (tx: any) => {
      const [shipment, issue, prior, resolutions] = await Promise.all([
        tx.get(shipmentRef), tx.get(issueRef), tx.get(responseRef),
        tx.get(issueRef.collection("resolutions").limit(1)),
      ]);
      if (!shipment.exists || shipment.data()?.customerId !== customer.uid) throw new Error("SHIPMENT_NOT_FOUND");
      if (!issue.exists) throw new Error("ISSUE_NOT_FOUND");
      if (resolutions.docs.length) throw new Error("ISSUE_CLOSED");
      if (prior.exists) return { alreadyApplied: true };
      tx.create(responseRef, {
        responseId: responseRef.id, issueId, shipmentId, customerId: customer.uid,
        message, submittedAt, submittedBy: { type: "customer", id: customer.uid }, idempotencyKey: key,
      });
      tx.create(eventRef, {
        eventId: eventRef.id, shipmentId, eventType: "customer_information_submitted",
        actor: { type: "customer", id: customer.uid }, occurredAt: submittedAt,
        visibility: ["customer", "admin"], summary: "You submitted the information requested for this shipment.",
        evidenceRefs: [issueId, responseRef.id], idempotencyKey: key,
      });
      return { alreadyApplied: false };
    });
    return NextResponse.json({ success: true, responseId: responseRef.id, ...result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "SHIPMENT_NOT_FOUND" || code === "ISSUE_NOT_FOUND") return NextResponse.json({ error: "Shipment action request not found." }, { status: 404 });
    if (code === "ISSUE_CLOSED") return NextResponse.json({ error: "This request has already been resolved." }, { status: 409 });
    console.error("Customer issue response failed:", error);
    return NextResponse.json({ error: "Unable to submit your response." }, { status: 500 });
  }
}
