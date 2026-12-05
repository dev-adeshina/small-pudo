import { NextResponse } from "next/server";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";
import { adminDb } from "@/lib/firebase-admin";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const iso = (value: unknown): string | null => {
  if (typeof value === "string") { const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date.toISOString(); }
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    const date = (value.toDate as () => Date)(); return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
};
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function paymentStatus(value: unknown, reviewRequired = false): string {
  if (reviewRequired) return "review_required";
  const status = String(value ?? "unknown").toLowerCase();
  if (["successful", "paid", "success"].includes(status)) return "successful";
  if (["initialised", "initialized", "pending", "ongoing"].includes(status)) return "pending";
  if (["failed", "abandoned", "expired", "refunded"].includes(status)) return status;
  return status;
}

export async function GET(request: Request) {
  const authorization = await authorizeAdminRequest(request, "You are not authorized to view transactions.");
  if (!authorization.ok) return authorization.response;
  try {
    const shipmentRuntime = createShipmentFirestoreRuntime();
    if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== shipmentRuntime.config.projectId) {
      return response({ error: "Admin authentication and shipment data must use the same configured Firebase project." }, 503);
    }
    const url = new URL(request.url);
    const limitParam = Number(url.searchParams.get("limit") ?? 100);
    const limit = Number.isInteger(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 100;
    const shipmentDb = shipmentRuntime.db;
    const paymentsSnapshot = await shipmentDb.collection("verilyftShipmentData").doc("v1")
      .collection("payments").orderBy("createdAt", "desc").limit(limit).get();
    const shipmentTransactions = await Promise.all(paymentsSnapshot.docs.map(async document => {
      const payment = row(document.data());
      const shipmentId = String(payment.shipmentId ?? "");
      const [shipmentSnapshot, customerSnapshot] = await Promise.all([
        shipmentId ? shipmentDb.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId).get() : null,
        shipmentId ? (async () => {
          const shipment = await shipmentDb.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId).get();
          const customerId = shipment.exists ? shipment.data()?.customerId : null;
          return typeof customerId === "string" ? shipmentDb.collection("users").doc(customerId).get() : null;
        })() : null,
      ]);
      const shipment = row(shipmentSnapshot?.data());
      const customer = row(customerSnapshot?.data());
      const amountMinor = Number.isSafeInteger(payment.amountMinor) ? Number(payment.amountMinor) : null;
      return {
        id: document.id,
        source: "shipment",
        sourceId: shipmentId || null,
        sourceReference: shipment.shipmentReference ?? shipmentId,
        customerName: typeof customer.displayName === "string" ? customer.displayName : row(shipment.sender).fullName ?? null,
        customerEmail: typeof customer.email === "string" ? customer.email : row(shipment.sender).email ?? null,
        provider: typeof payment.provider === "string" ? payment.provider : "unknown",
        providerReference: payment.providerReference ?? null,
        providerTransactionId: payment.providerTransactionId ?? null,
        amountMinor,
        amount: amountMinor === null ? null : amountMinor / 100,
        currency: typeof payment.currency === "string" ? payment.currency : "NGN",
        status: paymentStatus(payment.status),
        providerStatus: payment.providerStatus ?? null,
        createdAt: iso(payment.createdAt),
        completedAt: iso(payment.verifiedAt),
      };
    }));
    const ordersSnapshot = await adminDb.collection("orders").orderBy("createdAt", "desc").limit(300).get();
    const orderTransactions = ordersSnapshot.docs.flatMap(document => {
      const order = row(document.data());
      const reference = typeof order.paymentReference === "string" ? order.paymentReference : "";
      if (!reference) return [];
      const total = typeof order.total === "number" && Number.isFinite(order.total) ? order.total : null;
      const customer = row(order.customer);
      return [{
        id: `order_${document.id}`,
        source: "store_order",
        sourceId: document.id,
        sourceReference: document.id,
        customerName: typeof customer.name === "string" ? customer.name : null,
        customerEmail: typeof customer.email === "string" ? customer.email : null,
        provider: typeof order.paymentProvider === "string" ? order.paymentProvider : "paystack",
        providerReference: reference,
        providerTransactionId: order.paystackTransactionId ?? null,
        amountMinor: total === null ? null : Math.round(total * 100),
        amount: total,
        currency: typeof order.currency === "string" ? order.currency : "NGN",
        status: paymentStatus(order.paymentStatus, order.paymentReviewRequired === true),
        providerStatus: null,
        createdAt: iso(order.createdAt),
        completedAt: iso(order.paidAt),
      }];
    });
    const transactions = [...shipmentTransactions, ...orderTransactions]
      .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
      .slice(0, limit);
    return response({ transactions, limit, sources: { shipmentPaymentAttempts: shipmentTransactions.length, storeOrderPayments: orderTransactions.length } });
  } catch (error) {
    console.error("Admin transaction history retrieval failed:", error);
    return response({ error: "Unable to retrieve transaction history." }, 503);
  }
}
