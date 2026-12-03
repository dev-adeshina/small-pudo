import assert from "node:assert/strict";
import test, { describe, it } from "node:test";

import {
  evaluateIncomingPudoShipment,
  parcelReferenceMatches,
  validateIdentificationPhotoMap,
} from "../lib/shipment/pudo-parcel-identification.mjs";

const confirmed = {
  status: "Confirmed",
  paymentStatus: "successful",
  bookingConfirmedAt: "2026-11-30T12:00:00.000Z",
  origin: { type: "pudo", pudoLocationId: "origin-1" },
};

describe("incoming PUDO parcel identification", () => {
  it("accepts only confirmed, successfully paid shipments at their exact origin PUDO", () => {
    assert.deepEqual(evaluateIncomingPudoShipment(confirmed, "origin-1"), {
      eligible: true, status: 200, reason: null,
    });
  });

  it("rejects a submitted or unpaid shipment without treating it as intake", () => {
    assert.equal(evaluateIncomingPudoShipment({ ...confirmed, status: "Submitted" }, "origin-1").status, 409);
    assert.equal(evaluateIncomingPudoShipment({ ...confirmed, paymentStatus: "pending" }, "origin-1").status, 409);
    assert.equal(evaluateIncomingPudoShipment({ ...confirmed, bookingConfirmedAt: null }, "origin-1").eligible, false);
  });

  it("accepts an address-origin shipment only at its selected operational PUDO", () => {
    const addressOrigin = { ...confirmed, origin: { type: "address", addressId: "address-1", operationalPudoLocationId: "origin-1" } };
    assert.equal(evaluateIncomingPudoShipment(addressOrigin, "origin-1").eligible, true);
    assert.equal(evaluateIncomingPudoShipment(addressOrigin, "origin-2").status, 403);
    assert.equal(evaluateIncomingPudoShipment({ ...confirmed, origin: { type: "address" } }, "origin-1").eligible, false);
  });

  it("rejects a shipment belonging to a different origin PUDO", () => {
    assert.equal(evaluateIncomingPudoShipment(confirmed, "origin-2").status, 403);
  });

  it("matches a parcel only when both its exact reference and shipment relationship agree", () => {
    const parcel = { parcelReference: "VL-123-01", shipmentId: "shipment-1" };
    assert.equal(parcelReferenceMatches(parcel, "VL-123-01", "shipment-1"), true);
    assert.equal(parcelReferenceMatches(parcel, "VL-123-02", "shipment-1"), false);
    assert.equal(parcelReferenceMatches(parcel, "VL-123-01", "shipment-2"), false);
  });
});


test("incoming identification requires a distinct photo set for every parcel", () => {
  assert.equal(validateIdentificationPhotoMap(["parcel-1", "parcel-2"], {
    "parcel-1": ["photo-1"],
    "parcel-2": ["photo-2", "photo-3"],
  }).valid, true);
  assert.equal(validateIdentificationPhotoMap(["parcel-1", "parcel-2"], {
    "parcel-1": ["photo-1"],
  }).valid, false);
  assert.equal(validateIdentificationPhotoMap(["parcel-1"], {
    "parcel-1": [],
  }).valid, false);
  assert.equal(validateIdentificationPhotoMap(["parcel-1"], {
    "parcel-1": ["photo-1", "photo-1"],
  }).valid, false);
  assert.equal(validateIdentificationPhotoMap(["parcel-1", "parcel-2"], {
    "parcel-1": ["photo-1"],
    "parcel-2": ["photo-1"],
  }).valid, false);
});
