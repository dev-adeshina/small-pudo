import assert from "node:assert/strict";
import test from "node:test";

import { declaredLimitForCapability, createPudoNetworkConnectionStore } from "../lib/server/pudo-network-connection-store-core.ts";

const actorUid = "staff-readiness-1";
const originId = "origin-pudo-1";
const destinationId = "destination-pudo-1";
const connectionId = "connection-1";

function createFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));

  function snapshot(path) {
    const value = records.get(path);
    return { exists: value !== undefined, data: () => value, id: path.split("/").at(-1) };
  }

  function document(path) {
    return {
      path,
      id: path.split("/").at(-1),
      get: async () => snapshot(path),
      collection: name => collection(`${path}/${name}`),
    };
  }

  function collection(path, filters = []) {
    const query = {
      path,
      filters,
      doc: id => document(`${path}/${id}`),
      where(field, operator, value) {
        assert.equal(operator, "==");
        return collection(path, [...filters, [field, value]]);
      },
      orderBy() { return this; },
      limit() { return this; },
      async get() {
        const prefix = `${path}/`;
        const docs = [...records.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
          .map(([key, value]) => ({ id: key.slice(prefix.length), data: () => value, ref: document(key) }))
          .filter(item => filters.every(([field, value]) => item.data()[field] === value));
        return { docs };
      },
    };
    return query;
  }

  const db = {
    records,
    collection,
    doc: document,
    async runTransaction(callback) {
      const transaction = {
        async get(reference) {
          if (typeof reference.get === "function" && !reference.path) return reference.get();
          return snapshot(reference.path);
        },
        create(reference, value) {
          if (records.has(reference.path)) throw new Error("Document already exists.");
          records.set(reference.path, value);
        },
        set(reference, value) { records.set(reference.path, value); },
        update(reference, patch) {
          records.set(reference.path, { ...records.get(reference.path), ...patch });
        },
      };
      return callback(transaction);
    },
  };
  return db;
}

function availability() {
  return {
    timezone: "Africa/Lagos",
    status: "available",
    statusReason: "",
    weeklySchedule: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek,
      intervals: [{ start: "00:00", end: "23:59" }],
    })),
    exceptions: [],
  };
}

