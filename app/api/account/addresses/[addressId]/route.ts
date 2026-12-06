import { NextResponse } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { resolveConfirmedCustomerAddressGeo } from "@/lib/server/customer-address-location";

export const runtime = "nodejs";

type Context = { params: Promise<{ addressId: string }> };
const FIELDS = ["label", "fullName", "phone", "email", "country", "state", "city", "addressDescription", "geocodeCandidateId"] as const;

type CustomerAddressParts = { addressDescription: string; city: string; state: string; country: string };

function parseAddress(value: unknown): Record<string, string> & CustomerAddressParts {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Enter a valid saved address.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !FIELDS.includes(key as typeof FIELDS[number]))) throw new TypeError("The address contains an unsupported field.");
  const result: Record<string, string> = {};
  for (const field of FIELDS) {
    const raw = input[field];
    if ((raw === undefined || raw === null || raw === "") && field === "email") continue;
    if (typeof raw !== "string" || !raw.trim() || raw.trim().length > (field === "addressDescription" ? 500 : field === "email" ? 254 : 300)) {
      throw new TypeError(`${field} is required or invalid.`);
    }
    result[field] = raw.trim();
  }
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) throw new TypeError("Enter a valid email address.");
  return result as Record<string, string> & CustomerAddressParts;
}

async function authenticate(request: Request) {
  return authenticateVerifiedCustomer(request.headers.get("authorization"), (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked));
}

export async function PATCH(request: Request, context: Context) {
  const customer = await authenticate(request);
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });
  const { addressId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(addressId)) return NextResponse.json({ error: "Saved address not found." }, { status: 404 });
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "A valid address is required." }, { status: 400 }); }
  try {
    const parsed = parseAddress(body);
    const { geocodeCandidateId, ...address } = parsed;
    const geo = await resolveConfirmedCustomerAddressGeo(address, geocodeCandidateId, customer.uid);
    const runtime = createShipmentFirestoreRuntime();
    const ref = runtime.db.collection("users").doc(customer.uid).collection("shipmentAddressBook").doc(addressId);
    const updatedAt = new Date().toISOString();
    await ref.update({ ...address, geo, updatedAt });
    return NextResponse.json({ success: true, address: { ...address, geo, addressId, updatedAt } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update this address.";
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    const status = error instanceof TypeError ? 400 : code === "OPENROUTESERVICE_NOT_CONFIGURED" ? 503 : code === "OPENROUTESERVICE_RATE_LIMITED" ? 503 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(request: Request, context: Context) {
  const customer = await authenticate(request);
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });
  const { addressId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(addressId)) return NextResponse.json({ error: "Saved address not found." }, { status: 404 });
  try {
    const runtime = createShipmentFirestoreRuntime();
    const ref = runtime.db.collection("users").doc(customer.uid).collection("shipmentAddressBook").doc(addressId);
    const snapshot = await ref.get();
    if (!snapshot.exists) return NextResponse.json({ error: "Saved address not found." }, { status: 404 });
    await ref.delete();
    return NextResponse.json({ success: true, addressId });
  } catch (error) {
    console.error("Customer address deletion failed:", error);
    return NextResponse.json({ error: "Unable to remove this saved address." }, { status: 500 });
  }
}
