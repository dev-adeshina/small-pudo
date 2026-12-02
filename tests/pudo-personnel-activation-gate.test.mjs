import test from "node:test";
import assert from "node:assert/strict";
import { createPudoPersonnelStore } from "../lib/server/pudo-personnel-store-core.ts";

const partnerUid = "partner-test-uid";
const locationId = "location-test-id";

function makeStore({ accountStatus = "approved", lifecycle = "active", activationStatus = "active" } = {}) {
  const records = new Map([
    [`pudoPartnerAccounts/${partnerUid}`, { accountStatus }],
    [`pudoLocations/${locationId}`, { partnerUid, lifecycle }],
    [`pudoLocationApprovals/${locationId}`, { status: "approved" }],
    ...(activationStatus ? [[`pudoLocationActivations/${locationId}`, { status: activationStatus }]] : []),
  ]);
  let nextId = 0;

  function ref(path) {
    const segments = path.split("/");
    return {
      path,
      id: segments.at(-1),
      get: async () => snapshot(path),
      collection: (name) => collection(`${path}/${name}`),
    };
  }
  function snapshot(path) {
    const data = records.get(path);
    return { exists: records.has(path), data: () => data };
  }
  function collection(path) {
    return {
      doc: (id) => ref(`${path}/${id ?? `generated-${++nextId}`}`),
      limit: () => ({
        get: async () => {
          const prefix = `${path}/`;
          const docs = [...records.entries()]
            .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
            .map(([key, data]) => ({
              id: key.slice(prefix.length),
              data: () => data,
            }));
          return { docs };
        },
      }),
    };
  }
  const db = {
    collection: collection,
    runTransaction: async (callback) => callback({
      get: async (documentRef) => snapshot(documentRef.path),
      create: (documentRef, data) => {
        if (records.has(documentRef.path)) throw new Error("Document already exists.");
        records.set(documentRef.path, data);
      },
      update: (documentRef, patch) => {
        records.set(documentRef.path, { ...records.get(documentRef.path), ...patch });
      },
    }),
  };

  return {
    records,
    store: createPudoPersonnelStore({ db, serverTimestamp: () => "server-time" }),
  };
}

const person = { name: "Test Worker", phone: "+234 801 234 5678", role: "bike_rider" };

test("personnel registration is blocked until the PUDO location is activated", async () => {
  const { store } = makeStore({ lifecycle: "submitted", activationStatus: null });
  await assert.rejects(store.create(partnerUid, locationId, person), /only after this PUDO location has been activated/i);
});

test("personnel registration is blocked when an activated location is suspended", async () => {
  const { store } = makeStore({ lifecycle: "active", activationStatus: "suspended" });
  await assert.rejects(store.create(partnerUid, locationId, person), /only after this PUDO location has been activated/i);
});

test("personnel registration requires Admin-approved partner account status", async () => {
  const { store } = makeStore({ accountStatus: "pending" });
  await assert.rejects(store.create(partnerUid, locationId, person), /Admin-approved PUDO partner account/i);
});

test("personnel registration accepts a valid role only for an activated owned location", async () => {
  const { store, records } = makeStore();
  const created = await store.create(partnerUid, locationId, person);
  assert.equal(created.name, person.name);
  assert.equal(created.role, person.role);
  assert.equal(created.status, "active");
  const saved = records.get(`pudoLocations/${locationId}/personnel/${created.personnelId}`);
  assert.equal(saved.partnerUid, partnerUid);
  assert.equal(saved.createdBy, partnerUid);
  assert.equal(records.get(`pudoLocations/${locationId}/auditEvents/generated-2`)?.action, "pudo_worker_registered");
});

test("personnel registration rejects arbitrary role values", async () => {
  const { store } = makeStore();
  await assert.rejects(
    store.create(partnerUid, locationId, { name: "Test Worker", phone: "+234 801 234 5678", role: "super_admin" }),
    /Select a valid PUDO operational role/,
  );
});
