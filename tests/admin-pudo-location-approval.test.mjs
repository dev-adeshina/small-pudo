import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

import {
  createAdminPudoLocationApprovalStore,
  DEFAULT_PUDO_LOCATION_CAPABILITIES,
} from "../lib/server/admin-pudo-location-approval-store-core.ts";

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

describe("Admin PUDO location approval", { skip: !enabled }, () => {
  const prefix = randomUUID();
  const adminUid = `admin-pudo-approval-${prefix}`;
  const partnerUid = `partner-pudo-approval-${prefix}`;
  const locationIds = [];
  let app;
  let db;
  let store;

  before(async () => {
    app = initializeApp(
      { projectId: "demo-verilyft-admin-pudo-approval" },
      `admin-pudo-approval-${prefix}`,
    );
    db = getFirestore(app);
    store = createAdminPudoLocationApprovalStore({
      db,
      serverTimestamp: () => FieldValue.serverTimestamp(),
    });
  });

  after(async () => {
    for (const locationId of locationIds) {
      const locationRef = db.collection("pudoLocations").doc(locationId);
      const events = await locationRef.collection("auditEvents").listDocuments();
      await Promise.all(events.map((ref) => ref.delete()));
      await locationRef.delete();

      const capabilityRef = db.collection("pudoLocationCapabilities").doc(locationId);
      const versions = await capabilityRef.collection("versions").listDocuments();
      await Promise.all(versions.map((ref) => ref.delete()));
      await capabilityRef.delete();

      await Promise.all([
        db.collection("pudoPartnerApplications").doc(locationId).delete(),
        db.collection("pudoLocationApprovals").doc(locationId).delete(),
        db.collection("pudoLocationActivations").doc(locationId).delete(),
      ]);
    }
    await db.collection("pudoPartnerAccounts").doc(partnerUid).delete();
    if (app) await deleteApp(app);
  });

  async function createSubmittedLocation(accountStatus = "approved") {
    const locationId = `pudo-approval-${randomUUID()}`;
    locationIds.push(locationId);
    await db.collection("pudoPartnerAccounts").doc(partnerUid).set({
      uid: partnerUid,
      businessName: "Synthetic PUDO Partner",
      accountStatus,
    });
    await db.collection("pudoLocations").doc(locationId).set({
      name: "Synthetic PUDO Location",
      address: "12 Test Street",
      partnerUid,
      partnerBusinessName: "Synthetic PUDO Partner",
      lifecycle: "submitted",
      submittedAt: FieldValue.serverTimestamp(),
    });
    await db.collection("pudoPartnerApplications").doc(locationId).set({
      locationId,
      partnerUid,
      status: "submitted",
    });
    return locationId;
  }

  it("approves, activates and grants only the standard defaults atomically", async () => {
    const locationId = await createSubmittedLocation();
    const result = await store.approveLocation(
      adminUid,
      locationId,
      "Synthetic Admin location approval",
    );

    assert.equal(result.lifecycle, "active");
    assert.equal(result.approvalStatus, "approved");
    assert.equal(result.activationStatus, "active");
    assert.deepEqual(result.capabilities, [...DEFAULT_PUDO_LOCATION_CAPABILITIES]);

    const [location, application, partner, approval, activation, capability] =
      await Promise.all([
        db.collection("pudoLocations").doc(locationId).get(),
        db.collection("pudoPartnerApplications").doc(locationId).get(),
        db.collection("pudoPartnerAccounts").doc(partnerUid).get(),
        db.collection("pudoLocationApprovals").doc(locationId).get(),
        db.collection("pudoLocationActivations").doc(locationId).get(),
        db.collection("pudoLocationCapabilities").doc(locationId).get(),
      ]);

    assert.equal(location.data().lifecycle, "active");
    assert.equal(location.data().approvalStatus, "approved");
    assert.equal(location.data().approvedBy, adminUid);
    assert.equal(application.data().status, "approved");
    assert.equal(approval.data().status, "approved");
    assert.equal(approval.data().approvalType, "admin_location_approval");
    assert.equal(activation.data().status, "active");
    assert.equal(activation.data().activatedBy, adminUid);
    assert.deepEqual(capability.data().capabilities, [...DEFAULT_PUDO_LOCATION_CAPABILITIES]);
    assert.equal(partner.data().accountStatus, "approved");

    const audit = await db.collection("pudoLocations").doc(locationId)
      .collection("auditEvents").get();
    assert.equal(audit.size, 1);
    assert.equal(audit.docs[0].data().action, "admin_location_approved_activated");
    assert.equal(audit.docs[0].data().actorUid, adminUid);
    assert.equal(audit.docs[0].data().reason, "Synthetic Admin location approval");

    const versions = await db.collection("pudoLocationCapabilities").doc(locationId)
      .collection("versions").get();
    assert.equal(versions.size, 1);
    assert.deepEqual(versions.docs[0].data().capabilities, [...DEFAULT_PUDO_LOCATION_CAPABILITIES]);
  });

  it("approves a location without changing a pending partner account", async () => {
    const locationId = await createSubmittedLocation("pending");
    const result = await store.approveLocation(adminUid, locationId, "Independent location approval");
    const location = await db.collection("pudoLocations").doc(locationId).get();
    const approval = await db.collection("pudoLocationApprovals").doc(locationId).get();
    const activation = await db.collection("pudoLocationActivations").doc(locationId).get();
    const partner = await db.collection("pudoPartnerAccounts").doc(partnerUid).get();

    assert.equal(result.approvalStatus, "approved");
    assert.equal(location.data().lifecycle, "active");
    assert.equal(approval.data().status, "approved");
    assert.equal(activation.data().status, "active");
    assert.equal(partner.data().accountStatus, "pending");
  });

  it("requires a reason and does not create partial approval records", async () => {
    const locationId = await createSubmittedLocation();
    await assert.rejects(
      store.approveLocation(adminUid, locationId, " "),
      /approval reason is required/,
    );
    const location = await db.collection("pudoLocations").doc(locationId).get();
    const activation = await db.collection("pudoLocationActivations").doc(locationId).get();
    assert.equal(location.data().lifecycle, "submitted");
    assert.equal(activation.exists, false);
  });
});
