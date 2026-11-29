import test from "node:test";
import assert from "node:assert/strict";
import { createPudoPartnerPortalStore } from "../lib/server/pudo-partner-portal-store-core.ts";

const uid = "partner-test-uid";
const nin = "12345678901";
const selfiePublicId = `pudo-partner-identity/${uid}/123e4567-e89b-12d3-a456-426614174000`;

function makeStore(initial = {}) {
  const records = new Map([[ `pudoPartnerAccounts/${uid}`, {
    uid,
    email: "partner@example.test",
    businessName: "Test Partner",
    contactName: "Contact Person",
    phone: "+2348000000000",
    accountStatus: "active",
    profileCompletionStatus: "incomplete",
    ...initial,
  }]]);

  function makeRef(collectionName, id) {
    const key = `${collectionName}/${id}`;
    return {
      id,
      key,
      get: async () => {
        const data = records.get(key);
        return { exists: Boolean(data), data: () => data };
      },
    };
  }

  const db = {
    collection: (name) => ({
      doc: (id = "generated-id") => makeRef(name, id),
    }),
    runTransaction: async (callback) => callback({
      get: async (ref) => {
        const data = records.get(ref.key);
        return { exists: Boolean(data), data: () => data };
      },
      update: (ref, patch) => records.set(ref.key, { ...records.get(ref.key), ...patch }),
      create: (ref, data) => {
        if (records.has(ref.key)) throw new Error("already exists");
        records.set(ref.key, data);
      },
    }),
  };

  return {
    store: createPudoPartnerPortalStore({ db, serverTimestamp: () => "server-time" }),
    records,
  };
}

test("partner identity submission completes the profile without claiming verification", async () => {
  const { store, records } = makeStore();

  const result = await store.completePartnerProfile(uid, {
    legalName: "Test Legal Name",
    nin,
    selfiePublicId,
  });

  assert.equal(result.profileCompletionStatus, "complete");
  assert.equal(result.identitySubmissionStatus, "submitted");
  assert.equal(result.identityVerificationStatus, "not_started");
  assert.equal(result.ninMasked, "•••••••8901");
  assert.equal(result.selfieSubmitted, true);

  const saved = records.get(`pudoPartnerAccounts/${uid}`);
  assert.equal(saved.nin, nin);
  assert.equal(saved.ninLast4, "8901");
  assert.equal(saved.selfiePublicId, selfiePublicId);
  assert.equal(saved.identityVerificationStatus, "not_started");
});

test("partner account API projection never returns raw NIN or selfie storage identifier", async () => {
  const { store } = makeStore({
    legalName: "Test Legal Name",
    nin,
    ninLast4: "8901",
    selfiePublicId,
    profileCompletionStatus: "complete",
    identityVerificationStatus: "not_started",
  });

  const profile = await store.getPartner(uid);
  assert.equal(profile.ninMasked, "•••••••8901");
  assert.equal(profile.selfieSubmitted, true);
  assert.equal("nin" in profile, false);
  assert.equal("selfiePublicId" in profile, false);
});

test("partner identity submission rejects an invalid NIN", async () => {
  const { store } = makeStore();
  await assert.rejects(
    store.completePartnerProfile(uid, { legalName: "Test Legal Name", nin: "1234", selfiePublicId }),
    /NIN must contain exactly 11 digits/,
  );
});

test("partner identity submission rejects another partner's selfie asset", async () => {
  const { store } = makeStore();
  await assert.rejects(
    store.completePartnerProfile(uid, {
      legalName: "Test Legal Name",
      nin,
      selfiePublicId: "pudo-partner-identity/someone-else/123e4567-e89b-12d3-a456-426614174000",
    }),
    /Upload a valid partner selfie/,
  );
});


test("new partner registration starts pending Admin approval", async () => {
  const { store, records } = makeStore();
  records.delete(`pudoPartnerAccounts/${uid}`);
  const result = await store.registerPartner(uid, "partner@example.test", {
    businessName: "New Partner",
    contactName: "Contact Person",
    phone: "+2348000000000",
  });
  assert.equal(result.accountStatus, "pending");
  assert.equal(records.get(`pudoPartnerAccounts/${uid}`).accountStatus, "pending");
});

test("pending partners may complete their profile but remain unapproved", async () => {
  const { store, records } = makeStore({ accountStatus: "pending" });
  const result = await store.completePartnerProfile(uid, { legalName: "Test Legal Name", nin, selfiePublicId });
  assert.equal(result.profileCompletionStatus, "complete");
  assert.equal(records.get(`pudoPartnerAccounts/${uid}`).accountStatus, "pending");
});

test("pending partner cannot submit a PUDO location application", async () => {
  const { store } = makeStore({ accountStatus: "pending", profileCompletionStatus: "complete" });
  await assert.rejects(
    store.createApplication(uid, {
      locationName: "Test Station",
      address: "Test address",
      latitude: 6.5,
      longitude: 3.3,
      captureMethod: "manual",
    }),
    /pending Admin approval/,
  );
});
