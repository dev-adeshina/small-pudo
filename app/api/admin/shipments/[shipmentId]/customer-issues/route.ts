import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ shipmentId: string }> };
type Row = Record<string, unknown>;
const categories = ["missing_information", "contact_details", "address_details", "parcel_details", "supporting_information", "other"];

function assertEnvironment(projectId: string) {
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
}
function safeText(value: unknown, max: number) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function stableId(scope: string, actor: string, shipment: string, key: string) {
  return createHash("sha256").update([scope, actor, shipment, key].join(":")).digest("hex");
}
function iso(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") return value.toDate().toISOString();
  return null;
}

export async function GET(request: Request, context: Context) {
  const auth = await authorizeAdminRequest(request, "You are not authorized to review shipments.");
  if (!auth.ok) return auth.response;
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    assertEnvironment(runtime.config.projectId);
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const shipment = await shipmentRef.get();
    if (!shipment.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    const issues = await shipmentRef.collection("customerIssues").orderBy("publishedAt", "asc").get();
    const result = await Promise.all(issues.docs.map(async (doc: { id: string; data(): Row; ref: any }) => {
      const [responses, resolutions] = await Promise.all([
        doc.ref.collection("responses").orderBy("submittedAt", "asc").get(),
        doc.ref.collection("resolutions").orderBy("resolvedAt", "asc").get(),
      ]);
      const issue = doc.data();
      const latestResolution = resolutions.docs.length ? resolutions.docs[resolutions.docs.length - 1].data() : null;
      return {
        issueId: doc.id, category: issue.category, title: issue.title, message: issue.message,
        instructions: issue.instructions ?? "", publishedAt: iso(issue.publishedAt),
        publishedBy: issue.publishedBy, status: latestResolution ? "resolved" : responses.docs.length ? "customer_responded" : "open",
        responses: responses.docs.map((response: { id: string; data(): Row }) => ({ responseId: response.id, ...response.data(), submittedAt: iso(response.data().submittedAt) })),
        resolution: latestResolution ? { ...latestResolution, resolvedAt: iso(latestResolution.resolvedAt) } : null,
      };
    }));
    return NextResponse.json({ success: true, issues: result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Admin customer issue retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve customer issue requests." }, { status: 503 });
  }
}

export async function POST(request: Request, context: Context) {
  const auth = await authorizeAdminRequest(request, "You are not authorized to review shipments.");
  if (!auth.ok) return auth.response;
  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "A valid JSON request is required." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A valid customer issue action is required." }, { status: 400 });
  const input = body as Row;
  const action = input.action;
  const allowed = action === "publish" ? ["action", "category", "title", "message", "instructions"] : action === "resolve" ? ["action", "issueId", "resolution"] : [];
  if (!allowed.length || Object.keys(input).some(key => !allowed.includes(key)) || allowed.some(key => !(key in input))) {
    return NextResponse.json({ error: "The customer issue payload is invalid." }, { status: 400 });
  }
  const category = safeText(input.category, 60);
  const title = safeText(input.title, 120);
  const message = safeText(input.message, 1200);
  const instructions = safeText(input.instructions, 1200);
  const resolution = safeText(input.resolution, 1200);
  if (action === "publish" && (!categories.includes(category) || title.length < 4 || message.length < 10)) {
    return NextResponse.json({ error: "Choose a valid category and provide a clear title and customer-facing message." }, { status: 400 });
  }
  if (action === "resolve" && (!/^[a-f0-9]{64}$/.test(safeText(input.issueId, 64)) || resolution.length < 10)) {
    return NextResponse.json({ error: "A valid customer issue and resolution explanation are required." }, { status: 400 });
  }
  const key = request.headers.get("idempotency-key")?.trim() || randomUUID();
  if (key.length > 160 || /[\r\n]/.test(key)) return NextResponse.json({ error: "The idempotency key is invalid." }, { status: 400 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    assertEnvironment(runtime.config.projectId);
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const issueId = stableId("customer-issue", auth.uid, shipmentId, key);
    const issueRef = shipmentRef.collection("customerIssues").doc(action === "publish" ? issueId : safeText(input.issueId, 64));
    const recordRef = action === "publish" ? issueRef : issueRef.collection("resolutions").doc(stableId("customer-issue-resolution", auth.uid, shipmentId, key));
    const occurredAt = new Date().toISOString();
    const result = await runtime.db.runTransaction(async (tx: any) => {
      const shipment = await tx.get(shipmentRef);
      if (!shipment.exists) throw new Error("SHIPMENT_NOT_FOUND");
      if (shipment.data()?.status !== "Under Review") throw new Error("REVIEW_NOT_ACTIVE");
      const prior = await tx.get(recordRef);
      if (prior.exists) return { alreadyApplied: true };
      if (action === "publish") {
        tx.create(issueRef, {
          issueId, shipmentId, category, title, message, instructions,
          publishedAt: occurredAt, publishedBy: { type: "admin", id: auth.uid }, idempotencyKey: key,
        });
        const eventRef = shipmentRef.collection("events").doc(stableId("customer-issue-published-event", auth.uid, shipmentId, key));
        tx.create(eventRef, {
          eventId: eventRef.id, shipmentId, eventType: "customer_information_requested",
          actor: { type: "admin", id: auth.uid }, occurredAt, visibility: ["customer", "admin"],
          summary: "Action is required from you before this shipment review can continue.",
          evidenceRefs: [issueId], idempotencyKey: key,
        });
      } else {
        const [issue, existingResolutions] = await Promise.all([
          tx.get(issueRef), tx.get(issueRef.collection("resolutions").limit(1)),
        ]);
        if (!issue.exists) throw new Error("ISSUE_NOT_FOUND");
        if (existingResolutions.docs.length) return { alreadyApplied: true };
        tx.create(recordRef, {
          issueId: issueRef.id, shipmentId, resolution,
          resolvedAt: occurredAt, resolvedBy: { type: "admin", id: auth.uid }, idempotencyKey: key,
        });
      }
      return { alreadyApplied: false };
    });
    return NextResponse.json({ success: true, issueId: issueRef.id, ...result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "SHIPMENT_NOT_FOUND") return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    if (code === "ISSUE_NOT_FOUND") return NextResponse.json({ error: "Customer issue not found." }, { status: 404 });
    if (code === "REVIEW_NOT_ACTIVE") return NextResponse.json({ error: "Customer information can only be requested while the shipment is under review." }, { status: 409 });
    console.error("Admin customer issue action failed:", error);
    return NextResponse.json({ error: "Unable to save the customer issue action." }, { status: 503 });
  }
}
