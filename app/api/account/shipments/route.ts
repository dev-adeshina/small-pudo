import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";

import { adminAuth } from "@/lib/firebase-admin";
import { authenticateVerifiedCustomer } from "@/lib/server/customer-auth";
import { createShipmentCommands } from "@/lib/shipment/commands.mjs";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { publishShipmentInAppNotifications } from "@/lib/shipment/in-app-notifications.mjs";
import { hasPudoBookingAuthority } from "@/lib/shipment/pudo-booking-authority.mjs";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { findNearestOperationalPudosForAddress } from "@/lib/server/address-operational-pudo";
import { projectShipmentTrackingEvent, resolveShipmentTrackingAccess } from "@/lib/shipment/customer-tracking.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVICE_TYPES = ["pudo_to_pudo", "door_to_pudo", "pudo_to_door", "door_to_door"] as const;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function validText(value: unknown, max = 300): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
}

function validateEndpoint(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} endpoint is required.`);
  const endpoint = value as Record<string, unknown>;
  if (endpoint.type === "pudo") {
    if (!validText(endpoint.pudoLocationId, 128) || !ID_PATTERN.test(endpoint.pudoLocationId)) {
      throw new TypeError(`${label} PUDO location is invalid.`);
    }
    return { type: "pudo" as const, pudoLocationId: endpoint.pudoLocationId };
  }
  if (endpoint.type === "address") {
    if (!validText(endpoint.addressId, 128) || !ID_PATTERN.test(endpoint.addressId)) {
      throw new TypeError(`${label} must reference a saved, map-confirmed address.`);
    }
    for (const field of ["country", "state", "city", "addressDescription"]) {
      if (!validText(endpoint[field], field === "addressDescription" ? 500 : 100)) {
        throw new TypeError(`${label} ${field} is required.`);
      }
    }
    if (endpoint.operationalPudoLocationId !== undefined &&
        (!validText(endpoint.operationalPudoLocationId, 128) || !ID_PATTERN.test(endpoint.operationalPudoLocationId))) {
      throw new TypeError(`${label} operational PUDO selection is invalid.`);
    }
    return {
      type: "address" as const,
      addressId: endpoint.addressId.trim(),
      ...(typeof endpoint.operationalPudoLocationId === "string" ? { operationalPudoLocationId: endpoint.operationalPudoLocationId.trim() } : {}),
      country: (endpoint.country as string).trim(),
      state: (endpoint.state as string).trim(),
      city: (endpoint.city as string).trim(),
      addressDescription: (endpoint.addressDescription as string).trim(),
    };
  }
  throw new TypeError(`${label} must be a PUDO location or a complete address.`);
}

function validateContact(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} details are required.`);
  const contact = value as Record<string, unknown>;
  if (!validText(contact.fullName, 160) || !validText(contact.phone, 40)) {
    throw new TypeError(`${label} name and phone number are required.`);
  }
  if (contact.email !== undefined && contact.email !== null && contact.email !== "" &&
      (!validText(contact.email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim()))) {
    throw new TypeError(`${label} email address is invalid.`);
  }
  return {
    fullName: contact.fullName.trim(),
    phone: contact.phone.trim(),
    email: typeof contact.email === "string" && contact.email.trim() ? contact.email.trim().toLowerCase() : null,
    country: validText(contact.country, 100) ? contact.country.trim() : null,
    state: validText(contact.state, 100) ? contact.state.trim() : null,
    city: validText(contact.city, 100) ? contact.city.trim() : null,
    addressDescription: validText(contact.addressDescription, 500) ? contact.addressDescription.trim() : null,
  };
}

