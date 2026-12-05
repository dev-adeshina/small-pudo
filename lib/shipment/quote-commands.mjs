/**
 * Quote lifecycle application commands.
 *
 * Database-independent orchestration over the injected shipment repository
 * ports. Callers must construct actor context from verified server credentials.
 */
import { createQuoteRevisionContract, createShipmentEventContract } from "./contracts.mjs";
import { assertRepositoryPorts, runIdempotentCommand } from "./repositories.mjs";

function actorContext(actor, allowed) {
  if (!actor || !allowed.includes(actor.type) || typeof actor.id !== "string" || !actor.id.trim()) {
    const error = new Error("A verified authorised actor is required.");
    error.code = "FORBIDDEN_ACTOR";
    throw error;
  }
  return { type: actor.type, id: actor.id.trim() };
}

function domainError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function sameEndpoint(left, right) {
  if (!left || !right || left.type !== right.type) return false;
  if (left.type === "pudo") return left.pudoLocationId === right.pudoLocationId;
  const fields = ["country", "state", "city", "addressDescription"];
  return fields.every(field => left[field] === right[field]);
}

function sameLineItems(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((item, index) =>
    item?.code === right[index]?.code &&
    item?.description === right[index]?.description &&
    item?.amountMinor === right[index]?.amountMinor
  );
}

function samePricingInputs(values, capturedInputs) {
  if (!values || typeof values !== "object" || Array.isArray(values) ||
      !Array.isArray(capturedInputs) || Object.keys(values).length !== capturedInputs.length) return false;
  return capturedInputs.every(item =>
    Object.prototype.hasOwnProperty.call(values, item.key) &&
    JSON.stringify(values[item.key]) === JSON.stringify(item.value)
  );
}

function sameCapturedDistance(distanceKm, capturedInputs) {
  const routeDistance = capturedInputs.find(item => item.source === "route.distance");
  if (!routeDistance) return distanceKm == null;
  return typeof distanceKm === "number" && distanceKm === routeDistance.value;
}

