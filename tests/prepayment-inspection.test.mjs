import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePrepaymentInspection } from "../lib/shipment/prepayment-inspection.mjs";

const awaitingQuote = {
  status: "Under Review",
  paymentStatus: "initialised",
  quoteId: null,
  acceptedQuoteRevisionId: null,
  bookingConfirmedAt: null,
  origin: { type: "pudo", pudoLocationId: "origin-1" },
};

test("permits only worker assignment and physical inspection at the exact origin before quotation", () => {
  assert.deepEqual(evaluatePrepaymentInspection(awaitingQuote, "origin-1", "worker_assigned"), {
    eligible: true, status: 200, reason: null,
  });
  assert.equal(evaluatePrepaymentInspection(awaitingQuote, "origin-1", "inspection_recorded").eligible, true);
});

test("blocks all custody, intake, driver and destination actions before payment", () => {
  for (const activity of [
    "intake_accepted", "intake_refused", "intake_held", "driver_assigned",
    "custody_transferred_to_driver", "destination_received",
  ]) {
    assert.equal(evaluatePrepaymentInspection(awaitingQuote, "origin-1", activity).eligible, false, activity);
  }
});

test("blocks pre-payment inspection at another PUDO or an address endpoint", () => {
  assert.equal(evaluatePrepaymentInspection(awaitingQuote, "destination-1").status, 403);
  assert.equal(evaluatePrepaymentInspection({
    ...awaitingQuote, origin: { type: "address", operationalPudoLocationId: "origin-1" },
  }, "origin-1").eligible, false);
});

test("blocks inspection once a quote is issued, accepted, paid or booking confirmed", () => {
  for (const change of [
    { quoteId: "quote-1" },
    { acceptedQuoteRevisionId: "revision-1" },
    { paymentStatus: "successful" },
    { bookingConfirmedAt: "2026-12-01T09:00:00.000Z" },
    { status: "Confirmed" },
    { status: "Quoted" },
  ]) {
    assert.equal(evaluatePrepaymentInspection({ ...awaitingQuote, ...change }, "origin-1").eligible, false);
  }
});