function validateParcels(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) throw new TypeError("Add between 1 and 20 parcels.");
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError(`Parcel ${index + 1} is invalid.`);
    const parcel = item as Record<string, unknown>;
    const measurements = parcel.measurements;
    if (!measurements || typeof measurements !== "object" || Array.isArray(measurements)) throw new TypeError(`Parcel ${index + 1} dimensions are required.`);
    const dimensions = measurements as Record<string, unknown>;
    if (!["document", "parcel", "box", "other"].includes(String(parcel.packageType)) ||
        !validText(parcel.description, 500) ||
        typeof parcel.declaredWeight !== "number" || !Number.isFinite(parcel.declaredWeight) || parcel.declaredWeight <= 0 ||
        !["kg", "g"].includes(String(parcel.weightUnit)) ||
        !["cm", "in"].includes(String(parcel.measurementUnit)) ||
        !["length", "width", "height"].every((key) => typeof dimensions[key] === "number" && Number.isFinite(dimensions[key]) && (dimensions[key] as number) > 0) ||
        (parcel.quantity !== undefined && (!Number.isSafeInteger(parcel.quantity) || (parcel.quantity as number) < 1 || (parcel.quantity as number) > 1000)) ||
        (parcel.declaredValueMinor !== undefined && (!Number.isSafeInteger(parcel.declaredValueMinor) || (parcel.declaredValueMinor as number) < 0))) {
      throw new TypeError(`Parcel ${index + 1} requires a description, positive weight and dimensions, and valid units.`);
    }
    return {
      packageType: parcel.packageType,
      description: parcel.description.trim(),
      quantity: parcel.quantity ?? 1,
      declaredWeight: parcel.declaredWeight,
      weightUnit: parcel.weightUnit,
      measurements: {
        length: dimensions.length,
        width: dimensions.width,
        height: dimensions.height,
      },
      measurementUnit: parcel.measurementUnit,
      declaredValueMinor: parcel.declaredValueMinor ?? 0,
      currency: "NGN",
    };
  });
}


