import test from "node:test";
import assert from "node:assert/strict";

import {
  STAGING_MONEY_POLICY,
  roundMajorToMinor,
  createStagingPayableMoney,
} from "../lib/shipment/staging-money-policy.mjs";

test("staging money policy is NGN with two decimals and Paystack kobo conversion", () => {
  assert.deepEqual(STAGING_MONEY_POLICY, {
    id: "verilyft-staging-ngn",
    version: 1,
    currency: "NGN",
    decimalPlaces: 2,
    rounding: "half_up",
    minorUnitsPerMajor: 100,
    paymentProvider: "paystack",
  });
  assert.equal(roundMajorToMinor(1), 100);
});

test("decimal half-up rounds exact ties upward and preserves values below ties", () => {
  assert.equal(roundMajorToMinor(1250.234), 125023);
  assert.equal(roundMajorToMinor(1250.235), 125024);
  assert.equal(roundMajorToMinor(1250.236), 125024);
  assert.equal(roundMajorToMinor(1250.995), 125100);
  assert.equal(roundMajorToMinor(0.005), 1);
  assert.equal(roundMajorToMinor(0.0049), 0);
});

test("rounding is applied to the final amount and produces an integer kobo total", () => {
  const payable = createStagingPayableMoney(1375.235);
  assert.equal(payable.currency, "NGN");
  assert.equal(payable.totalMinor, 137524);
  assert.equal(payable.majorUnitTotal, 1375.24);
  assert.equal(payable.minorUnitName, "kobo");
  assert.equal(payable.paymentProvider, "paystack");
});

test("invalid amounts, precision and unsafe minor-unit totals are rejected", () => {
  assert.throws(() => roundMajorToMinor(-1), /non-negative/);
  assert.throws(() => roundMajorToMinor(Number.NaN), /finite/);
  assert.throws(() => roundMajorToMinor(1, 7), /0 to 6/);
  assert.throws(() => roundMajorToMinor(1e20), /safe integer/);
});
