import assert from "node:assert/strict";
import test from "node:test";
import { createCommercialQuotationReadinessStore } from "../lib/server/commercial-quotation-readiness-core.ts";

const originId = "origin_pudo_1";
const destinationId = "destination_pudo_1";
const now = new Date("2026-11-30T10:00:00.000Z");

function openAvailability() {
  return {
    timezone: "Africa/Lagos",
    status: "available",
    weeklySchedule: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek,
      intervals: [{ start: "00:00", end: "23:59" }],
    })),
    exceptions: [],
  };
}

function seed(overrides = {}) {
  return {
    [`pudoLocations/${originId}`]: { lifecycle: "active", partnerUid: "partner_origin", name: "Origin station" },
    [`pudoLocations/${destinationId}`]: { lifecycle: "active", partnerUid: "partner_destination", name: "Destination station" },
    "pudoPartnerAccounts/partner_origin": { accountStatus: "approved" },
    "pudoPartnerAccounts/partner_destination": { accountStatus: "approved" },
    [`pudoLocationApprovals/${originId}`]: { status: "approved" },
    [`pudoLocationApprovals/${destinationId}`]: { status: "approved" },
    [`pudoLocationActivations/${originId}`]: { status: "active" },
    [`pudoLocationActivations/${destinationId}`]: { status: "active" },
    [`pudoLocationCapabilities/${originId}`]: { version: 2, capabilities: ["parcel_handover"] },
    [`pudoLocationCapabilities/${destinationId}`]: { version: 3, capabilities: ["custody_acceptance"] },
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: 2,
      availability: openAvailability(),
      capacity: [{ capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time" }],
    },
    [`pudoLocationOperations/${destinationId}`]: {
      capabilityVersion: 3,
      availability: openAvailability(),
      capacity: [{ capabilityId: "custody_acceptance", maximum: 6, unit: "parcels", basis: "at_a_time" }],
    },
    ...overrides,
  };
}

function createDb(records) {
  return {
    collection(name) {
      return {
        doc(id) {
          const path = `${name}/${id}`;
          return {
            async get() {
              const value = records[path];
              return { exists: value !== undefined, id, data: () => value };
            },
          };
        },
      };
    },
  };
}

function setup(overrides = {}) {
  const records = seed(overrides);
  return {
    records,
    store: createCommercialQuotationReadinessStore({
      db: createDb(records),
      now: () => now,
    }),
  };
}

const request = {
  serviceCode: "standard",
  originType: "pudo",
  destinationType: "pudo",
  originPudoLocationId: originId,
  destinationPudoLocationId: destinationId,
};

test("PUDO-to-PUDO eligibility uses approved endpoints, current availability and configured action capacity without network connections", async () => {
  const { store } = setup();
  const result = await store.evaluateEligibility(request);
  assert.equal(result.eligible, true);
  assert.equal(result.outcome, "eligible");
  assert.equal(result.origin.availability, "open_now");
  assert.equal(result.destination.availability, "open_now");
  assert.deepEqual(result.origin.capacity, {
    capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time",
  });
  assert.deepEqual(result.destination.capacity, {
    capabilityId: "custody_acceptance", maximum: 6, unit: "parcels", basis: "at_a_time",
  });
  assert.equal(result.capacityAssessment, "configured_limits_only");
  assert.equal(result.confirmedAvailableCapacity, false);
  assert.match(result.recordId, /^[a-f0-9]{64}$/);
  assert.equal(result.evaluatedBy, "pudo-availability-evaluator");
  assert.equal(result.evaluatedAt, now.toISOString());
  assert.equal(result.validUntil, new Date(now.getTime() + 5 * 60_000).toISOString());
  assert.deepEqual(result.serviceCoverageEvidenceReferences, []);
  assert.equal(result.operationalEvidence.length, 2);
  assert.equal(result.evidenceReferences.some(ref => ref.startsWith("pudoNetworkConnections/")), false);
});

test("eligibility blocks a PUDO whose operating status is unavailable", async () => {
  const { store } = setup({
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: 2,
      availability: { ...openAvailability(), status: "unavailable", statusReason: "Temporary closure" },
      capacity: [{ capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time" }],
    },
  });
  const result = await store.evaluateEligibility(request);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /Origin PUDO is not currently open/);
});

test("eligibility blocks a PUDO outside its configured opening hours", async () => {
  const closed = {
    ...openAvailability(),
    weeklySchedule: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek,
      intervals: [{ start: "00:00", end: "08:00" }],
    })),
  };
  const { store } = setup({
    [`pudoLocationOperations/${destinationId}`]: {
      capabilityVersion: 3,
      availability: closed,
      capacity: [{ capabilityId: "custody_acceptance", maximum: 6, unit: "parcels", basis: "at_a_time" }],
    },
  });
  const result = await store.evaluateEligibility(request);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /Destination PUDO is not currently open/);
});

test("eligibility blocks when the required endpoint action has no configured capacity", async () => {
  const { store } = setup({
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: 2,
      availability: openAvailability(),
      capacity: [{ capabilityId: "walk_in_intake", maximum: 20, unit: "parcels", basis: "per_day" }],
    },
  });
  const result = await store.evaluateEligibility(request);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /Origin PUDO has no valid configured capacity limit/);
});

test("eligibility blocks stale capacity configuration after a capability version changes", async () => {
  const { store } = setup({
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: 1,
      availability: openAvailability(),
      capacity: [{ capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time" }],
    },
  });
  const result = await store.evaluateEligibility(request);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /capacity configuration is stale/);
});

test("eligibility requires Admin approval, activation and an approved partner account", async () => {
  const pending = setup({
    [`pudoLocationApprovals/${destinationId}`]: { status: "pending" },
  });
  const pendingResult = await pending.store.evaluateEligibility(request);
  assert.equal(pendingResult.eligible, false);
  assert.match(pendingResult.reason, /Destination PUDO must be Admin-approved and active/);

  const suspended = setup({
    "pudoPartnerAccounts/partner_origin": { accountStatus: "suspended" },
  });
  const suspendedResult = await suspended.store.evaluateEligibility(request);
  assert.equal(suspendedResult.eligible, false);
  assert.match(suspendedResult.reason, /Origin PUDO partner account is not approved/);
});

test("address endpoints remain blocked until an authoritative operational-point mapping exists", async () => {
  const { store } = setup();
  const result = await store.evaluateEligibility({
    ...request,
    originType: "address",
    originPudoLocationId: undefined,
  });
  assert.equal(result.eligible, false);
  assert.match(result.reason, /address-to-operational-point mapping/);
});

test("unsupported service and identical PUDO endpoints fail closed", async () => {
  const { store } = setup();
  const unsupported = await store.evaluateEligibility({ ...request, serviceCode: "overnight" });
  assert.equal(unsupported.eligible, false);
  assert.match(unsupported.reason, /unsupported/);

  const same = await store.evaluateEligibility({ ...request, destinationPudoLocationId: originId });
  assert.equal(same.eligible, false);
  assert.match(same.reason, /different PUDO locations/);
});


test("the PUDO eligibility fingerprint changes when an endpoint availability or capacity configuration changes", async () => {
  const first = await setup().store.evaluateEligibility(request);
  const changed = await setup({
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: 2,
      availability: openAvailability(),
      capacity: [{ capabilityId: "parcel_handover", maximum: 9, unit: "parcels", basis: "at_a_time" }],
    },
  }).store.evaluateEligibility(request);
  assert.notEqual(first.recordId, changed.recordId);
});