export function createQuoteCommands({ ports, idFactory, clock = () => new Date() }) {
  assertRepositoryPorts(ports);
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required");
  if (typeof clock !== "function") throw new TypeError("clock must be a function");

  async function issueQuote({ actor: actorInput, idempotencyKey, shipmentId, quote: quoteInput }) {
    const actor = actorContext(actorInput, ["admin"]);
    const now = clock();
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("clock must return a valid Date");
    const issuedAt = now.toISOString();
    const quoteFactory = typeof quoteInput === "function" ? quoteInput : null;
    if (!quoteFactory && (!quoteInput || typeof quoteInput !== "object" || !quoteInput.authoritySnapshot)) {
      throw domainError("QUOTE_AUTHORITY_SNAPSHOT_REQUIRED", "A server-built immutable commercial authority snapshot is required.");
    }

    return runIdempotentCommand({
      transaction: ports.transaction,
      idempotency: ports.idempotency,
      actor,
      key: idempotencyKey,
      command: "issue_shipment_quote",
      handler: async tx => {
        const shipment = await ports.shipments.getById(tx, shipmentId);
        if (!shipment) throw domainError("SHIPMENT_NOT_FOUND", "Shipment does not exist.");
        // A trusted server-side factory can reconstruct authority from source
        // records through this exact transaction, avoiding a read-then-write
        // gap between eligibility/pricing approvals and quote persistence.
        const resolvedQuoteInput = quoteFactory
          ? await quoteFactory({ tx, shipment, issuedAt, now: new Date(now.getTime()) })
          : quoteInput;
        if (!resolvedQuoteInput || typeof resolvedQuoteInput !== "object" || !resolvedQuoteInput.authoritySnapshot) {
          throw domainError("QUOTE_AUTHORITY_SNAPSHOT_REQUIRED", "A server-built immutable commercial authority snapshot is required.");
        }
        const authority = resolvedQuoteInput.authoritySnapshot;
        if (authority.serviceCode !== shipment.serviceCode ||
            !sameEndpoint(authority.origin, shipment.origin) ||
            !sameEndpoint(authority.destination, shipment.destination)) {
          throw domainError("QUOTE_AUTHORITY_SHIPMENT_MISMATCH", "The commercial authority snapshot does not match this exact shipment service and endpoints.");
        }
        if (Date.parse(authority.eligibility?.validUntil ?? "") <= now.getTime()) {
          throw domainError("QUOTE_ELIGIBILITY_EXPIRED", "The DEC-047 eligibility evidence expired before quotation issuance.");
        }
        if (!authority.review || authority.review.decision !== "review_completed" || authority.review.openFlagCount !== 0 ||
            !authority.pricing || !authority.money ||
            Date.parse(authority.issuedAt) !== now.getTime() ||
            resolvedQuoteInput.pricingVersion !== authority.pricing.versionId ||
            Date.parse(resolvedQuoteInput.validUntil) !== Date.parse(authority.validUntil) ||
            resolvedQuoteInput.currency !== "NGN" ||
            resolvedQuoteInput.currency !== authority.money.currency ||
            resolvedQuoteInput.totalMinor !== authority.money.totalMinor ||
            !sameLineItems(resolvedQuoteInput.lineItems, [{
              code: "transport_total",
              description: "Total transport charge (including package, weight, applicable PUDO fees and 10% uplift)",
              amountMinor: authority.money.totalMinor,
            }]) ||
            !samePricingInputs(resolvedQuoteInput.pricingInputs, authority.inputs) ||
            !sameCapturedDistance(resolvedQuoteInput.distanceKm, authority.inputs)) {
          throw domainError("QUOTE_AUTHORITY_SNAPSHOT_MISMATCH", "The payable total must match the server-calculated staging NGN amount and immutable pricing authority.");
        }
        if (!["Under Review", "Quoted"].includes(shipment.status)) {
          throw domainError("QUOTE_NOT_ALLOWED", "A quote can be issued only after the shipment has entered Admin review.");
        }

        const current = shipment.quoteId ? await ports.quotes.getCurrent(tx, shipment.quoteId) : null;
        const currentAuthority = current?.authoritySnapshot;
        const nextAuthority = resolvedQuoteInput.authoritySnapshot;
        if (current && Date.parse(current.validUntil) > now.getTime() &&
            current.authoritySnapshot?.policy === "verilyft-staging-quote" &&
            currentAuthority?.money?.policyId === nextAuthority.money?.policyId &&
            currentAuthority?.money?.policyVersion === nextAuthority.money?.policyVersion &&
            currentAuthority?.money?.totalMinor === nextAuthority.money?.totalMinor &&
            currentAuthority?.pricing?.versionId === nextAuthority.pricing?.versionId &&
            currentAuthority?.pricing?.routeSnapshotId === nextAuthority.pricing?.routeSnapshotId &&
            currentAuthority?.eligibility?.decisionId === nextAuthority.eligibility?.decisionId &&
            currentAuthority?.review?.decisionId === nextAuthority.review?.decisionId) {
          return Object.freeze({
            shipmentId, quoteId: shipment.quoteId, revisionId: current.revisionId,
            revisionNumber: current.revisionNumber, totalMinor: current.totalMinor,
            currency: current.currency, status: "Quoted", alreadyIssued: true,
          });
        }
        const revisionNumber = current ? current.revisionNumber + 1 : 1;
        const quoteId = shipment.quoteId ?? idFactory("quote");
        const revision = createQuoteRevisionContract({
          ...resolvedQuoteInput,
          revisionId: idFactory("quote_revision"),
          revisionNumber,
          shipmentId,
          issuedBy: actor,
          issuedAt,
        });

        if (!shipment.quoteId) {
          await ports.quotes.createLineage(tx, quoteId, {
            quoteId, shipmentId, createdBy: actor, createdAt: issuedAt,
          });
        }
        await ports.quotes.appendRevision(tx, quoteId, revision);
        await ports.shipments.update(tx, shipmentId, {
          status: "Quoted", quoteId, updatedAt: issuedAt,
        });
        await ports.events.append(tx, createShipmentEventContract({
          eventId: idFactory("shipment_event"),
          shipmentId,
          eventType: "quote_issued",
          actor,
          occurredAt: issuedAt,
          visibility: ["customer", "admin"],
          summary: `Quote revision ${revisionNumber} issued.`,
          evidenceRefs: [revision.revisionId],
          idempotencyKey,
        }));
        return Object.freeze({ shipmentId, quoteId, revisionId: revision.revisionId, revisionNumber, totalMinor: revision.totalMinor, currency: revision.currency, status: "Quoted" });
      },
    });
  }

  async function acceptQuote({ actor: actorInput, idempotencyKey, shipmentId, quoteRevisionId }) {
    const actor = actorContext(actorInput, ["customer"]);
    const now = clock();
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("clock must return a valid Date");
    const acceptedAt = now.toISOString();

    return runIdempotentCommand({
      transaction: ports.transaction,
      idempotency: ports.idempotency,
      actor,
      key: idempotencyKey,
      command: "accept_shipment_quote",
      handler: async tx => {
        const shipment = await ports.shipments.getById(tx, shipmentId);
        if (!shipment) throw domainError("SHIPMENT_NOT_FOUND", "Shipment does not exist.");
        if (shipment.customerId !== actor.id) throw domainError("FORBIDDEN_OWNER", "Customers may accept only their own shipment quote.");
        if (shipment.status !== "Quoted" || !shipment.quoteId) throw domainError("QUOTE_NOT_ACCEPTABLE", "Shipment has no currently acceptable quote.");
        const current = await ports.quotes.getCurrent(tx, shipment.quoteId);
        if (!current || current.revisionId !== quoteRevisionId) throw domainError("QUOTE_REVISION_STALE", "Only the current quote revision may be accepted.");
        if (current.authoritySnapshot?.policy !== "verilyft-staging-quote" ||
            current.authoritySnapshot?.money?.policyId !== "verilyft-staging-ngn" ||
            current.currency !== "NGN") {
          throw domainError("QUOTE_NOT_ACCEPTABLE", "Only a quote issued under the current staging NGN authority can be accepted.");
        }
        if (Date.parse(current.validUntil) <= now.getTime()) throw domainError("QUOTE_EXPIRED", "This quote has expired.");
        await ports.shipments.update(tx, shipmentId, {
          status: "Awaiting Payment",
          acceptedQuoteRevisionId: current.revisionId,
          quoteAcceptedAt: acceptedAt,
          quoteAcceptedBy: actor,
          updatedAt: acceptedAt,
        });
        await ports.events.append(tx, createShipmentEventContract({
          eventId: idFactory("shipment_event"),
          shipmentId,
          eventType: "quote_accepted",
          actor,
          occurredAt: acceptedAt,
          visibility: ["customer", "admin"],
          summary: "Customer accepted the current quote; payment is now awaited.",
          evidenceRefs: [current.revisionId],
          idempotencyKey,
        }));
        return Object.freeze({ shipmentId, quoteRevisionId: current.revisionId, status: "Awaiting Payment" });
      },
    });
  }

  return Object.freeze({ issueQuote, acceptQuote });
}
