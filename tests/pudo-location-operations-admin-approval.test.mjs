import assert from "node:assert/strict";
import test from "node:test";

import { createPudoLocationOperationsStore } from "../lib/server/pudo-location-operations-store-core.ts";

const staffUid = "operations-staff-1";
const partnerUid = "approved-partner-1";
const locationId = "admin-approved-location";

function createFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));
  let generated = 0;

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
    return {
      path,
      filters,
      doc(id) { return document(`${path}/${id ?? `generated-${++generated}`}`); },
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
          .map(([key, value]) => ({ id: key.slice(prefix.length), data: () => value }))
          .filter(item => filters.every(([field, value]) => item.data()[field] === value));
        return { docs };
      },
    };
  }

  const db = {
    records,
    collection,
    async runTransaction(callback) {
      const transaction = {
        async get(reference) {
          if (Array.isArray(reference.filters)) return reference.get();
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

function seed({ approval = "approved", accountStatus = "approved" } = {}) {
  return {
    [`staffActionPermissions/${staffUid}/permissions/pudo_location.manage_operations`]: {
      active: true, assignedBy: "admin:bootstrap", assignedAt: new Date(), reason: "Test permission",
    },
    [`pudoLocations/${locationId}`]: {
      partnerUid, lifecycle: "active", name: "Akala Expressway", address: "Ibadan",
    },
    [`pudoLocationActivations/${locationId}`]: { status: "active" },
    [`pudoLocationApprovals/${locationId}`]: { status: approval },
    [`pudoPartnerAccounts/${partnerUid}`]: { accountStatus },
    [`pudoLocationCapabilities/${locationId}`]: {
      version: 3, capabilities: ["walk_in_intake", "parcel_measurement", "custody_acceptance", "parcel_handover"],
    },
  };
}

function setup(options) {
  const db = createFirestore(seed(options));
  const store = createPudoLocationOperationsStore({
    db,
    serverTimestamp: () => new Date("2026-11-30T12:00:00.000Z"),
  });
  return { db, store };
}

const availability = {
  timezone: "Africa/Lagos",
  status: "available",
  statusReason: "",
  weeklySchedule: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek, intervals: [{ start: "08:00", end: "17:00" }],
  })),
  exceptions: [],
};

test("staff operations can read an Admin-approved active location without a legacy Operations verification record", async () => {
  const { store } = setup();
  const result = await store.getOperations(staffUid, locationId);
  assert.equal(result.location.name, "Akala Expressway");
  assert.deepEqual(result.capabilities, [
    "walk_in_intake", "parcel_measurement", "custody_acceptance", "parcel_handover",
  ]);
  assert.equal(result.version, 0);
});

test("staff operations can save versioned configuration under Admin location approval", async () => {
  const { db, store } = setup();
  const result = await store.saveOperations(staffUid, locationId, {
    availability,
    capacity: [{ capabilityId: "walk_in_intake", maximum: 10, unit: "parcels", basis: "per_day" }],
    reason: "Set operating hours and declared intake capacity.",
  });
  assert.equal(result.version, 1);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}`).version, 1);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/versions/v000001`).capabilityVersion, 3);
});

test("legacy Operations verification cannot replace Admin location approval", async () => {
  const initial = seed({ approval: "pending" });
  initial[`pudoLocationVerifications/${locationId}`] = { status: "approved_to_activate" };
  const db = createFirestore(initial);
  const store = createPudoLocationOperationsStore({
    db, serverTimestamp: () => new Date("2026-11-30T12:00:00.000Z"),
  });
  await assert.rejects(store.getOperations(staffUid, locationId), /VeriLyft Admin PUDO location approval is required/);
});

test("suspended or revoked partner accounts cannot manage operational configuration", async () => {
  for (const accountStatus of ["suspended", "revoked", "pending"]) {
    const { store } = setup({ accountStatus });
    await assert.rejects(
      store.getOperations(staffUid, locationId),
      /PUDO partner account must remain Admin-approved/,
    );
  }
});
