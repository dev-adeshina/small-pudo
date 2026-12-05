import { NextResponse } from "next/server";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { projectShipmentTrackingEvent, resolveShipmentTrackingAccess } from "@/lib/shipment/customer-tracking.mjs";

export const runtime = "nodejs";
type Context = { params: Promise<{ shipmentId: string }> };

export async function GET(request: Request, context: Context) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  const { shipmentId } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(shipmentId)) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });

  try {
    const runtime = createShipmentFirestoreRuntime();
    const shipmentRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments").doc(shipmentId);
    const shipmentSnapshot = await shipmentRef.get();
    if (!shipmentSnapshot.exists) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    const shipmentData = shipmentSnapshot.data()!;
    const authenticatedUser = await adminAuth.getUser(customer.uid);
    const accessRoles = resolveShipmentTrackingAccess({
      shipment: shipmentData,
      userId: customer.uid,
      verifiedEmail: authenticatedUser.emailVerified ? authenticatedUser.email : null,
    });
    if (accessRoles.length === 0) return NextResponse.json({ error: "Shipment not found." }, { status: 404 });
    const isBookingCustomer = accessRoles.includes("booking_customer");
    const [parcels, events, documents] = await Promise.all([
      runtime.db.collection("verilyftShipmentData").doc("v1").collection("parcels").where("shipmentId", "==", shipmentId).get(),
      shipmentRef.collection("events").orderBy("occurredAt", "asc").get(),
      shipmentRef.collection("documents").orderBy("generatedAt", "asc").get(),
    ]);
    const [originPudo, destinationPudo] = await Promise.all([
      shipmentData.origin?.type === "pudo" && typeof shipmentData.origin.pudoLocationId === "string"
        ? runtime.db.collection("pudoLocations").doc(shipmentData.origin.pudoLocationId).get()
        : Promise.resolve(null),
      shipmentData.destination?.type === "pudo" && typeof shipmentData.destination.pudoLocationId === "string"
        ? runtime.db.collection("pudoLocations").doc(shipmentData.destination.pudoLocationId).get()
        : Promise.resolve(null),
    ]);
    const displayEndpoint = (endpoint: Record<string, unknown>, location: { exists: boolean; data(): Record<string, unknown> | undefined } | null) => endpoint.type === "pudo" && location?.exists
      ? (() => {
          const locationData = location.data() ?? {};
          return {
            ...endpoint,
            locationName: typeof locationData.name === "string" ? locationData.name : "PUDO location",
            address: typeof locationData.address === "string" ? locationData.address : "",
            city: typeof locationData.city === "string" ? locationData.city : "",
            state: typeof locationData.state === "string" ? locationData.state : "",
          };
        })()
      : endpoint;
    let currentQuote: Record<string, unknown> | null = null;
    if (typeof shipmentData.quoteId === "string") {
      const lineageRef = runtime.db.collection("verilyftShipmentData").doc("v1").collection("quoteLineages").doc(shipmentData.quoteId);
      const lineage = await lineageRef.get();
      const revisionId = lineage.data()?.currentRevisionId;
      if (lineage.exists && lineage.data()?.status === "active" && typeof revisionId === "string") {
        const revision = await lineageRef.collection("revisions").doc(revisionId).get();
        if (revision.exists) {
          const quote = revision.data()!;
          if (quote.authoritySnapshot?.policy !== "verilyft-staging-quote" ||
              quote.authoritySnapshot?.money?.policyId !== "verilyft-staging-ngn") {
            currentQuote = null;
          } else {
          currentQuote = {
            revisionId: revision.id,
            revisionNumber: quote.revisionNumber,
            currency: quote.currency,
            decimalPlaces: Number.isSafeInteger(quote.authoritySnapshot?.money?.decimalPlaces)
              ? quote.authoritySnapshot.money.decimalPlaces
              : null,
            totalMinor: quote.totalMinor,
            lineItems: quote.lineItems,
            distanceKm: quote.distanceKm,
            issuedAt: quote.issuedAt,
            validUntil: quote.validUntil,
            handoverDeadline: quote.authoritySnapshot?.handoverDeadline ?? null,
          };
          }
        }
      }
    }
    return NextResponse.json({
      success: true,
      shipment: {
        shipmentId,
        shipmentReference: shipmentData.shipmentReference,
        serviceType: shipmentData.serviceType,
        serviceCode: shipmentData.serviceCode ?? null,
        serviceOptions: shipmentData.serviceOptions ?? { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" },
        status: shipmentData.status,
        createdAt: shipmentData.createdAt,
        submittedAt: shipmentData.submittedAt,
        updatedAt: shipmentData.updatedAt,
        sender: isBookingCustomer || accessRoles.includes("sender")
          ? { fullName: shipmentData.sender?.fullName ?? null, phone: isBookingCustomer ? shipmentData.sender?.phone ?? null : null, email: isBookingCustomer ? shipmentData.sender?.email ?? null : authenticatedUser.email ?? null }
          : { fullName: null, phone: null, email: null },
        recipient: isBookingCustomer || accessRoles.includes("recipient")
          ? { fullName: shipmentData.recipient?.fullName ?? null, phone: isBookingCustomer ? shipmentData.recipient?.phone ?? null : null, email: isBookingCustomer ? shipmentData.recipient?.email ?? null : authenticatedUser.email ?? null }
          : { fullName: null, phone: null, email: null },
        origin: isBookingCustomer ? displayEndpoint(shipmentData.origin, originPudo) : { type: "address", addressDescription: "Origin", city: "", state: "", country: "" },
        destination: isBookingCustomer ? displayEndpoint(shipmentData.destination, destinationPudo) : { type: "address", addressDescription: "Destination", city: "", state: "", country: "" },
        accessRoles,
        paymentStatus: isBookingCustomer ? shipmentData.paymentStatus : null,
        bookingConfirmedAt: isBookingCustomer ? shipmentData.bookingConfirmedAt : null,
        currentQuote: isBookingCustomer ? currentQuote : null,
        parcels: parcels.docs.map((item: { id: string; data(): Record<string, unknown> }) => {
          const record = item.data();
          return isBookingCustomer
            ? { ...record, parcelId: item.id }
            : { parcelId: item.id, packageType: record.packageType, description: record.description, quantity: record.quantity };
        }),
        events: events.docs.map((item: { id: string; data(): Record<string, unknown> }) =>
          projectShipmentTrackingEvent({ ...item.data(), eventId: item.id }, accessRoles)
        ).filter(Boolean),
        documents: documents.docs.map((item: { id: string; data(): Record<string, unknown> }) => {
          const record = item.data();
          return { documentId: item.id, documentType: record.documentType, version: record.version, contentType: record.contentType, sizeBytes: record.sizeBytes, generatedAt: record.generatedAt, access: record.access, payerUid: record.payerUid };
        }).filter((item: Record<string, unknown>) => {
          const access = item.access;
          if (!Array.isArray(access)) return false;
          return (isBookingCustomer && access.includes("customer")) ||
            accessRoles.some(role => access.includes(role)) ||
            (item.payerUid === customer.uid && access.includes("payer"));
        })
          .map((item: Record<string, unknown>) => { const partyDocument = { ...item }; delete partyDocument.access; delete partyDocument.payerUid; return partyDocument; }),
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Customer shipment detail retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve this shipment." }, { status: 500 });
  }
}
