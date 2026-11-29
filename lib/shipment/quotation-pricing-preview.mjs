const ROUNDING_MODES = new Set(["none", "half_up", "half_even", "ceil", "floor"]);
const SERVICE_CODES = new Set(["standard", "express", "scheduled"]);

function finite(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(label + " must be a finite number.");
  }
}

function isoTimestamp(value) {
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value && typeof value === "object" && typeof value.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

export function roundApprovedPricingTotal(value, terms) {
  finite(value, "Pricing total");
  if (!terms || typeof terms !== "object") throw new TypeError("Approved DEC-048 terms are required.");
  const { roundingMode, decimalPlaces, roundingStage } = terms;
  if (!ROUNDING_MODES.has(roundingMode)) throw new TypeError("Approved rounding mode is unsupported.");
  if (!Number.isSafeInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
    throw new TypeError("Approved decimal places are invalid.");
  }
  if (roundingStage !== "total_only") throw new TypeError("Only approved total-only rounding is supported.");
  if (roundingMode === "none" && decimalPlaces !== 0) {
    throw new TypeError("No-rounding terms must specify zero decimal places.");
  }
  const scale = 10 ** decimalPlaces;
  const scaled = value * scale;
  if (!Number.isFinite(scaled) || Math.abs(scaled) > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("Scaled pricing total is outside the safely representable range.");
  }
  let rounded;
  switch (roundingMode) {
    case "none":
      if (!Number.isInteger(scaled)) throw new TypeError("The configured total requires rounding but approved terms prohibit rounding.");
      rounded = scaled;
      break;
    case "ceil":
      rounded = Math.ceil(scaled - Number.EPSILON * Math.max(1, Math.abs(scaled)));
      break;
    case "floor":
      rounded = Math.floor(scaled + Number.EPSILON * Math.max(1, Math.abs(scaled)));
      break;
    case "half_up": {
      const magnitude = Math.abs(scaled);
      const whole = Math.floor(magnitude);
      const fraction = magnitude - whole;
      const next = fraction >= 0.5 - Number.EPSILON * Math.max(1, magnitude) ? whole + 1 : whole;
      rounded = Math.sign(scaled) * next;
      break;
    }
    case "half_even": {
      const magnitude = Math.abs(scaled);
      const whole = Math.floor(magnitude);
      const fraction = magnitude - whole;
      const tolerance = Number.EPSILON * Math.max(1, magnitude) * 2;
      const next = fraction > 0.5 + tolerance
        ? whole + 1
        : fraction < 0.5 - tolerance
          ? whole
          : whole % 2 === 0 ? whole : whole + 1;
      rounded = Math.sign(scaled) * next;
      break;
    }
  }
  const result = rounded / scale;
  finite(result, "Rounded pricing total");
  return result;
}

/**
 * Formats an engine result for a read-only Admin preview.
 * It deliberately preserves the engine's non-authoritative status and never
 * creates quote line items or minor-unit amounts.
 */
export function createQuotationPricingPreview({ serviceCode, terms, evaluation, configuration, inputValues = {}, inputProvenance = {} }) {
  if (!SERVICE_CODES.has(serviceCode)) throw new TypeError("A supported requested service level is required.");
  if (!terms || terms.status !== "approved" || terms.serviceCode !== serviceCode) {
    throw new TypeError("Current approved DEC-048 terms for the requested service are required.");
  }
  if (!evaluation || evaluation.authority !== "non_authoritative" ||
      evaluation.serviceCode !== serviceCode) {
    throw new TypeError("A matching non-authoritative pricing-engine result is required.");
  }
  if (typeof terms.currency !== "string" || !/^[A-Z]{3}$/.test(terms.currency)) {
    throw new TypeError("Approved currency is invalid.");
  }
  if (evaluation.unit !== terms.currency) {
    throw new TypeError("Pricing expression result unit must match the approved currency.");
  }
  finite(evaluation.total, "Pricing total");
  if (evaluation.total < 0) throw new TypeError("A customer quotation total cannot be negative.");
  if (!Array.isArray(evaluation.components) || evaluation.components.length === 0) {
    throw new TypeError("At least one calculated pricing component is required.");
  }
  for (const component of evaluation.components) {
    finite(component.value, "Pricing component");
    if (component.value < 0) throw new TypeError("A customer quotation component cannot be negative.");
    if (component.unit !== terms.currency) {
      throw new TypeError("Every pricing component must use the approved currency.");
    }
  }
  if (!configuration || configuration.serviceCode !== serviceCode || !Array.isArray(configuration.inputs)) {
    throw new TypeError("The exact approved pricing configuration is required.");
  }
  const roundedTotal = roundApprovedPricingTotal(evaluation.total, terms);
  const pricingInputs = configuration.inputs.map((definition) => Object.freeze({
    key: definition.key,
    source: definition.source ?? null,
    unit: definition.unit,
    required: definition.required,
    value: Object.prototype.hasOwnProperty.call(inputValues, definition.key)
      ? inputValues[definition.key]
      : null,
    provenance: inputProvenance[definition.key] ?? null,
  }));
  return Object.freeze({
    status: "ready_for_commercial_review",
    authority: "non_authoritative",
    serviceCode,
    pricingDefinitionId: terms.pricingDefinitionId,
    pricingVersionId: terms.pricingVersionId,
    pricingVersionNumber: terms.pricingVersionNumber,
    termsApprovedBy: terms.approvedBy,
    termsApprovedAt: isoTimestamp(terms.approvedAt),
    currency: terms.currency,
    taxTreatment: terms.taxTreatment,
    surchargeTreatment: terms.surchargeTreatment,
    discountTreatment: terms.discountTreatment,
    feeTreatment: terms.feeTreatment,
    roundingMode: terms.roundingMode,
    decimalPlaces: terms.decimalPlaces,
    roundingStage: terms.roundingStage,
    quoteValidityMinutes: terms.quoteValidityMinutes,
    handoverWindowMinutes: terms.handoverWindowMinutes,
    pricingInputs: Object.freeze(pricingInputs),
    components: Object.freeze(evaluation.components.map((component) => Object.freeze({
      key: component.key,
      label: component.label,
      unroundedAmount: component.value,
      unit: component.unit,
    }))),
    unroundedTotal: evaluation.total,
    roundedTotal,
    explanation: "Read-only pricing preview from the exact published and approved pricing version and current DEC-048 terms. This is not an issued quotation and contains no customer-payable minor-unit total.",
  });
}
