import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPudoPersonnelStore } from "../lib/server/pudo-personnel-store-core.ts";

function createFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));
  let nextId = 0;
  const ref = (path) => ({
    path,
    id: path.split("/").at(-1),
    async get() {
      const value = records.get(path);
      return { exists: value !== undefined, data: () => value };
    },
    collection(name) { return collection(`${path}/${name}`); },
  });
  const collection = (path) => ({
    doc(id) { return ref(`${path}/${id ?? `generated-${++nextId}`}`); },
    limit() { return this; },
    async get() {
      const prefix = `${path}/`;
      const docs = [...records.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
        .map(([key, value]) => ({ id: key.split("/").at(-1), data: () => value }));
      return { docs };
    },
  });
  return {
    records,
    collection,
    async runTransaction(callback) {
      const transaction = {
        async get(documentRef) { return documentRef.get(); },
        create(documentRef, value) {
          if (records.has(documentRef.path)) throw new Error("already exists");
          records.set(documentRef.path, value);
        },
        update(documentRef, value) {
          const current = records.get(documentRef.path);
          if (!current) throw new Error("missing");
          records.set(documentRef.path, { ...current, ...value });
        },
      };
      return callback(transaction);
    },
  };
}

function setup() {
  const db = createFirestore({
    "pudoPartnerAccounts/partner-1": { accountStatus: "approved" },
    "pudoPartnerAccounts/partner-2": { accountStatus: "approved" },
    "pudoLocations/location-1": { partnerUid: "partner-1", lifecycle: "active" },
    "pudoLocationActivations/location-1": { status: "active" },
    "pudoLocationApprovals/location-1": { status: "approved" },
  });
  const store = createPudoPersonnelStore({ db, serverTimestamp: () => new Date("2026-11-27T12:00:00Z") });
  return { db, store };
}

const worker = { name: "Ada Worker", phone: "+234 801 234 5678", email: "Ada@example.com", role: "bike_rider" };

describe("PUDO partner worker profiles", () => {
  it("creates location-scoped worker profiles with contact and role details", async () => {
    const { db, store } = setup();
    const created = await store.create("partner-1", "location-1", worker);
    assert.equal(created.status, "active");
    assert.equal(created.phone, worker.phone);
    assert.equal(created.email, "ada@example.com");
    const record = db.records.get(`pudoLocations/location-1/personnel/${created.personnelId}`);
    assert.equal(record.createdBy, "partner-1");
    assert.equal(record.locationId, "location-1");
    assert.equal((await store.list("partner-1", "location-1")).length, 1);
  });

  it("prevents a different partner from reading or managing the location roster", async () => {
    const { store } = setup();
    await assert.rejects(store.list("partner-2", "location-1"), /not available to your partner account|Admin-approved PUDO partner account/);
    await assert.rejects(store.create("partner-2", "location-1", worker), /not available to your partner account/);
  });

  it("validates worker contact information and supported roles", async () => {
    const { store } = setup();
    await assert.rejects(store.create("partner-1", "location-1", { ...worker, phone: "bad" }), /valid worker phone/);
    await assert.rejects(store.create("partner-1", "location-1", { ...worker, email: "not-an-email" }), /valid worker email/);
    await assert.rejects(store.create("partner-1", "location-1", { ...worker, role: "admin" }), /valid PUDO operational role/);
  });

  it("updates worker profiles and retains a full audit trail across deactivation and reactivation", async () => {
    const { db, store } = setup();
    const created = await store.create("partner-1", "location-1", worker);
    await store.update("partner-1", "location-1", created.personnelId, {
      ...worker, name: "Ada A.", phone: "+234 802 111 2222", role: "driver",
    });
    await store.setStatus("partner-1", "location-1", created.personnelId, "inactive");
    await store.setStatus("partner-1", "location-1", created.personnelId, "active");
    const path = `pudoLocations/location-1/personnel/${created.personnelId}`;
    const record = db.records.get(path);
    assert.equal(record.name, "Ada A.");
    assert.equal(record.phone, "+234 802 111 2222");
    assert.equal(record.status, "active");
    const events = [...db.records.entries()].filter(([key]) => key.startsWith("pudoLocations/location-1/auditEvents/")).map(([, value]) => value.action);
    assert.deepEqual(events, ["pudo_worker_registered", "pudo_worker_profile_updated", "pudo_worker_deactivated", "pudo_worker_reactivated"]);
  });

  it("does not allow an unapproved partner to manage worker profiles", async () => {
    const { db, store } = setup();
    db.records.set("pudoPartnerAccounts/partner-1", { accountStatus: "pending" });
    await assert.rejects(store.create("partner-1", "location-1", worker), /Admin-approved PUDO partner account/);
  });
});
