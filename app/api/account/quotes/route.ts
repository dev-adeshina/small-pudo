import { NextResponse } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  try {
    const runtime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
      return NextResponse.json({ error: "Customer authentication and shipment data must use the same explicitly configured Firebase project." }, { status: 503 });
    }
    const shipments = await runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments")
      .where("customerId", "==", customer.uid).limit(100).get();
    const quotes = await Promise.all(shipments.docs.map(async (shipment: { id: string; data(): Record<string, unknown> }) => {
      const data = shipment.data();
      if (typeof data.quoteId !== "string" || !data.quoteId) return null;
      const lineageRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("quoteLineages").doc(data.quoteId);
      const lineage = await lineageRef.get();
      if (!lineage.exists) return null;
      const lineageData = lineage.data() ?? {};
      if (lineageData.status !== "active" || typeof lineageData.currentRevisionId !== "string") return null;
      const revision = await lineageRef.collection("revisions").doc(lineageData.currentRevisionId).get();
      if (!revision.exists) return null;
      const quoteRevision = revision.data()!;
      if (quoteRevision.authoritySnapshot?.policy !== "verilyft-staging-quote" ||
          quoteRevision.authoritySnapshot?.money?.policyId !== "verilyft-staging-ngn") return null;
      return {
        quoteId: data.quoteId,
        shipmentId: shipment.id,
        shipmentReference: data.shipmentReference,
        shipmentStatus: data.status,
        serviceCode: typeof data.serviceCode === "string" ? data.serviceCode : null,
        accepted: data.acceptedQuoteRevisionId === revision.id,
        revision: {
          revisionId: revision.id,
          revisionNumber: quoteRevision.revisionNumber,
          currency: quoteRevision.currency,
          decimalPlaces: Number.isSafeInteger(quoteRevision.authoritySnapshot?.money?.decimalPlaces)
            ? quoteRevision.authoritySnapshot.money.decimalPlaces
            : null,
          totalMinor: quoteRevision.totalMinor,
          validUntil: quoteRevision.validUntil,
          handoverDeadline: quoteRevision.authoritySnapshot?.handoverDeadline ?? null,
          issuedAt: quoteRevision.issuedAt,
          distanceKm: quoteRevision.distanceKm,
          lineItems: quoteRevision.lineItems,
        },
      };
    }));
    return NextResponse.json({
      success: true,
      quotes: quotes.filter((quote): quote is NonNullable<typeof quote> => quote !== null).sort((a, b) => String(b.revision.issuedAt).localeCompare(String(a.revision.issuedAt))),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Customer canonical quote retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve your shipment quotations." }, { status: 500 });
  }
}
