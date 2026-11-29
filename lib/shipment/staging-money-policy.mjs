/**
 * Staging money policy for payable shipment quotations.
 *
 * NGN is represented to two decimal places. The final calculated transport
 * total is rounded once using decimal half-up, then converted to Paystack's
 * integer kobo amount. Do not round individual pricing components.
 */
export const STAGING_MONEY_POLICY = Object.freeze({
  id: "verilyft-staging-ngn",
  version: 1,
  currency: "NGN",
  decimalPlaces: 2,
  rounding: "half_up",
  minorUnitsPerMajor: 100,
  paymentProvider: "paystack",
});

function decimalParts(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError("The final transport total must be a finite non-negative number.");
  }
  const raw = String(value);
  const match = /^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!match) throw new TypeError("The final transport total is not a supported decimal value.");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(exponent)) throw new TypeError("The final transport total exponent is invalid.");
  return {
    coefficient: BigInt((match[1] + fraction).replace(/^0+(?=\d)/, "")),
    scale: fraction.length - exponent,
  };
}

/** Decimal half-up conversion without binary floating-point tie errors. */
export function roundMajorToMinor(amount, decimalPlaces = STAGING_MONEY_POLICY.decimalPlaces) {
  if (!Number.isSafeInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
    throw new TypeError("Decimal places must be an integer from 0 to 6.");
  }
  const { coefficient, scale } = decimalParts(amount);
  const shift = decimalPlaces - scale;
  let rounded;
  if (shift >= 0) {
    rounded = coefficient * (10n ** BigInt(shift));
  } else {
    const divisor = 10n ** BigInt(-shift);
    const quotient = coefficient / divisor;
    const remainder = coefficient % divisor;
    rounded = quotient + (remainder * 2n >= divisor ? 1n : 0n);
  }
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("The payable minor-unit amount exceeds the safe integer limit.");
  }
  return Number(rounded);
}

export function createStagingPayableMoney(totalTransportCharge) {
  const totalMinor = roundMajorToMinor(totalTransportCharge);
  return Object.freeze({
    policyId: STAGING_MONEY_POLICY.id,
    policyVersion: STAGING_MONEY_POLICY.version,
    currency: STAGING_MONEY_POLICY.currency,
    decimalPlaces: STAGING_MONEY_POLICY.decimalPlaces,
    rounding: STAGING_MONEY_POLICY.rounding,
    majorUnitTotal: totalMinor / STAGING_MONEY_POLICY.minorUnitsPerMajor,
    totalMinor,
    paymentProvider: STAGING_MONEY_POLICY.paymentProvider,
    minorUnitName: "kobo",
    minorUnitsPerMajor: STAGING_MONEY_POLICY.minorUnitsPerMajor,
  });
}
