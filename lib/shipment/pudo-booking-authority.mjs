export const REQUIRED_PUDO_BOOKING_CAPABILITIES = Object.freeze([
  "parcel_handover",
  "custody_acceptance",
]);

/**
 * Canonical staging PUDO authority for customer shipment selection/booking.
 * The legacy pudoLocationVerifications collection is intentionally not read:
 * Admin approval, activation and partner-account approval are authoritative.
 */
export function hasPudoBookingAuthority({
  lifecycle,
  activationStatus,
  approvalStatus,
  partnerAccountStatus,
  capabilities,
}, requiredCapabilities = REQUIRED_PUDO_BOOKING_CAPABILITIES) {
  if (lifecycle !== "active" ||
      activationStatus !== "active" ||
      approvalStatus !== "approved" ||
      partnerAccountStatus !== "approved" ||
      !Array.isArray(capabilities)) return false;
  return requiredCapabilities.every((required) => capabilities.includes(required));
}
