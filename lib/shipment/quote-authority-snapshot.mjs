/**
 * Immutable authority snapshot for the redesigned staging shipment quote.
 *
 * This is deliberately independent of the legacy DEC-048 commercial-terms and
 * line-item allocation model. Staging uses its own owner-approved NGN policy.
 */
const SERVICE_CODES = new Set(["standard", "express", "scheduled"]);

function fail(field, message) { throw new TypeError(`${field} ${message}.`); }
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
function references(value, field) {
  if (!Array.isArray(value) || value.length === 0) fail(field, "must contain at least one reference");
  return Object.freeze([...new Set(value.map((item, index) => requiredText(item, `${field}[${index}]`)))]);
}
function endpoint(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(field, "must be a persisted shipment endpoint");
  if (value.type === "pudo") {
    return Object.freeze({ type: "pudo", pudoLocationId: requiredText(value.pudoLocationId, `${field}.pudoLocationId`) });
  }
  if (value.type !== "address") fail(field, "must be a PUDO or address endpoint");
  const addressId = requiredText(value.addressId, `${field}.addressId`);
  const operationalPudoLocationId = requiredText(value.operationalPudoLocationId, `${field}.operationalPudoLocationId`);
  const geo = value.geo;
  if (!geo || typeof geo !== "object" || typeof geo.latitude !== "number" || !Number.isFinite(geo.latitude) ||
      geo.latitude < -90 || geo.latitude > 90 || typeof geo.longitude !== "number" || !Number.isFinite(geo.longitude) ||
      geo.longitude < -180 || geo.longitude > 180) {
    fail(`${field}.geo`, "must retain the confirmed map coordinates");
  }
  const confirmedGeo = immutableValue({
    latitude: geo.latitude, longitude: geo.longitude,
    candidateId: requiredText(geo.candidateId, `${field}.geo.candidateId`),
    provider: requiredText(geo.provider, `${field}.geo.provider`),
    formattedAddress: typeof geo.formattedAddress === "string" ? geo.formattedAddress : "",
    confirmedAt: geo.confirmedAt ?? null,
    confirmedBy: geo.confirmedBy ?? null,
  }, `${field}.geo`);
  const selection = value.operationalPudoSelection;
  if (!selection || typeof selection !== "object" || selection.locationId !== operationalPudoLocationId ||
      typeof selection.provider !== "string" || !selection.provider.trim() ||
      !Array.isArray(selection.evidenceReferences) || selection.evidenceReferences.length === 0) {
    fail(`${field}.operationalPudoSelection`, "must retain the exact operational PUDO mapping and its route evidence");
  }
  return Object.freeze({
    type: "address", addressId,
    country: requiredText(value.country, `${field}.country`),
    state: requiredText(value.state, `${field}.state`),
    city: requiredText(value.city, `${field}.city`),
    addressDescription: requiredText(value.addressDescription, `${field}.addressDescription`),
    operationalPudoLocationId, geo: confirmedGeo,
    operationalPudoSelection: immutableValue(selection, `${field}.operationalPudoSelection`),
  });
}
function endpointPudoLocationId(value) {
  return value.type === "pudo" ? value.pudoLocationId : value.operationalPudoLocationId;
}

