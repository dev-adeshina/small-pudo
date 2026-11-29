import { createQuoteAuthoritySnapshot } from "./quote-authority-snapshot.mjs";

function fail(code, message) {
  const error = new TypeError(message);
  error.code = code;
  throw error;
}

function toIso(value, label) {
  const date = value instanceof Date
    ? value
    : value && typeof value === "object" && typeof value.toDate === "function"
      ? value.toDate()
      : new Date(value);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", label + " must be a valid attributable timestamp.");
  }
  return date.toISOString();
}

function addMinutes(timestamp, minutes, label) {
  if (!Number.isSafeInteger(minutes) || minutes < 1) fail("QUOTE_AUTHORITY_INCOMPLETE", label + " must be an approved positive integer duration.");
  const value = Date.parse(timestamp);
  if (!Number.isFinite(value)) fail("QUOTE_AUTHORITY_INCOMPLETE", "A valid quotation issue timestamp is required.");
  return new Date(value + minutes * 60_000).toISOString();
}

/**
 * Joins independently resolved server authorities into the canonical quote
 * command payload. It never derives money from the pricing preview: the
 * separately approved allocation record supplies the payable minor units.
 */
export function buildIssuableQuoteFromAuthority({
  shipment,
  review,
  eligibility,
  terms,
  termsId,
  pricingPreview,
  moneyAllocation,
  issuedAt,
}) {
  if (!shipment || typeof shipment !== "object") fail("QUOTE_AUTHORITY_INCOMPLETE", "The canonical shipment is required.");
  if (!review || !eligibility || !terms || !pricingPreview || !moneyAllocation) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", "Completed review, positive eligibility, approved pricing and terms, a ready calculation preview, and an independent money-allocation approval are all required.");
  }
  if (eligibility.eligible !== true || eligibility.outcome !== "eligible") {
    fail("QUOTE_ELIGIBILITY_NOT_POSITIVE", "Only a current positive DEC-047 eligible decision can authorise quotation issuance.");
  }
  if (pricingPreview.status !== "ready_for_commercial_review" ||
      pricingPreview.authority !== "non_authoritative" ||
      pricingPreview.serviceCode !== shipment.serviceCode ||
      pricingPreview.pricingDefinitionId !== terms.pricingDefinitionId ||
      pricingPreview.pricingVersionId !== terms.pricingVersionId) {
    fail("QUOTE_PRICING_PREVIEW_NOT_READY", "The read-only pricing preview must match the exact approved service, definition and version.");
  }
  if (typeof issuedAt !== "string" || Number.isNaN(Date.parse(issuedAt))) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", "A valid server issue timestamp is required.");
  }
  if (!Array.isArray(pricingPreview.pricingInputs) || pricingPreview.pricingInputs.length === 0) {
    fail("QUOTE_AUTHORITY_INCOMPLETE", "The trusted calculation inputs and provenance are required.");
  }

  const usedPricingInputs = pricingPreview.pricingInputs.filter((item) => {
    if (item.value === null || item.value === undefined) {
      if (item.required) fail("QUOTE_PRICING_INPUT_MISSING", "A required approved pricing input is missing.");
      return false;
    }
    return true;
  });
  const capturedInputs = usedPricingInputs.map((item) => {
    const provenance = item.provenance;
    if (!provenance || !Array.isArray(provenance.documentReferences) || provenance.documentReferences.length === 0) {
      fail("QUOTE_INPUT_PROVENANCE_MISSING", "Every calculation input must have attributable source-document references.");
    }
    return {
      key: item.key,
      source: item.source,
      value: item.value,
      unit: item.unit,
      provenanceReferences: provenance.documentReferences,
      recordedAt: toIso(provenance.recordedAt ?? provenance.measuredOn, `Calculation input ${item.key} recordedAt`),
      recordedBy: provenance.recordedBy,
    };
  });
  if (!capturedInputs.length) fail("QUOTE_AUTHORITY_INCOMPLETE", "At least one trusted calculation input must be captured.");

  const validUntil = addMinutes(issuedAt, terms.quoteValidityMinutes, "Approved quote validity");
  const handoverDeadline = addMinutes(issuedAt, terms.handoverWindowMinutes, "Approved physical handover window");
  if (moneyAllocation.decimalPlaces !== terms.decimalPlaces) {
    fail("QUOTE_MONEY_PRECISION_MISMATCH", "The independently approved allocation precision must match approved DEC-048 decimal precision.");
  }
  const money = {
    currency: moneyAllocation.currency,
    decimalPlaces: moneyAllocation.decimalPlaces,
    totalMinor: moneyAllocation.totalMinor,
    lineItems: moneyAllocation.lineItems,
    allocationPolicyId: moneyAllocation.allocationPolicyId,
    allocationPolicyVersion: moneyAllocation.allocationPolicyVersion,
    approvedBy: moneyAllocation.approvedBy,
    approvedAt: toIso(moneyAllocation.approvedAt, "Money allocation approval timestamp"),
    approvalReferences: moneyAllocation.approvalReferences,
  };

  const authoritySnapshot = createQuoteAuthoritySnapshot({
    serviceCode: shipment.serviceCode,
    origin: shipment.origin,
    destination: shipment.destination,
    review: { ...review, reviewedAt: toIso(review.reviewedAt, "Admin review timestamp") },
    eligibility: {
      decisionId: eligibility.recordId,
      outcome: eligibility.outcome,
      serviceCode: shipment.serviceCode,
      origin: shipment.origin,
      destination: shipment.destination,
      approvedBy: eligibility.decidedBy,
      approvedAt: toIso(eligibility.decidedAt, "DEC-047 approval timestamp"),
      validUntil: toIso(eligibility.validUntil, "DEC-047 validity end"),
      evidenceReferences: eligibility.evidenceReferences,
    },
    pricing: {
      definitionId: terms.pricingDefinitionId,
      versionId: terms.pricingVersionId,
      approvedBy: terms.pricingApprovedBy,
      approvedAt: toIso(terms.pricingApprovedAt, "Pricing approval timestamp"),
      publishedAt: toIso(terms.pricingPublishedAt, "Pricing publication timestamp"),
    },
    terms: {
      termsId,
      serviceCode: terms.serviceCode,
      pricingDefinitionId: terms.pricingDefinitionId,
      pricingVersionId: terms.pricingVersionId,
      currency: terms.currency,
      approvedBy: terms.approvedBy,
      approvedAt: toIso(terms.approvedAt, "DEC-048 approval timestamp"),
    },
    money,
    inputs: capturedInputs,
    issuedAt,
    validUntil,
    handoverDeadline,
  });

  const pricingInputs = Object.fromEntries(capturedInputs.map((item) => [item.key, item.value]));
  const routeDistance = capturedInputs.find((item) => item.source === "route.distance");
  return Object.freeze({
    currency: money.currency,
    lineItems: money.lineItems,
    totalMinor: money.totalMinor,
    pricingInputs: Object.freeze(pricingInputs),
    pricingVersion: terms.pricingVersionId,
    ...(routeDistance ? { distanceKm: routeDistance.value } : {}),
    validUntil,
    authoritySnapshot,
  });
}
