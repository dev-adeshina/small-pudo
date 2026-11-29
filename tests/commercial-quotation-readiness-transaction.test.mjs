import test from "node:test";
import assert from "node:assert/strict";

import { createCommercialQuotationReadinessStore } from "../lib/server/commercial-quotation-readiness-core.ts";

function fakeFirestore() {
  const reads = { transaction: 0, direct: 0, paths: [] };
  const makeRef = path => ({
    path,
    get: async () => {
      reads.direct += 1;
      return { exists: false, data: () => undefined, id: path.split("/").at(-1) };
    },
    collection: name => makeCollection(path + "/" + name),
  });
  const makeCollection = path => ({
    doc: id => makeRef(path + "/" + id),
  });
  const db = {
    collection: name => makeCollection(name),
    doc: path => makeRef(path),
  };
  const transaction = {
    get: async ref => {
      reads.transaction += 1;
      reads.paths.push(ref.path);
      return { exists: false, data: () => undefined, id: ref.path.split("/").at(-1) };
    },
  };
  return { db, transaction, reads };
}

test("DEC-047 address eligibility lookup uses the supplied transaction", async () => {
  const { db, transaction, reads } = fakeFirestore();
  const store = createCommercialQuotationReadinessStore({
    db,
    serverTimestamp: () => new Date(),
  });

  const result = await store.evaluateEligibility({
    serviceCode: "express",
    originType: "address",
    destinationType: "pudo",
    destinationPudoLocationId: "destination-1",
  }, transaction);

  assert.equal(result.eligible, false);
  assert.equal(result.outcome, "pending_verification");
  assert.match(result.reason, /authoritative address-to-operational-point mapping/);
  assert.equal(reads.transaction, 1);
  assert.equal(reads.direct, 0);
  assert.deepEqual(reads.paths, [
    "commercialServiceEndpointEligibility/express__address__pudo__address__destination-1",
  ]);
});

test("approved DEC-048 terms lookup uses the supplied transaction", async () => {
  const { db, transaction, reads } = fakeFirestore();
  const store = createCommercialQuotationReadinessStore({
    db,
    serverTimestamp: () => new Date(),
  });

  const result = await store.getApprovedCommercialTerms("express", transaction);

  assert.equal(result, null);
  assert.equal(reads.transaction, 1);
  assert.equal(reads.direct, 0);
  assert.deepEqual(reads.paths, ["commercialServiceCommercialApprovals/express"]);
});

test("route evidence endpoint activation reads use the supplied transaction", async () => {
  const { db, transaction, reads } = fakeFirestore();
  const store = createCommercialQuotationReadinessStore({
    db,
    serverTimestamp: () => new Date(),
  });

  const result = await store.getUsableRouteEvidence("origin-1", "destination-1", transaction);

  assert.equal(result, null);
  assert.equal(reads.transaction, 2);
  assert.equal(reads.direct, 0);
  assert.deepEqual(reads.paths, [
    "pudoLocations/origin-1",
    "pudoLocationActivations/origin-1",
    "pudoLocations/destination-1",
    "pudoLocationActivations/destination-1",
  ]);
});
