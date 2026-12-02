import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyPaystackWebhookSignature(rawBody, signature, secretKey) {
  if (typeof rawBody !== "string" || typeof secretKey !== "string" || !secretKey ||
      typeof signature !== "string" || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function isShipmentPaymentWebhook(metadata) {
  return Boolean(metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
    metadata.purpose === "verilyft_shipment" &&
    typeof metadata.shipmentId === "string" && metadata.shipmentId.length > 0 &&
    typeof metadata.paymentId === "string" && metadata.paymentId.length > 0);
}
