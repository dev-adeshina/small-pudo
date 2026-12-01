import test from "node:test";
import assert from "node:assert/strict";
import { createTransportPricingStore } from "../lib/server/transport-pricing-store.ts";

function fakeFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));
  let generatedId = 0;
  const ref = path => ({
    path, id: path.split("/").at(-1),
    collection(name) { return { doc(id) { return ref(path + "/" + name + "/" + (id ?? `generated-version-${++generatedId}`)); } }; },
    async get() { const value = records.get(path); return { exists: value !== undefined, id: path.split("/").at(-1), data: () => value }; },
    async create(value) { if (records.has(path)) throw new Error("already exists"); records.set(path, value); },
    async update(value) { if (!records.has(path)) throw new Error("not found"); records.set(path, { ...records.get(path), ...value }); },
    async set(value, options) { records.set(path, options?.merge ? { ...(records.get(path) ?? {}), ...value } : value); },
  });
  const db = {
    collection(name) {
      return {
        doc(id) { return ref(name + "/" + (id ?? `generated-profile-${++generatedId}`)); },
        async get() {
          const prefix = name + "/";
          const docs = [...records.entries()].filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
            .map(([key, value]) => ({ id: key.slice(prefix.length), data: () => value }));
          return { docs };
        },
      };
    },
    async runTransaction(callback) {
      const transaction = {
        async get(documentRef) { const value = records.get(documentRef.path); return { exists: value !== undefined, data: () => value }; },
        create(documentRef, value) { if (records.has(documentRef.path)) throw new Error("already exists"); records.set(documentRef.path, value); },
        set(documentRef, value, options) { records.set(documentRef.path, options?.merge ? { ...(records.get(documentRef.path) ?? {}), ...value } : value); },
      };
      return callback(transaction);
    },
  };
  return { db, records };
}

const config = {
  routingProvider: "google_maps",
  baseRatePerKm: 500,
  packageRatesPerKgPerKm: { parcel: 700, box: 850 },
  volumetricDivisorCm3PerKg: 5000,
};

test("legacy additive singleton is not promoted into the parcel-based pricing authority", async () => {
  const { db, records } = fakeFirestore({
    "verilyftTransportPricing/current": {
      versionId: "legacy-v7", versionNumber: 7, routingProvider: "google_maps",
      ratePerKm: 125, documentRatePerKm: 12, parcelRatePerKm: 22, boxRatePerKm: 32,
      weightRatePerKgPerKm: 3, collectionPudoFee: 25, deliveryPudoFee: 35,
    },
  });
  const store = createTransportPricingStore(db);
  const current = await store.getCurrent();
  assert.equal(current, null);
  assert.equal(records.has("verilyftTransportPricingSettings/current"), false);
  const profiles = await store.listProfiles();
  assert.deepEqual(profiles, []);
});

test("named profiles publish immutable versions and only become active after explicit activation", async () => {
  const { db, records } = fakeFirestore({
    "verilyftTransportPricing/current": { versionId: "legacy-v1", versionNumber: 1, ...config },
  });
  const store = createTransportPricingStore(db);
  const created = await store.createProfile("admin-1", "Transport Pricing 2");
  await store.saveDraft("admin-1", created.profileId, config);
  const published = await store.publish("admin-1", config, created.profileId);
  const profilePath = "verilyftTransportPricingProfiles/" + created.profileId;
  assert.equal(records.get(profilePath).versionId, published.versionId);
  assert.equal(records.get(profilePath + "/versions/" + published.versionId).publishedBy, "admin-1");
  assert.equal((await store.getCurrent()).versionId, "legacy-v1");
  await store.activate("admin-1", created.profileId);
  const current = await store.getCurrent();
  assert.equal(current.profileId, created.profileId);
  assert.equal(current.versionId, published.versionId);
  assert.equal(records.get("verilyftTransportPricing/current").versionId, "legacy-v1");
  assert.equal((await store.listProfiles()).find(p => p.profileId === created.profileId).status, "active");
});

test("publishing a new version of the active profile updates new-calculation authority without changing profile identity", async () => {
  const { db } = fakeFirestore();
  const store = createTransportPricingStore(db);
  const created = await store.createProfile("admin-1", "Standard");
  const first = await store.publish("admin-1", config, created.profileId);
  await store.activate("admin-1", created.profileId);
  const second = await store.publish("admin-1", { ...config, baseRatePerKm: 550 }, created.profileId);
  const current = await store.getCurrent();
  assert.equal(current.profileId, created.profileId);
  assert.equal(current.versionId, second.versionId);
  assert.notEqual(first.versionId, second.versionId);
  assert.equal(current.baseRatePerKm, 550);
});

test("invalid profile names and activation of unpublished profiles are rejected", async () => {
  const { db } = fakeFirestore();
  const store = createTransportPricingStore(db);
  await assert.rejects(store.createProfile("admin-1", "x"), /between 2 and 60/);
  const created = await store.createProfile("admin-1", "Draft only");
  await assert.rejects(store.activate("admin-1", created.profileId), /Publish a valid new-model pricing version/);
});
