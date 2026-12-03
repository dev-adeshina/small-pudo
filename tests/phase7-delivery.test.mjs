import test from "node:test";
import assert from "node:assert/strict";
import { createShipmentPdf } from "../lib/shipment/phase7-delivery.mjs";

test("shipment PDF output has a valid PDF envelope and cross-reference table", () => {
  const pdf = createShipmentPdf([
    "VERILYFT - BEYOND BORDERS",
    "SHIPMENT CONFIRMATION",
    "Shipment reference: VLY-TEST-001",
    "Booking confirmed at: 2026-12-03 09:00",
  ]);
  const source = pdf.toString("ascii");
  assert.ok(Buffer.isBuffer(pdf));
  assert.match(source, /^%PDF-1\.4/);
  assert.match(source, /\/Type \/Catalog/);
  assert.match(source, /\/Type \/Pages/);
  assert.match(source, /xref\n/);
  assert.match(source, /startxref\n\d+\n%%EOF/);
  assert.match(source, /VLY-TEST-001/);
});

test("shipment PDF writer paginates long document content", () => {
  const pdf = createShipmentPdf(Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`));
  const source = pdf.toString("ascii");
  assert.equal((source.match(/\/Type \/Page /g) ?? []).length, 2);
  assert.match(source, /Line 60/);
});

test("shipment PDF writer safely escapes PDF text delimiters and normalizes Unicode", () => {
  const pdf = createShipmentPdf(["Parcel (fragile) \\ sealed — NGN"]);
  const source = pdf.toString("ascii");
  assert.ok(source.includes(String.raw`Parcel \\(fragile\\) \\\\ sealed`));
  assert.doesNotMatch(source, /—/);
});
