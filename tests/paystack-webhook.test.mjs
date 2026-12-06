import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { isShipmentPaymentWebhook, verifyPaystackWebhookSignature } from "../lib/shipment/paystack-webhook.mjs";

test("Paystack webhook signature validates the exact raw body", () => {
  const body = JSON.stringify({ event: "charge.success", data: { reference: "ref-1" } });
  const secret = "test-secret";
  const signature = createHmac("sha512", secret).update(body).digest("hex");
  assert.equal(verifyPaystackWebhookSignature(body, signature, secret), true);
  assert.equal(verifyPaystackWebhookSignature(body + " ", signature, secret), false);
  assert.equal(verifyPaystackWebhookSignature(body, signature, "wrong-secret"), false);
  assert.equal(verifyPaystackWebhookSignature(body, null, secret), false);
});

test("only explicitly tagged shipment payments use the shipment webhook path", () => {
  assert.equal(isShipmentPaymentWebhook({
    purpose: "verilyft_shipment", shipmentId: "shipment-1", paymentId: "payment-1",
  }), true);
  assert.equal(isShipmentPaymentWebhook({ purpose: "storefront_order", orderId: "order-1" }), false);
  assert.equal(isShipmentPaymentWebhook({ purpose: "verilyft_shipment", shipmentId: "shipment-1" }), false);
  assert.equal(isShipmentPaymentWebhook(null), false);
});
