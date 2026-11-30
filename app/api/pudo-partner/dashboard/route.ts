import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";
import { resolveCurrentAvailability } from "@/lib/server/pudo-location-operations-store-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function millis(value: unknown): number {
  if (value && typeof value === "object" && "toMillis" in value &&
      typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

const activityLabels: Record<string, string> = {
  partner_application_submitted: "PUDO location application submitted",
  partner_clarification_response_submitted: "Clarification response submitted",
  admin_location_approved_activated: "Location approved and activated by VeriLyft Admin",
  availability_capacity_configured: "Availability and capacity updated",
};

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);

  try {
    const [partner, ownedLocations] = await Promise.all([
      adminDb.collection("pudoPartnerAccounts").doc(auth.uid).get(),
      adminDb.collection("pudoLocations").where("partnerUid", "==", auth.uid).limit(100).get(),
    ]);
    if (!partner.exists) return response({ error: "A registered PUDO partner account is required." }, 403);
    const accountStatus = partner.data()?.accountStatus;
    if (accountStatus === "suspended" || accountStatus === "revoked") {
      return response({ error: "Your PUDO partner account is not authorised to access operational dashboard data." }, 403);
    }

    const locations = await Promise.all(ownedLocations.docs.map(async (document) => {
      const [application, approval, activation, capability, operations] = await Promise.all([
        adminDb.collection("pudoPartnerApplications").doc(document.id).get(),
        adminDb.collection("pudoLocationApprovals").doc(document.id).get(),
        adminDb.collection("pudoLocationActivations").doc(document.id).get(),
        adminDb.collection("pudoLocationCapabilities").doc(document.id).get(),
        adminDb.collection("pudoLocationOperations").doc(document.id).get(),
      ]);
      const location = document.data();
      const approvalData = approval.data();
      const activationData = activation.data();
      const operationData = operations.data();
      const capabilityData = capability.data();
      const lifecycle = typeof location.lifecycle === "string" ? location.lifecycle : "submitted";
      const active = lifecycle === "active" && activationData?.status === "active" && approvalData?.status === "approved";
      const availability = operationData?.availability ?? null;
      const currentAvailability = active
        ? resolveCurrentAvailability(availability)
        : "not_active";
      const capabilityVersion = Number(capabilityData?.version ?? 0);
      const capacityStale = Boolean(operations.exists &&
        Number(operationData?.capabilityVersion ?? 0) !== capabilityVersion);
      const capacity = capacityStale ? [] : Array.isArray(operationData?.capacity) ? operationData.capacity : [];

      return {
        locationId: document.id,
        locationName: typeof location.name === "string" ? location.name : "PUDO location",
        address: typeof location.address === "string" ? location.address : "",
        lifecycle,
        approvalStatus: approvalData?.status ?? application.data()?.status ?? "submitted",
        activationStatus: activationData?.status ?? "not_activated",
        active,
        currentAvailability,
        availabilityConfigured: Boolean(availability),
        capacityLimitCount: capacity.length,
        capacityConfigurationStale: capacityStale,
        createdAt: location.createdAt ?? location.submittedAt ?? null,
      };
    }));

    // Read a small bounded slice from every owned location so older stations
    // are not excluded from the partner-wide chronological activity feed.
    const activityGroups = await Promise.all(locations.map(async (location) => {
      const snapshot = await adminDb.collection("pudoLocations").doc(location.locationId)
        .collection("auditEvents").orderBy("timestamp", "desc").limit(5).get();
      return snapshot.docs.map((document) => {
        const event = document.data();
        const action = typeof event.action === "string" ? event.action : "station_activity";
        return {
          id: document.id,
          locationId: location.locationId,
          locationName: location.locationName,
          action,
          label: activityLabels[action] ?? "Station record updated",
          actorType: typeof event.actorType === "string" ? event.actorType : "system",
          timestamp: millis(event.timestamp) > 0 ? new Date(millis(event.timestamp)).toISOString() : null,
          version: Number.isSafeInteger(event.version) ? event.version : null,
          availabilityStatus: typeof event.availabilityStatus === "string" ? event.availabilityStatus : null,
        };
      });
    }));

    const recentActivity = activityGroups.flat()
      .sort((a, b) => millis(b.timestamp) - millis(a.timestamp))
      .slice(0, 20);

    return response({
      accountStatus: partner.data()?.accountStatus ?? "pending",
      locations,
      recentActivity,
      summary: {
        totalLocations: locations.length,
        activeLocations: locations.filter((item) => item.active).length,
        openNow: locations.filter((item) => item.currentAvailability === "open_now").length,
        temporarilyUnavailable: locations.filter((item) => item.currentAvailability === "temporarily_unavailable").length,
        capacityNeedsAttention: locations.filter((item) => item.capacityConfigurationStale).length,
      },
    });
  } catch (error) {
    console.error("PUDO partner dashboard request failed:", error);
    return response({ error: "Unable to load your partner dashboard." }, 500);
  }
}
