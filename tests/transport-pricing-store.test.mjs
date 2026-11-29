import test from "node:test";
import assert from "node:assert/strict";

import { createTransportPricingStore } from "../lib/server/transport-pricing-store.ts";

function fakeFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));
  let generatedId = 0;
  const ref = path => ({
    path,
    id: path.split("/").at(-1),
    collection(name) {
      return {
        doc(id) {
          const documentId = id ?? `generated-version-${++generatedId}`;
          return ref(path + "/" + name + "/" + documentId);
        },
      };
    },
    async get() {
      const value = records.get(path);
      return { exists: value !== undefined, id: path.split("/").at(-1), data: () => value };
    },
  });
  const db = {
    collection(name) { return { doc: id => ref(name + "/" + id) }; },
    async runTransaction(callback) {
      const transaction = {
        async get(documentRef) {
          const value = records.get(documentRef.path);
          return { exists: value !== undefined, data: () => value };
        },
        create(documentRef, value) {
          if (records.has(documentRef.path)) throw new Error("already exists");
          records.set(documentRef.path, value);
        },
        set(documentRef, value) { records.set(documentRef.path, value); },
      };
      return callback(transaction);
    },
  };
  return { db, records };
}

test("current transport pricing preserves the immutable published version ID", async () => {
  const { db } = fakeFirestore({
    "verilyftTransportPricing/current": {
      versionId: "pricing-version-7",
      versionNumber: 7,
      ratePerKm: 100,
      documentRatePerKm: 10,
      parcelRatePerKm: 20,
      boxRatePerKm: 30,
      weightRatePerKgPerKm: 2,
      collectionPudoFee: 20,
      deliveryPudoFee: 30,
    },
  });
  const store = createTransportPricingStore(db);
  const current = await store.getCurrent();
  assert.equal(current.versionId, "pricing-version-7");
  assert.notEqual(current.versionId, "current");
});

test("publishing transport pricing appends an immutable version and updates current", async () => {
  const { db, records } = fakeFirestore({
    "verilyftTransportPricing/current": { versionId: "pricing-version-3", versionNumber: 3 },
  });
  const store = createTransportPricingStore(db);
  const result = await store.publish("admin-1", {
    ratePerKm: 125,
    documentRatePerKm: 12,
    parcelRatePerKm: 22,
    boxRatePerKm: 32,
    weightRatePerKgPerKm: 3,
    collectionPudoFee: 25,
    deliveryPudoFee: 35,
  });
  const current = records.get("verilyftTransportPricing/current");
  assert.equal(current.versionId, result.versionId);
  assert.equal(current.versionNumber, 4);
  assert.equal(current.ratePerKm, 125);
  assert.equal(current.parcelRatePerKm, 22);
  assert.equal(current.weightRatePerKgPerKm, 3);
  assert.equal(records.get("verilyftTransportPricing/current/versions/" + result.versionId).versionNumber, 4);
  assert.equal(records.get("verilyftTransportPricing/current/versions/" + result.versionId).publishedBy, "admin-1");
});