export async function GET(request: Request) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  try {
    const runtime = createShipmentFirestoreRuntime();
    const authenticatedUser = await adminAuth.getUser(customer.uid);
    const verifiedEmail = authenticatedUser.emailVerified ? authenticatedUser.email?.trim().toLowerCase() ?? null : null;
    const shipmentsCollection = runtime.db.collection("verilyftShipmentData").doc("v1").collection("shipments");
    const queries = [
      shipmentsCollection.where("customerId", "==", customer.uid).limit(100).get(),
      ...(verifiedEmail ? [
        shipmentsCollection.where("sender.email", "==", verifiedEmail).limit(100).get(),
        shipmentsCollection.where("recipient.email", "==", verifiedEmail).limit(100).get(),
      ] : []),
    ];
    const snapshots = await Promise.all(queries);
    const shipmentDocuments = new Map<string, { id: string; data(): Record<string, unknown> }>();
    for (const snapshot of snapshots) {
      for (const document of snapshot.docs) shipmentDocuments.set(document.id, document);
    }

    const shipments = await Promise.all([...shipmentDocuments.values()].map(async document => {
      const data = document.data();
      const accessRoles = resolveShipmentTrackingAccess({
        shipment: data,
        userId: customer.uid,
        verifiedEmail,
      });
      if (accessRoles.length === 0) return null;
      const isBookingCustomer = accessRoles.includes("booking_customer");
      const [parcels, eventSnapshot] = await Promise.all([
        runtime.db.collection("verilyftShipmentData").doc("v1").collection("parcels")
          .where("shipmentId", "==", document.id).get(),
        shipmentsCollection.doc(document.id).collection("events").orderBy("occurredAt", "asc").get(),
      ]);
      return {
        shipmentId: document.id,
        shipmentReference: data.shipmentReference,
        serviceType: data.serviceType,
        serviceCode: data.serviceCode ?? null,
        status: data.status,
        createdAt: data.createdAt,
        submittedAt: data.submittedAt,
        accessRoles,
        origin: isBookingCustomer ? data.origin : { type: "restricted", addressDescription: "Origin" },
        destination: isBookingCustomer ? data.destination : { type: "restricted", addressDescription: "Destination" },
        parcels: parcels.docs.map((parcel: { id: string; data(): Record<string, unknown> }) => {
          const record = parcel.data();
          return isBookingCustomer
            ? { ...record, parcelId: parcel.id }
            : { parcelId: parcel.id, description: record.description, quantity: record.quantity, packageType: record.packageType };
        }),
        events: eventSnapshot.docs.map((event: { id: string; data(): Record<string, unknown> }) =>
          projectShipmentTrackingEvent({ ...event.data(), eventId: event.id }, accessRoles)
        ).filter(Boolean),
      };
    }));
    const visibleShipments = shipments.filter(shipment => shipment !== null);
    visibleShipments.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
    return NextResponse.json({ success: true, shipments: visibleShipments }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Customer shipment history retrieval failed:", error);
    return NextResponse.json({ error: "Unable to retrieve your shipment history." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const customer = await authenticateVerifiedCustomer(
    request.headers.get("authorization"),
    (token, checkRevoked) => adminAuth.verifyIdToken(token, checkRevoked),
  );
  if (!customer.success) return NextResponse.json({ error: customer.error }, { status: customer.status });

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "A valid shipment submission is required." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A valid shipment submission is required." }, { status: 400 });
  }

  try {
    const input = body as Record<string, unknown>;
    const allowed = ["serviceType", "serviceCode", "recipient", "origin", "destination", "serviceOptions", "parcels"];
    if (Object.keys(input).some((key) => !allowed.includes(key))) throw new TypeError("The shipment contains unsupported fields.");
    if (!SERVICE_TYPES.includes(input.serviceType as typeof SERVICE_TYPES[number])) throw new TypeError("Choose a supported shipment endpoint arrangement.");
    if (!["standard", "express", "scheduled"].includes(String(input.serviceCode))) throw new TypeError("Choose Standard, Express or Scheduled as your requested service level.");
    const originInput = validateEndpoint(input.origin, "Origin");
    const destinationInput = validateEndpoint(input.destination, "Destination");
    const serviceOptionsInput = input.serviceOptions === undefined ? {} : input.serviceOptions;
    if (!serviceOptionsInput || typeof serviceOptionsInput !== "object" || Array.isArray(serviceOptionsInput) ||
        Object.keys(serviceOptionsInput).some(key => !["originProviderHandover", "destinationProviderHandover"].includes(key))) {
      throw new TypeError("Choose supported origin and destination provider handover arrangements.");
    }
    const serviceOptions = {
      originProviderHandover: (serviceOptionsInput as Record<string, unknown>).originProviderHandover ?? "provider_pickup",
      destinationProviderHandover: (serviceOptionsInput as Record<string, unknown>).destinationProviderHandover ?? "provider_delivery",
    };
    if (!["provider_pickup", "pudo_dispatch"].includes(String(serviceOptions.originProviderHandover)) ||
        !["provider_delivery", "pudo_collection"].includes(String(serviceOptions.destinationProviderHandover))) {
      throw new TypeError("Choose whether the provider collects or the origin PUDO dispatches, and whether the provider delivers or the destination PUDO collects.");
    }
    const expected: Record<string, [string, string]> = {
      pudo_to_pudo: ["pudo", "pudo"],
      door_to_pudo: ["address", "pudo"],
      pudo_to_door: ["pudo", "address"],
      door_to_door: ["address", "address"],
    };
    const [expectedOrigin, expectedDestination] = expected[input.serviceType as string];
    if (originInput.type !== expectedOrigin || destinationInput.type !== expectedDestination) {
      throw new TypeError("The selected origin and destination must match the shipment service.");
    }
    if (originInput.type === "pudo" && destinationInput.type === "pudo" && originInput.pudoLocationId === destinationInput.pudoLocationId) {
      throw new TypeError("Choose two different PUDO locations for a PUDO-to-PUDO shipment.");
    }

    const runtime = createShipmentFirestoreRuntime();
    const [profileSnapshot, authenticatedUser] = await Promise.all([
      runtime.db.collection("users").doc(customer.uid).get(),
      adminAuth.getUser(customer.uid),
    ]);
    const profile = profileSnapshot.data() ?? {};
    const sender = validateContact({
      fullName: typeof profile.displayName === "string" && profile.displayName.trim()
        ? profile.displayName
        : authenticatedUser.displayName ?? "",
      phone: typeof profile.phone === "string" ? profile.phone : "",
      email: authenticatedUser.emailVerified ? authenticatedUser.email ?? null : null,
    }, "Your account profile");
    const hydrateAddressEndpoint = async (endpoint: ReturnType<typeof validateEndpoint>, label: "Origin" | "Destination") => {
      if (endpoint.type !== "address") return endpoint;
      const addressSnapshot = await runtime.db.collection("users").doc(customer.uid)
        .collection("shipmentAddressBook").doc(endpoint.addressId).get();
      if (!addressSnapshot.exists) throw new TypeError("The selected saved address could not be found.");
      const saved = addressSnapshot.data() ?? {};
      if (saved.country !== endpoint.country || saved.state !== endpoint.state ||
          saved.city !== endpoint.city || saved.addressDescription !== endpoint.addressDescription) {
        throw new TypeError("The selected saved address has changed. Reload your address book and try again.");
      }
      const geo = saved.geo && typeof saved.geo === "object" ? saved.geo as Record<string, unknown> : {};
      if (typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
          typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
          typeof geo.candidateId !== "string" || !geo.candidateId.trim() ||
          typeof geo.provider !== "string" || !geo.provider.trim()) {
        throw new TypeError("This saved address has no confirmed map location. Edit it in your address book and confirm its exact location first.");
      }
      const hydrated = {
        ...endpoint,
        geo: {
          latitude: geo.latitude,
          longitude: geo.longitude,
          candidateId: geo.candidateId,
          provider: geo.provider,
          formattedAddress: typeof geo.formattedAddress === "string" ? geo.formattedAddress : "",
          confirmedAt: typeof geo.confirmedAt === "string" ? geo.confirmedAt : null,
          confirmedBy: typeof geo.confirmedBy === "string" ? geo.confirmedBy : null,
        },
      };
      const addressNeedsLocalPudo = label === "Origin"
        ? ["door_to_pudo", "door_to_door"].includes(String(input.serviceType))
        : ["pudo_to_door", "door_to_door"].includes(String(input.serviceType));
      if (!addressNeedsLocalPudo) return hydrated;

      const configuration = await createTransportPricingStore(runtime.db).getCurrent();
      const provider = configuration?.routingProvider === "google_maps" ? "google_maps" : "openrouteservice";
      const nearest = await findNearestOperationalPudosForAddress({
        db: runtime.db,
        addressCoordinates: { latitude: geo.latitude, longitude: geo.longitude },
        provider,
        requiredActions: ["parcel_handover", "custody_acceptance"],
        resultLimit: 20,
      });
      const otherEndpoint = label === "Origin" ? destinationInput : originInput;
      const otherSelectedPudoId = otherEndpoint.type === "pudo"
        ? otherEndpoint.pudoLocationId
        : otherEndpoint.operationalPudoLocationId;
      const distinctOptions = nearest.filter((location) =>
        typeof otherSelectedPudoId !== "string" || location.locationId !== otherSelectedPudoId
      );
      if (distinctOptions.length === 0) {
        throw new TypeError("No distinct, currently eligible collection PUDO with a valid road route was found for this address.");
      }
      const selected = endpoint.operationalPudoLocationId
        ? distinctOptions.find((location) => location.locationId === endpoint.operationalPudoLocationId)
        : distinctOptions[0];
      if (!selected) {
        throw new TypeError("The selected operational PUDO is no longer among the eligible road-reachable locations. Search again.");
      }
      return {
        ...hydrated,
        operationalPudoLocationId: selected.locationId,
        operationalPudoSelection: {
          locationId: selected.locationId,
          provider,
          outboundDistanceMeters: selected.outboundDistanceMeters,
          returnDistanceMeters: selected.returnDistanceMeters,
          roundTripDistanceMeters: selected.roundTripDistanceMeters,
          selectedAt: new Date().toISOString(),
          evidenceReferences: selected.evidenceReferences,
        },
      };
    };
    const [origin, destination] = await Promise.all([
      hydrateAddressEndpoint(originInput, "Origin"),
      hydrateAddressEndpoint(destinationInput, "Destination"),
    ]);
    const originOperationalPudoId = origin.type === "pudo" ? origin.pudoLocationId : origin.operationalPudoLocationId;
    const destinationOperationalPudoId = destination.type === "pudo" ? destination.pudoLocationId : destination.operationalPudoLocationId;
    if (originOperationalPudoId && destinationOperationalPudoId && originOperationalPudoId === destinationOperationalPudoId) {
      throw new TypeError("The origin and destination must be served by two different operational PUDO locations.");
    }
    for (const endpoint of [origin, destination]) {
      const endpointPudoId = endpoint.type === "pudo" ? endpoint.pudoLocationId : endpoint.operationalPudoLocationId;
      if (typeof endpointPudoId !== "string" || !endpointPudoId) throw new TypeError("Each address endpoint must be mapped to an eligible operational PUDO.");
      const locationRef = runtime.db.collection("pudoLocations").doc(endpointPudoId);
      const [location, activation, approval, capability] = await Promise.all([
        locationRef.get(),
        runtime.db.collection("pudoLocationActivations").doc(endpointPudoId).get(),
        runtime.db.collection("pudoLocationApprovals").doc(endpointPudoId).get(),
        runtime.db.collection("pudoLocationCapabilities").doc(endpointPudoId).get(),
      ]);
      const partnerUid = typeof location.data()?.partnerUid === "string" ? location.data()!.partnerUid : "";
      const partner = partnerUid
        ? await runtime.db.collection("pudoPartnerAccounts").doc(partnerUid).get()
        : null;
      const enabledCapabilities = capability.data()?.capabilities;
      if (!hasPudoBookingAuthority({
        lifecycle: location.data()?.lifecycle,
        activationStatus: activation.data()?.status,
        approvalStatus: approval.data()?.status,
        partnerAccountStatus: partner?.data()?.accountStatus,
        capabilities: enabledCapabilities,
      }, ["parcel_handover", "custody_acceptance"])) {
        return NextResponse.json({ error: "Each selected PUDO must have current Admin location approval, activation, an approved partner account, and the capability required for its shipment endpoint." }, { status: 409 });
      }
    }

    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || randomUUID();
    if (idempotencyKey.length > 160) throw new TypeError("The shipment submission idempotency key is invalid.");
    const commands = createShipmentCommands({
      ports: runtime.ports,
      idFactory: (prefix: string) => `${prefix}_${randomUUID()}`,
    });
    const result = await commands.submitShipment({
      actor: { type: "customer", id: customer.uid },
      idempotencyKey,
      shipment: {
        serviceType: input.serviceType,
        serviceCode: input.serviceCode,
        serviceOptions,
        sender,
        recipient: validateContact(input.recipient, "Recipient"),
        origin,
        destination,
      },
      parcels: validateParcels(input.parcels),
    });
    try {
      const submittedEvents = await runtime.db.collection("verilyftShipmentData").doc("v1")
        .collection("shipments").doc(result.shipmentId).collection("events").get();
      const submittedEvent = submittedEvents.docs.find((document) => document.data().eventType === "shipment_submitted");
      if (submittedEvent) await publishShipmentInAppNotifications({ runtime, shipmentId: result.shipmentId, eventId: submittedEvent.id });
    } catch (notificationError) {
      console.error("New shipment Admin notification failed:", notificationError);
    }
    return NextResponse.json({ success: true, shipment: result }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to submit this shipment.";
    const status = error instanceof TypeError ? 400 : 409;
    if (status === 409) console.error("Canonical customer shipment submission failed:", error);
    return NextResponse.json({ error: message }, { status });
  }
}
