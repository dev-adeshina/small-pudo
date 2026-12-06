/**
 * Payment attempt and verified-payment application commands.
 *
 * These commands are database/provider-SDK independent. The caller must
 * supply verified actor context and a server-side Paystack verifier. Browser
 * redirects and client-supplied "successful" flags are never payment proof.
 */
import { createPaymentAttemptContract, createShipmentEventContract } from "./contracts.mjs";
import { assertRepositoryPorts, runIdempotentCommand } from "./repositories.mjs";

function commandError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function actorContext(actor, allowed) {
  if (!actor || !allowed.includes(actor.type) || typeof actor.id !== "string" || !actor.id.trim()) {
    throw commandError("FORBIDDEN_ACTOR", "A verified authorised actor is required.");
  }
  return Object.freeze({ type: actor.type, id: actor.id.trim() });
}

function validDate(clock) {
  const now = clock();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("clock must return a valid Date");
  return now;
}

export function createPaymentCommands({ ports, idFactory, paymentVerifier, clock = () => new Date() }) {
  assertRepositoryPorts(ports);
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required");
  if (typeof paymentVerifier !== "function") throw new TypeError("paymentVerifier is required");
  if (typeof clock !== "function") throw new TypeError("clock must be a function");

  async function createPaymentAttempt({ actor: actorInput, idempotencyKey, shipmentId }) {
    const actor = actorContext(actorInput, ["customer"]);
    const createdAt = validDate(clock).toISOString();

    return runIdempotentCommand({
      transaction: ports.transaction,
      idempotency: ports.idempotency,
      actor,
      key: idempotencyKey,
      command: "create_shipment_payment_attempt",
      handler: async tx => {
        const shipment = await ports.shipments.getById(tx, shipmentId);
        if (!shipment) throw commandError("SHIPMENT_NOT_FOUND", "Shipment does not exist.");
        if (shipment.customerId !== actor.id) throw commandError("FORBIDDEN_OWNER", "Customers may pay only for their own shipment.");
        if (shipment.status !== "Awaiting Payment" || !shipment.quoteId || !shipment.acceptedQuoteRevisionId) {
          throw commandError("PAYMENT_NOT_ALLOWED", "Payment can be initiated only for an accepted quote awaiting payment.");
        }

        if (shipment.paymentId) {
          const previous = await ports.payments.getById(tx, shipment.paymentId);
          if (!previous) throw commandError("PAYMENT_RECORD_MISSING", "The linked payment attempt could not be found.");
          if (!["failed", "abandoned", "expired"].includes(previous.status)) {
            throw commandError("PAYMENT_ATTEMPT_ACTIVE", "An existing payment attempt must fail or be abandoned before retrying.");
          }
        }

        const quote = await ports.quotes.getCurrent(tx, shipment.quoteId);
        if (!quote || quote.revisionId !== shipment.acceptedQuoteRevisionId) {
          throw commandError("QUOTE_REVISION_STALE", "The accepted quote revision is no longer current.");
        }
        if (quote.authoritySnapshot?.policy !== "verilyft-staging-quote" ||
            quote.authoritySnapshot?.money?.policyId !== "verilyft-staging-ngn" ||
            quote.currency !== "NGN" ||
            quote.authoritySnapshot.money.paymentProvider !== "paystack" ||
            quote.authoritySnapshot.money.minorUnitsPerMajor !== 100) {
          throw commandError("PAYMENT_QUOTE_AUTHORITY_INVALID", "Only a quote issued under the approved staging NGN/Paystack money policy can be paid.");
        }
        const paymentId = idFactory("payment");
        const providerReference = idFactory("paystack_reference");
        const attempt = createPaymentAttemptContract({
          paymentId,
          shipmentId,
          quoteRevisionId: quote.revisionId,
          provider: "paystack",
          providerReference,
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          status: "initialised",
          createdAt,
        });
        await ports.payments.createAttempt(tx, paymentId, attempt);
        await ports.shipments.update(tx, shipmentId, {
          paymentId,
          paymentStatus: "initialised",
          updatedAt: createdAt,
        });
        await ports.events.append(tx, createShipmentEventContract({
          eventId: idFactory("shipment_event"),
          shipmentId,
          eventType: "payment_attempt_created",
          actor,
          occurredAt: createdAt,
          visibility: ["customer", "admin"],
          summary: "A payment attempt was created for the accepted quote.",
          evidenceRefs: [paymentId, quote.revisionId],
          idempotencyKey,
        }));

        return Object.freeze({
          paymentId,
          shipmentId,
          provider: "paystack",
          providerReference,
          amountMinor: attempt.amountMinor,
          currency: attempt.currency,
          status: attempt.status,
        });
      },
    });
  }

  /**
   * The verifier is a trusted server-side integration. It must verify the
   * provider transaction (and webhook authenticity where applicable) against
   * Paystack, not merely echo a browser redirect or webhook request body.
   */
  async function confirmVerifiedPayment({ providerReference, idempotencyKey }) {
    if (typeof providerReference !== "string" || !providerReference.trim()) {
      throw commandError("INVALID_PAYMENT_REFERENCE", "A provider reference is required.");
    }
    const reference = providerReference.trim();
    const evidence = await paymentVerifier({ provider: "paystack", providerReference: reference });
    if (
      evidence?.verified !== true ||
      evidence.provider !== "paystack" ||
      evidence.status !== "successful" ||
      evidence.providerReference !== reference ||
      !Number.isSafeInteger(evidence.amountMinor) ||
      !Number.isSafeInteger(evidence.providerTransactionId) ||
      evidence.providerTransactionId <= 0 ||
      typeof evidence.currency !== "string"
    ) {
      throw commandError("PAYMENT_NOT_VERIFIED", "The payment provider has not confirmed a successful matching transaction.");
    }

    const actor = Object.freeze({ type: "system", id: "paystack-verifier" });
    const verifiedAt = evidence.verifiedAt && !Number.isNaN(Date.parse(evidence.verifiedAt))
      ? new Date(evidence.verifiedAt).toISOString()
      : validDate(clock).toISOString();

    return runIdempotentCommand({
      transaction: ports.transaction,
      idempotency: ports.idempotency,
      actor,
      key: idempotencyKey ?? reference,
      command: "confirm_verified_shipment_payment",
      handler: async tx => {
        const payment = await ports.payments.getByProviderReference(tx, reference);
        if (!payment) throw commandError("PAYMENT_ATTEMPT_NOT_FOUND", "No payment attempt matches this provider reference.");
        if (payment.provider !== "paystack") {
          throw commandError("PAYMENT_STATE_INVALID", "Only Paystack shipment payment attempts can be confirmed.");
        }
        if (payment.amountMinor !== evidence.amountMinor || payment.currency !== evidence.currency.toUpperCase()) {
          throw commandError("PAYMENT_AMOUNT_MISMATCH", "Verified provider amount or currency does not match the recorded attempt.");
        }

        const shipment = await ports.shipments.getById(tx, payment.shipmentId);
        if (!shipment) throw commandError("SHIPMENT_NOT_FOUND", "Shipment does not exist.");
        const acceptedQuote = shipment.quoteId ? await ports.quotes.getCurrent(tx, shipment.quoteId) : null;
        if (!acceptedQuote || acceptedQuote.revisionId !== payment.quoteRevisionId ||
            acceptedQuote.revisionId !== shipment.acceptedQuoteRevisionId ||
            acceptedQuote.authoritySnapshot?.policy !== "verilyft-staging-quote" ||
            acceptedQuote.authoritySnapshot?.money?.policyId !== "verilyft-staging-ngn" ||
            acceptedQuote.currency !== "NGN" ||
            acceptedQuote.totalMinor !== payment.amountMinor ||
            acceptedQuote.currency !== payment.currency) {
          throw commandError("PAYMENT_QUOTE_AUTHORITY_INVALID", "The payment attempt is not bound to the current accepted staging quote and exact NGN amount.");
        }
        // A callback and a signed webhook may race or arrive in either order.
        // Once this exact attempt has confirmed this shipment, later verified
        // deliveries are successful no-ops rather than payment-state errors.
        if (
          payment.status === "successful" &&
          shipment.status === "Confirmed" &&
          shipment.paymentId === payment.paymentId &&
          shipment.acceptedQuoteRevisionId === payment.quoteRevisionId
        ) {
          return Object.freeze({
            shipmentId: payment.shipmentId,
            paymentId: payment.paymentId,
            status: "Confirmed",
            paymentStatus: "successful",
            bookingConfirmedAt: shipment.bookingConfirmedAt,
            alreadyConfirmed: true,
          });
        }
        if (!["initialised", "pending"].includes(payment.status)) {
          throw commandError("PAYMENT_STATE_INVALID", "Only an initialised or pending payment attempt can be confirmed.");
        }
        if (
          shipment.status !== "Awaiting Payment" ||
          shipment.paymentId !== payment.paymentId ||
          shipment.acceptedQuoteRevisionId !== payment.quoteRevisionId
        ) {
          throw commandError("PAYMENT_NO_LONGER_CURRENT", "This payment attempt is no longer the active attempt for the accepted quote.");
        }

        await ports.payments.updateAttempt(tx, payment.paymentId, {
          status: "successful",
          verifiedAt,
          providerStatus: evidence.providerStatus ?? "success",
          providerTransactionId: evidence.providerTransactionId,
        });
        await ports.shipments.update(tx, shipment.shipmentId ?? payment.shipmentId, {
          status: "Confirmed",
          paymentStatus: "successful",
          bookingConfirmedAt: verifiedAt,
          updatedAt: verifiedAt,
        });
        const eventId = idFactory("shipment_event");
        await ports.events.append(tx, createShipmentEventContract({
          eventId,
          shipmentId: payment.shipmentId,
          eventType: "payment_verified_booking_confirmed",
          actor,
          occurredAt: verifiedAt,
          visibility: ["customer", "sender", "recipient", "admin"],
          summary: "Payment was verified by the provider and the shipment booking was confirmed.",
          evidenceRefs: [payment.paymentId, payment.providerReference, payment.quoteRevisionId, String(evidence.providerTransactionId)],
          idempotencyKey: idempotencyKey ?? reference,
        }));

        return Object.freeze({
          shipmentId: payment.shipmentId,
          paymentId: payment.paymentId,
          status: "Confirmed",
          paymentStatus: "successful",
          bookingConfirmedAt: verifiedAt,
          eventId,
        });
      },
    });
  }

  return Object.freeze({ createPaymentAttempt, confirmVerifiedPayment });
}