export function createQuoteAuthoritySnapshot(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("authoritySnapshot", "is required");
  if (!SERVICE_CODES.has(input.serviceCode)) fail("serviceCode", "is unsupported");
  const origin = endpoint(input.origin, "origin");
  const destination = endpoint(input.destination, "destination");
  if (endpointPudoLocationId(origin) === endpointPudoLocationId(destination)) {
    fail("origin/destination", "must map to two different operational PUDO locations");
  }

  const reviewInput = input.review;
  if (!reviewInput || reviewInput.decision !== "review_completed" ||
      !Number.isSafeInteger(reviewInput.openFlagCount) || reviewInput.openFlagCount !== 0 ||
      !Array.isArray(reviewInput.resolvedFlagReferences)) {
    fail("review", "must be completed with zero open flags");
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

  const eligibilityInput = input.eligibility;
  if (!eligibilityInput || eligibilityInput.outcome !== "eligible" ||
      eligibilityInput.serviceCode !== input.serviceCode ||
      eligibilityInput.origin?.type !== "pudo" ||
      eligibilityInput.origin.pudoLocationId !== endpointPudoLocationId(origin) ||
      eligibilityInput.destination?.type !== "pudo" ||
      eligibilityInput.destination.pudoLocationId !== endpointPudoLocationId(destination)) {
    fail("eligibility", "must be a positive PUDO operational evaluation for this exact service and endpoints");
  }
  const eligibility = Object.freeze({
    decisionId: requiredText(eligibilityInput.decisionId, "eligibility.decisionId"),
    outcome: "eligible",
    serviceCode: eligibilityInput.serviceCode,
    origin: immutableValue(eligibilityInput.origin, "eligibility.origin"),
    destination: immutableValue(eligibilityInput.destination, "eligibility.destination"),
    evaluatedBy: requiredText(eligibilityInput.evaluatedBy, "eligibility.evaluatedBy"),
    evaluatedAt: iso(eligibilityInput.evaluatedAt, "eligibility.evaluatedAt"),
    validUntil: iso(eligibilityInput.validUntil, "eligibility.validUntil"),
    evidenceReferences: references(eligibilityInput.evidenceReferences, "eligibility.evidenceReferences"),
  });

  const pricingInput = input.pricing;
  if (!pricingInput || typeof pricingInput !== "object" || !pricingInput.calculation || typeof pricingInput.calculation !== "object") {
    fail("pricing", "snapshot and immutable calculation are required");
  }
  const suppliedServiceOptions = pricingInput.serviceOptions ?? pricingInput.calculation.serviceOptions ?? {};
  if (!suppliedServiceOptions || typeof suppliedServiceOptions !== "object" || Array.isArray(suppliedServiceOptions) ||
      Object.keys(suppliedServiceOptions).some(key => !["originProviderHandover", "destinationProviderHandover"].includes(key))) {
    fail("pricing.serviceOptions", "contains unsupported provider handover fields");
  }
  const serviceOptions = {
    originProviderHandover: suppliedServiceOptions.originProviderHandover ?? "provider_pickup",
    destinationProviderHandover: suppliedServiceOptions.destinationProviderHandover ?? "provider_delivery",
  };
  if (!["provider_pickup", "pudo_dispatch"].includes(serviceOptions.originProviderHandover) ||
      !["provider_delivery", "pudo_collection"].includes(serviceOptions.destinationProviderHandover)) {
    fail("pricing.serviceOptions", "contains an unsupported provider handover choice");
  }
  const calculation = immutableValue({ ...pricingInput.calculation, serviceOptions }, "pricing.calculation");
  const pricing = immutableValue({
    profileId: requiredText(pricingInput.profileId, "pricing.profileId"),
    profileName: requiredText(pricingInput.profileName, "pricing.profileName"),
    versionId: requiredText(pricingInput.versionId, "pricing.versionId"),
    versionNumber: pricingInput.versionNumber ?? null,
    routeProvider: requiredText(pricingInput.routeProvider, "pricing.routeProvider"),
    routeSnapshotId: requiredText(pricingInput.routeSnapshotId, "pricing.routeSnapshotId"),
    routeSnapshotReference: requiredText(pricingInput.routeSnapshotReference, "pricing.routeSnapshotReference"),
    publishedAt: iso(pricingInput.publishedAt, "pricing.publishedAt"),
    serviceOptions,
    calculation,
  }, "pricing");

  const moneyInput = input.money;
  if (!moneyInput || moneyInput.policyId !== "verilyft-staging-ngn" ||
      moneyInput.policyVersion !== 1 || moneyInput.currency !== "NGN" ||
      moneyInput.decimalPlaces !== 2 || moneyInput.rounding !== "half_up" ||
      moneyInput.minorUnitsPerMajor !== 100 || moneyInput.paymentProvider !== "paystack" ||
      !Number.isSafeInteger(moneyInput.totalMinor) || moneyInput.totalMinor < 0 ||
      !Number.isFinite(moneyInput.majorUnitTotal) || moneyInput.majorUnitTotal < 0 ||
      Math.round(moneyInput.majorUnitTotal * 100) !== moneyInput.totalMinor) {
    fail("money", "does not match the approved staging NGN/Paystack money policy");
  }
  const money = Object.freeze({
    policyId: moneyInput.policyId,
    policyVersion: moneyInput.policyVersion,
    currency: "NGN",
    decimalPlaces: 2,
    rounding: "half_up",
    majorUnitTotal: moneyInput.majorUnitTotal,
    totalMinor: moneyInput.totalMinor,
    minorUnitName: "kobo",
    minorUnitsPerMajor: 100,
    paymentProvider: "paystack",
  });

  if (!Array.isArray(input.inputs) || input.inputs.length === 0) fail("inputs", "must contain trusted calculation inputs");
  const seen = new Set();
  const inputs = input.inputs.map((item, index) => {
    const key = requiredText(item?.key, `inputs[${index}].key`);
    if (seen.has(key)) fail(`inputs[${index}].key`, "must be unique");
    seen.add(key);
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
  const eligibilityValidUntil = Date.parse(eligibility.validUntil);
  if (Date.parse(review.reviewedAt) > Date.parse(issuedAt) ||
      Date.parse(eligibility.evaluatedAt) > Date.parse(issuedAt) ||
      Date.parse(pricing.publishedAt) > Date.parse(issuedAt)) {
    fail("approvals", "must predate or coincide with quote issuance");
  }
  if (eligibilityValidUntil <= Date.parse(issuedAt)) fail("eligibility.validUntil", "must still be current at quote issuance");
  if (Date.parse(validUntil) - Date.parse(issuedAt) !== 30 * 60_000) {
    fail("validUntil", "must be exactly 30 minutes after issuance under the staging quote policy");
  }

  return Object.freeze({
    schemaVersion: 2,
    policy: "verilyft-staging-quote",
    serviceCode: input.serviceCode,
    origin,
    destination,
    review,
    eligibility,
    pricing,
    money,
    inputs: Object.freeze(inputs),
    issuedAt,
    validUntil,
    negotiation: Object.freeze({
      mode: "chat_negotiation_requires_admin_revision",
      validityMinutesWithoutNegotiation: 30,
      chatDoesNotChangePriceOrExtendValidity: true,
    }),
  });
}
