import assert from "node:assert/strict";
import test from "node:test";
import { createPudoPartnerOperationsStore } from "../lib/server/pudo-partner-operations-store-core.ts";

const partnerUid = "partner-test-uid";
const otherPartnerUid = "other-partner-uid";
const locationId = "location-test-id";

function createFirestore(seed = {}) {
  const records = new Map(Object.entries(seed));
  let nextId = 0;
  function snapshot(path) {
    const value = records.get(path);
    return { exists: value !== undefined, data: () => value };
  }
  function ref(path) {
    return {
      path,
      id: path.split("/").at(-1),
      get: async () => snapshot(path),
      collection: name => collection(`${path}/${name}`),
    };
  }
  function collection(path) {
    return {
      doc: id => ref(`${path}/${id ?? `generated-${++nextId}`}`),
      orderBy() { return this; },
      limit() { return this; },
      async get() {
        const prefix = `${path}/`;
        const docs = [...records.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
          .map(([key, value]) => ({ id: key.slice(prefix.length), data: () => value }));
        return { docs };
      },
    };
  }
  const db = {
    records,
    collection,
    async runTransaction(callback) {
      const tx = {
        get: async documentRef => snapshot(documentRef.path),
        create(documentRef, value) {
          if (records.has(documentRef.path)) throw new Error("Document already exists.");
          records.set(documentRef.path, value);
        },
        set(documentRef, value) { records.set(documentRef.path, value); },
        update(documentRef, patch) {
          records.set(documentRef.path, { ...records.get(documentRef.path), ...patch });
        },
      };
      return callback(tx);
    },
  };
  return db;
}

function seed({ accountStatus = "approved", owner = partnerUid, lifecycle = "active",
  activationStatus = "active", approvalStatus = "approved", capabilities = ["walk_in_intake"] } = {}) {
  return {
    [`pudoPartnerAccounts/${partnerUid}`]: { accountStatus },
    [`pudoLocations/${locationId}`]: { partnerUid: owner, lifecycle, name: "Station One", address: "Lagos" },
    ...(activationStatus ? { [`pudoLocationActivations/${locationId}`]: { status: activationStatus } } : {}),
    ...(approvalStatus ? { [`pudoLocationApprovals/${locationId}`]: { status: approvalStatus } } : {}),
    [`pudoLocationCapabilities/${locationId}`]: { version: 4, capabilities },
  };
}

function setup(options) {
  const db = createFirestore(seed(options));
  const store = createPudoPartnerOperationsStore({ db, serverTimestamp: () => new Date("2026-11-30T12:00:00Z") });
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
const capacity = [{ capabilityId: "walk_in_intake", maximum: 12, unit: "parcels", basis: "per_day" }];
const input = { availability, capacity, reason: "Normal weekly operating schedule and daily intake capacity." };

test("partner can read operational configuration only for an activated owned location", async () => {
  const { store } = setup();
  const result = await store.getOperations(partnerUid, locationId);
  assert.equal(result.location.name, "Station One");
  assert.deepEqual(result.capabilities, ["walk_in_intake"]);
  assert.equal(result.version, 0);
  assert.equal(result.availability, null);
});

test("partner can save a versioned availability and capacity configuration with audit attribution", async () => {
  const { db, store } = setup();
  const result = await store.saveOperations(partnerUid, locationId, input);
  assert.equal(result.version, 1);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}`).configuredByType, "pudo_partner");
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}`).configuredBy, partnerUid);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/versions/v000001`).capacity[0].maximum, 12);
  const audit = [...db.records.entries()].find(([path]) => path.startsWith(`pudoLocations/${locationId}/auditEvents/`))?.[1];
  assert.equal(audit.action, "availability_capacity_configured");
  assert.equal(audit.actorType, "pudo_partner");
  assert.equal(audit.actorUid, partnerUid);
});

test("partner cannot read or save another partner's location", async () => {
  const { store } = setup({ owner: otherPartnerUid });
  await assert.rejects(store.getOperations(partnerUid, locationId), /not available to your partner account/);
  await assert.rejects(store.saveOperations(partnerUid, locationId, input), /not available to your partner account/);
});

test("partner account must be Admin-approved", async () => {
  const { store } = setup({ accountStatus: "pending" });
  await assert.rejects(store.getOperations(partnerUid, locationId), /Admin-approved PUDO partner account/);
  await assert.rejects(store.saveOperations(partnerUid, locationId, input), /Admin-approved PUDO partner account/);
});

test("revoked and legacy-active partner accounts are not treated as approved", async () => {
  const revoked = setup({ accountStatus: "revoked" });
  await assert.rejects(revoked.store.getOperations(partnerUid, locationId), /Admin-approved PUDO partner account/);
  const legacyActive = setup({ accountStatus: "active" });
  await assert.rejects(legacyActive.store.saveOperations(partnerUid, locationId, input), /Admin-approved PUDO partner account/);
});

test("suspended partner cannot save operational configuration", async () => {
  const { store } = setup({ accountStatus: "suspended" });
  await assert.rejects(store.saveOperations(partnerUid, locationId, input), /Admin-approved PUDO partner account/);
});

test("location must be activated and operationally active", async () => {
  const { store } = setup({ lifecycle: "submitted", activationStatus: null });
  await assert.rejects(store.getOperations(partnerUid, locationId), /only after this PUDO location is activated/i);
  const suspended = setup({ activationStatus: "suspended" });
  await assert.rejects(suspended.store.saveOperations(partnerUid, locationId, input), /only after this PUDO location is activated/i);
});

test("location requires Admin approval and at least one standard capability", async () => {
  const { store } = setup({ approvalStatus: "pending" });
  await assert.rejects(store.saveOperations(partnerUid, locationId, input), /Admin PUDO location approval is required/i);
  const noCapabilities = setup({ capabilities: [] });
  await assert.rejects(noCapabilities.store.saveOperations(partnerUid, locationId, input), /At least one approved PUDO capability/);
});

test("capacity is restricted to capabilities approved for the location", async () => {
  const { store } = setup();
  await assert.rejects(store.saveOperations(partnerUid, locationId, {
    ...input, capacity: [{ capabilityId: "parcel_release", maximum: 5, unit: "parcels", basis: "per_day" }],
  }), /currently approved PUDO capability/);
});

test("unavailability requires a reason and configuration changes require an audit reason", async () => {
  const { store } = setup();
  await assert.rejects(store.saveOperations(partnerUid, locationId, {
    ...input, availability: { ...availability, status: "unavailable" },
  }), /reason is required when the PUDO location is marked unavailable/);
  await assert.rejects(store.saveOperations(partnerUid, locationId, { ...input, reason: " " }), /reason for the operational configuration change is required/);
});

test("successive partner saves create increasing immutable configuration versions", async () => {
  const { db, store } = setup();
  const first = await store.saveOperations(partnerUid, locationId, input);
  const second = await store.saveOperations(partnerUid, locationId, {
    ...input, reason: "Updated daily parcel intake capacity.",
    capacity: [{ capabilityId: "walk_in_intake", maximum: 18, unit: "parcels", basis: "per_day" }],
  });
  assert.equal(first.version, 1);
  assert.equal(second.version, 2);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/versions/v000001`).capacity[0].maximum, 12);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/versions/v000002`).capacity[0].maximum, 18);
});

test("capacity is treated as stale when approved capabilities change", async () => {
  const { db, store } = setup();
  await store.saveOperations(partnerUid, locationId, input);
  db.records.set(`pudoLocationCapabilities/${locationId}`, { version: 5, capabilities: ["walk_in_intake", "parcel_release"] });
  const result = await store.getOperations(partnerUid, locationId);
  assert.equal(result.capacityConfigurationStale, true);
  assert.deepEqual(result.capacity, []);
});


test("partner can configure independently versioned collection and receiving fees with audit attribution", async () => {
  const { db, store } = setup();
  const result = await store.saveServiceFees(partnerUid, locationId, {
    serviceFees: { collectionFeeNgn: 950, receivingFeeNgn: 1250, originAddressCollectionFeeNgn: 300, originDispatchFeeNgn: 200, destinationProviderCollectionFeeNgn: 250, destinationAddressDeliveryFeeNgn: 400 },
    reason: "Set partner collection and receiving service rates.",
  });
  assert.equal(result.serviceFees.collectionFeeNgn, 950);
  assert.equal(result.serviceFees.receivingFeeNgn, 1250);
  assert.equal(result.serviceFees.originAddressCollectionFeeNgn, 300);
  assert.equal(result.serviceFees.originDispatchFeeNgn, 200);
  assert.equal(result.serviceFees.destinationProviderCollectionFeeNgn, 250);
  assert.equal(result.serviceFees.destinationAddressDeliveryFeeNgn, 400);
  assert.equal(result.serviceFees.currency, "NGN");
  assert.equal(result.serviceFees.version, 1);
  const current = db.records.get(`pudoLocationOperations/${locationId}`);
  assert.equal(current.serviceFees.configuredBy, partnerUid);
  assert.equal(current.serviceFees.configuredByType, "pudo_partner");
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/serviceFeeVersions/v000001`).receivingFeeNgn, 1250);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}/serviceFeeVersions/v000001`).originDispatchFeeNgn, 200);
  const audit = [...db.records.entries()].find(([path]) => path.startsWith(`pudoLocations/${locationId}/auditEvents/`) && path !== `pudoLocations/${locationId}/auditEvents/`)?.[1];
  assert.equal(audit.action, "pudo_service_fees_configured");
  assert.equal(audit.actorType, "pudo_partner");
  assert.equal(audit.actorUid, partnerUid);
});

test("partner may explicitly configure a free service but cannot save invalid fees or omit the reason", async () => {
  const { db, store } = setup();
  const free = await store.saveServiceFees(partnerUid, locationId, {
    serviceFees: { collectionFeeNgn: 0, receivingFeeNgn: 1250 },
    reason: "Collection is temporarily complimentary.",
  });
  assert.equal(free.serviceFees.collectionFeeNgn, 0);
  assert.equal(free.serviceFees.originAddressCollectionFeeNgn, 0);
  assert.equal(free.serviceFees.destinationAddressDeliveryFeeNgn, 0);
  await assert.rejects(store.saveServiceFees(partnerUid, locationId, {
    serviceFees: { collectionFeeNgn: -1, receivingFeeNgn: 100 },
    reason: "Invalid negative fee.",
  }), /finite NGN amount/);
  await assert.rejects(store.saveServiceFees(partnerUid, locationId, {
    serviceFees: { collectionFeeNgn: 10, receivingFeeNgn: 20 },
    reason: " ",
  }), /reason for the operational configuration change is required/);
  assert.equal(db.records.get(`pudoLocationOperations/${locationId}`).serviceFees.version, 1);
});

test("service fee changes preserve fees when availability and capacity are later saved", async () => {
  const { db, store } = setup();
  await store.saveServiceFees(partnerUid, locationId, {
    serviceFees: { collectionFeeNgn: 500, receivingFeeNgn: 700 },
    reason: "Initial service fees.",
  });
  await store.saveOperations(partnerUid, locationId, input);
  const current = db.records.get(`pudoLocationOperations/${locationId}`);
  assert.equal(current.serviceFees.collectionFeeNgn, 500);
  assert.equal(current.serviceFees.receivingFeeNgn, 700);
  assert.equal(current.serviceFees.version, 1);
});
