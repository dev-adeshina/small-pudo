/**
 * Immutable commercial-authority snapshot for a canonical shipment quote.
 *
 * This contract records the exact authorities and source references used by
 * an issued revision. It deliberately defines no rates, currency precision,
 * rounding, fee treatment, validity duration, or eligibility policy.
 */
const SERVICE_CODES = new Set(["standard", "express", "scheduled"]);
const ENDPOINT_TYPES = new Set(["address", "pudo"]);

function fail(field, message) {
  throw new TypeError(`${field} ${message}.`);
}

function requiredText(value, field) {
  if (typeof value !== "string" || !value.trim()) fail(field, "is required");
  return value.trim();
}

function iso(value, field) {
  const date = new Date(value);
  if (typeof value !== "string" || Number.isNaN(date.getTime())) fail(field, "must be an ISO-compatible timestamp");
  return date.toISOString();
}

function immutableValue(value, field) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(field, "must contain only finite numbers");
    return value;
  }
  if (Array.isArray(value)) return Object.freeze(value.map((item, index) => immutableValue(item, `${field}[${index}]`)));
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) fail(field, "contains an unsafe property");
      result[key] = immutableValue(item, `${field}.${key}`);
    }
    return Object.freeze(result);
  }
  fail(field, "must contain only plain immutable data");
}

function endpoint(value, field) {
  if (!value || typeof value !== "object" || !ENDPOINT_TYPES.has(value.type)) fail(field, "has an unsupported endpoint type");
  if (value.type === "pudo") {
    return Object.freeze({ type: "pudo", pudoLocationId: requiredText(value.pudoLocationId, `${field}.pudoLocationId`) });
  }
  const snapshot = immutableValue(value, field);
  return Object.freeze({ ...snapshot, type: "address" });
}

function references(value, field) {
  if (!Array.isArray(value) || value.length === 0) fail(field, "must contain at least one reference");
  return Object.freeze([...new Set(value.map((item, index) => requiredText(item, `${field}[${index}]`)))]);
}

/**
 * Validates and freezes the evidence snapshot attached to one immutable quote
 * revision. All timestamps and identities are copied, not re-resolved later.
 */