function capacitySeed({
  originCapacity = [{ capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time" }],
  destinationCapacity = [{ capabilityId: "custody_acceptance", maximum: 8, unit: "parcels", basis: "at_a_time" }],
  originVersion = 2,
  destinationVersion = 3,
  originSavedVersion = originVersion,
  destinationSavedVersion = destinationVersion,
  originPartnerStatus = "approved",
  destinationPartnerStatus = "approved",
  originApproval = "approved",
  destinationApproval = "approved",
} = {}) {
  return {
    "staffActionPermissions/staff-readiness-1/permissions/pudo_network_connection.view": {
      active: true, assignedBy: "admin:bootstrap", assignedAt: new Date(), reason: "Test permission",
    },
    [`pudoNetworkConnections/${connectionId}`]: {
      status: "active", originLocationId: originId, originName: "Origin station",
      destinationLocationId: destinationId, destinationName: "Destination station", version: 1,
    },
    [`pudoLocations/${originId}`]: { lifecycle: "active", partnerUid: "origin-partner", name: "Origin station" },
    [`pudoLocations/${destinationId}`]: { lifecycle: "active", partnerUid: "destination-partner", name: "Destination station" },
    "pudoPartnerAccounts/origin-partner": { accountStatus: originPartnerStatus },
    "pudoPartnerAccounts/destination-partner": { accountStatus: destinationPartnerStatus },
    [`pudoLocationActivations/${originId}`]: { status: "active" },
    [`pudoLocationActivations/${destinationId}`]: { status: "active" },
    [`pudoLocationApprovals/${originId}`]: { status: originApproval },
    [`pudoLocationApprovals/${destinationId}`]: { status: destinationApproval },
    [`pudoLocationCapabilities/${originId}`]: { version: originVersion, capabilities: ["parcel_handover"] },
    [`pudoLocationCapabilities/${destinationId}`]: { version: destinationVersion, capabilities: ["custody_acceptance"] },
    [`pudoLocationOperations/${originId}`]: {
      capabilityVersion: originSavedVersion, availability: availability(), capacity: originCapacity,
    },
    [`pudoLocationOperations/${destinationId}`]: {
      capabilityVersion: destinationSavedVersion, availability: availability(), capacity: destinationCapacity,
    },
  };
}

function setup(seed = capacitySeed()) {
  const db = createFirestore(seed);
  const store = createPudoNetworkConnectionStore({
    db,
    serverTimestamp: () => new Date("2026-11-30T12:00:00.000Z"),
  });
  return { db, store };
}

test("declared capacity is resolved only for the exact required action", () => {
  const limits = [
    { capabilityId: "walk_in_intake", maximum: 20, unit: "parcels", basis: "per_day" },
    { capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time" },
  ];
  assert.deepEqual(declaredLimitForCapability(limits, "parcel_handover"), limits[1]);
  assert.equal(declaredLimitForCapability(limits, "custody_acceptance"), null);
  assert.equal(declaredLimitForCapability([{ capabilityId: "parcel_handover", maximum: 0, unit: "parcels", basis: "at_a_time" }], "parcel_handover"), null);
  assert.equal(declaredLimitForCapability([{ capabilityId: "parcel_handover", maximum: 8, unit: "", basis: "at_a_time" }], "parcel_handover"), null);
});

test("route readiness uses current Admin-approved locations and action-specific declared capacity", async () => {
  const { store } = setup();
  const [result] = await store.listOperationalConnections(actorUid);
  assert.equal(result.routeSelectionEligible, true);
  assert.deepEqual(result.capacity.originRequiredActionLimit, {
    capabilityId: "parcel_handover", maximum: 8, unit: "parcels", basis: "at_a_time",
  });
  assert.deepEqual(result.capacity.destinationRequiredActionLimit, {
    capabilityId: "custody_acceptance", maximum: 8, unit: "parcels", basis: "at_a_time",
  });
  assert.equal(result.capacity.assessment, "declared_limits_only");
  assert.equal(result.capacity.confirmedAvailableCapacity, false);
  assert.match(result.boundary, /does not calculate remaining capacity/);
});

test("route readiness blocks when a required action has no declared capacity", async () => {
  const { store } = setup(capacitySeed({ originCapacity: [
    { capabilityId: "walk_in_intake", maximum: 20, unit: "parcels", basis: "per_day" },
  ] }));
  const [result] = await store.listOperationalConnections(actorUid);
  assert.equal(result.routeSelectionEligible, false);
  assert.ok(result.exclusionReasons.some(reason => /parcel-handover capacity limit/.test(reason)));
});

test("route readiness blocks stale capacity after capability version changes", async () => {
  const { store } = setup(capacitySeed({ originVersion: 4, originSavedVersion: 3 }));
  const [result] = await store.listOperationalConnections(actorUid);
  assert.equal(result.routeSelectionEligible, false);
  assert.equal(result.capacity.originConfigurationStale, true);
  assert.ok(result.exclusionReasons.some(reason => /parcel-handover capacity limit/.test(reason)));
});

test("route readiness requires Admin location approval and approved partner accounts", async () => {
  const pendingLocation = setup(capacitySeed({ originApproval: "pending" }));
  const [pendingResult] = await pendingLocation.store.listOperationalConnections(actorUid);
  assert.equal(pendingResult.routeSelectionEligible, false);
  assert.ok(pendingResult.exclusionReasons.some(reason => /Origin partner\/location approval/.test(reason)));

  const suspendedPartner = setup(capacitySeed({ destinationPartnerStatus: "suspended" }));
  const [suspendedResult] = await suspendedPartner.store.listOperationalConnections(actorUid);
  assert.equal(suspendedResult.routeSelectionEligible, false);
  assert.ok(suspendedResult.exclusionReasons.some(reason => /Destination partner\/location approval/.test(reason)));
});

test("legacy Operations verification does not substitute for Admin location approval", async () => {
  const seed = capacitySeed();
  delete seed[`pudoLocationApprovals/${originId}`];
  seed[`pudoLocationVerifications/${originId}`] = { status: "approved_to_activate" };
  const { store } = setup(seed);
  const [result] = await store.listOperationalConnections(actorUid);
  assert.equal(result.routeSelectionEligible, false);
});
