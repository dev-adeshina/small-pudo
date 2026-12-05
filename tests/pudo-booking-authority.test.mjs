import test from "node:test";
import assert from "node:assert/strict";

import {
  hasPudoBookingAuthority,
  REQUIRED_PUDO_BOOKING_CAPABILITIES,
} from "../lib/shipment/pudo-booking-authority.mjs";

const approvedLocation = {
  lifecycle: "active",
  activationStatus: "active",
  approvalStatus: "approved",
  partnerAccountStatus: "approved",
  capabilities: ["walk_in_intake", "parcel_measurement", "custody_acceptance", "parcel_handover"],
};

test("new Admin-approved and activated PUDO is available without legacy verification", () => {
  assert.equal(hasPudoBookingAuthority(approvedLocation), true);
});

test("both PUDO endpoint capabilities are required for the booking selector", () => {
  assert.equal(hasPudoBookingAuthority({
    ...approvedLocation,
    capabilities: ["parcel_handover"],
  }), false);
});

test("a location with pending Admin approval is not selectable", () => {
  assert.equal(hasPudoBookingAuthority({
    ...approvedLocation,
    approvalStatus: "pending",
  }), false);
});

test("an unapproved partner account does not make its location selectable", () => {
  assert.equal(hasPudoBookingAuthority({
    ...approvedLocation,
    partnerAccountStatus: "pending",
  }), false);
});

test("booking validates the action-specific endpoint capability", () => {
  assert.equal(hasPudoBookingAuthority(approvedLocation, ["parcel_handover"]), true);
  assert.equal(hasPudoBookingAuthority(approvedLocation, ["custody_acceptance"]), true);
  assert.equal(hasPudoBookingAuthority(approvedLocation, ["payment_collection"]), false);
  assert.deepEqual(REQUIRED_PUDO_BOOKING_CAPABILITIES, ["parcel_handover", "custody_acceptance"]);
});