export function createQuoteAuthoritySnapshot(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("authoritySnapshot", "is required");
  if (!SERVICE_CODES.has(input.serviceCode)) fail("serviceCode", "is unsupported");

  const eligibility = input.eligibility;
  if (!eligibility || eligibility.outcome !== "eligible") fail("eligibility", "must contain a positive exact DEC-047 decision");
  if (eligibility.serviceCode !== input.serviceCode) fail("eligibility.serviceCode", "must match the requested service");
  const origin = endpoint(input.origin, "origin");
  const destination = endpoint(input.destination, "destination");
  // Address endpoints are not quote-authorisable until authoritative
  // address-to-operational-point mapping is implemented and approved.
  if (origin.type === "address" || destination.type === "address") {
    fail("eligibility.endpoints", "cannot authorise address endpoints before approved address-to-operational-point mapping exists");
  }
  if (eligibility.origin?.type !== origin.type || eligibility.destination?.type !== destination.type) {
    fail("eligibility.endpoints", "must match the exact shipment endpoints");
  }
  if (origin.type === "pudo" && eligibility.origin.pudoLocationId !== origin.pudoLocationId) {
    fail("eligibility.origin", "must reference the exact origin PUDO");
  }
  if (destination.type === "pudo" && eligibility.destination.pudoLocationId !== destination.pudoLocationId) {
    fail("eligibility.destination", "must reference the exact destination PUDO");
  }

  const reviewInput = input.review;
  if (!reviewInput || typeof reviewInput !== "object" || reviewInput.decision !== "review_completed") {
    fail("review", "must contain the completed Admin review decision");
  }
  if (!Number.isSafeInteger(reviewInput.openFlagCount) || reviewInput.openFlagCount !== 0) {
    fail("review.openFlagCount", "must be zero before quotation issuance");
  }
  if (!Array.isArray(reviewInput.resolvedFlagReferences)) {
    fail("review.resolvedFlagReferences", "must be an array of attributable resolution references");
  }
  const review = Object.freeze({
    decisionId: requiredText(reviewInput.decisionId, "review.decisionId"),
    decision: "review_completed",
    reviewedBy: requiredText(reviewInput.reviewedBy, "review.reviewedBy"),
    reviewedAt: iso(reviewInput.reviewedAt, "review.reviewedAt"),
    openFlagCount: 0,
    resolvedFlagReferences: Object.freeze(reviewInput.resolvedFlagReferences.map((item, index) =>
      requiredText(item, `review.resolvedFlagReferences[${index}]`)
    )),
  });

  const pricing = input.pricing;
  if (!pricing || typeof pricing !== "object") fail("pricing", "approval snapshot is required");
  requiredText(pricing.definitionId, "pricing.definitionId");
  requiredText(pricing.versionId, "pricing.versionId");
  requiredText(pricing.approvedBy, "pricing.approvedBy");
  iso(pricing.approvedAt, "pricing.approvedAt");
  const pricingPublishedAt = iso(pricing.publishedAt, "pricing.publishedAt");
  const terms = input.terms;
  if (!terms || typeof terms !== "object") fail("terms", "approval snapshot is required");
  requiredText(terms.termsId, "terms.termsId");
  if (typeof terms.currency !== "string" || !/^[A-Z]{3}$/.test(terms.currency)) fail("terms.currency", "must be an approved three-letter currency code");
  requiredText(terms.approvedBy, "terms.approvedBy");
  iso(terms.approvedAt, "terms.approvedAt");
  if (terms.serviceCode !== input.serviceCode) fail("terms.serviceCode", "must match the requested service");
  if (terms.pricingDefinitionId !== pricing.definitionId || terms.pricingVersionId !== pricing.versionId) {
    fail("terms.pricingVersion", "must match the exact approved pricing definition and version");
  }

  // The calculation engine's rounded display total is not sufficient issuance
  // authority. Persist a separately approved conversion/allocation record that
  // binds the payable minor-unit line items and total without defining a formula.
  const moneyInput = input.money;
  if (!moneyInput || typeof moneyInput !== "object") fail("money", "requires an independently approved minor-unit allocation record");
  if (moneyInput.currency !== terms.currency) fail("money.currency", "must match the approved DEC-048 currency");
  if (!Number.isSafeInteger(moneyInput.decimalPlaces) || moneyInput.decimalPlaces < 0) {
    fail("money.decimalPlaces", "must be a non-negative integer explicitly captured by the approved allocation record");
  }
  if (!Number.isSafeInteger(moneyInput.totalMinor) || moneyInput.totalMinor < 0) {
    fail("money.totalMinor", "must be a non-negative safe integer");
  }
  if (!Array.isArray(moneyInput.lineItems) || moneyInput.lineItems.length === 0) {
    fail("money.lineItems", "must contain the approved itemized minor-unit amounts");
  }
  const moneyLineItems = moneyInput.lineItems.map((item, index) => {
    if (!item || typeof item !== "object") fail(`money.lineItems[${index}]`, "is invalid");
    if (!Number.isSafeInteger(item.amountMinor) || item.amountMinor < 0) {
      fail(`money.lineItems[${index}].amountMinor`, "must be a non-negative safe integer");
    }
    return Object.freeze({
      code: requiredText(item.code, `money.lineItems[${index}].code`),
      description: requiredText(item.description, `money.lineItems[${index}].description`),
      amountMinor: item.amountMinor,
    });
  });
  const itemizedTotalMinor = moneyLineItems.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n);
  if (itemizedTotalMinor !== BigInt(moneyInput.totalMinor)) {
    fail("money.totalMinor", "must equal the exact sum of approved minor-unit line items");
  }
  const money = Object.freeze({
    currency: moneyInput.currency,
    decimalPlaces: moneyInput.decimalPlaces,
    totalMinor: moneyInput.totalMinor,
    lineItems: Object.freeze(moneyLineItems),
    allocationPolicyId: requiredText(moneyInput.allocationPolicyId, "money.allocationPolicyId"),
    allocationPolicyVersion: requiredText(moneyInput.allocationPolicyVersion, "money.allocationPolicyVersion"),
    approvedBy: requiredText(moneyInput.approvedBy, "money.approvedBy"),
    approvedAt: iso(moneyInput.approvedAt, "money.approvedAt"),
    approvalReferences: references(moneyInput.approvalReferences, "money.approvalReferences"),
  });

  if (!Array.isArray(input.inputs) || input.inputs.length === 0) fail("inputs", "must contain the trusted inputs used for calculation");
  const seenInputs = new Set();
  const inputs = input.inputs.map((item, index) => {
    const key = requiredText(item?.key, `inputs[${index}].key`);
    if (seenInputs.has(key)) fail(`inputs[${index}].key`, "must be unique");
    seenInputs.add(key);
    return Object.freeze({
      key,
      source: requiredText(item.source, `inputs[${index}].source`),
      value: immutableValue(item.value, `inputs[${index}].value`),
      unit: requiredText(item.unit, `inputs[${index}].unit`),
      provenanceReferences: references(item.provenanceReferences, `inputs[${index}].provenanceReferences`),
      recordedAt: iso(item.recordedAt, `inputs[${index}].recordedAt`),
      recordedBy: requiredText(item.recordedBy, `inputs[${index}].recordedBy`),
    });
  });

  const issuedAt = iso(input.issuedAt, "issuedAt");
  const validUntil = iso(input.validUntil, "validUntil");
  const handoverDeadline = iso(input.handoverDeadline, "handoverDeadline");
  const eligibilityApprovedAt = iso(eligibility.approvedAt, "eligibility.approvedAt");
  const eligibilityValidUntil = iso(eligibility.validUntil, "eligibility.validUntil");
  const pricingApprovedAt = iso(pricing.approvedAt, "pricing.approvedAt");
  const termsApprovedAt = iso(terms.approvedAt, "terms.approvedAt");
  if ([review.reviewedAt, eligibilityApprovedAt, pricingApprovedAt, pricingPublishedAt, termsApprovedAt, money.approvedAt].some(value => Date.parse(value) > Date.parse(issuedAt))) {
    fail("approvals", "must predate or coincide with quotation issuance");
  }
  if (Date.parse(eligibilityValidUntil) <= Date.parse(issuedAt)) fail("eligibility.validUntil", "must be current at quotation issuance");
  if (Date.parse(validUntil) <= Date.parse(issuedAt)) fail("validUntil", "must be later than issuedAt");
  if (Date.parse(handoverDeadline) <= Date.parse(issuedAt)) fail("handoverDeadline", "must be later than issuedAt");

  return Object.freeze({
    schemaVersion: 1,
    serviceCode: input.serviceCode,
    origin,
    destination,
    review,
    eligibility: immutableValue({
      decisionId: requiredText(eligibility.decisionId, "eligibility.decisionId"),
      outcome: "eligible",
      serviceCode: eligibility.serviceCode,
      origin: eligibility.origin,
      destination: eligibility.destination,
      approvedBy: requiredText(eligibility.approvedBy, "eligibility.approvedBy"),
      approvedAt: iso(eligibility.approvedAt, "eligibility.approvedAt"),
      validUntil: iso(eligibility.validUntil, "eligibility.validUntil"),
      evidenceReferences: references(eligibility.evidenceReferences, "eligibility.evidenceReferences"),
    }, "eligibility"),
    pricing: immutableValue(pricing, "pricing"),
    terms: immutableValue(terms, "terms"),
    money,
    inputs: Object.freeze(inputs),
    issuedAt,
    validUntil,
    handoverDeadline,
  });
}
