import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";

/**
 * All staging shipment and transport-pricing operations must share the
 * explicitly selected shipment Firestore app/database. Never silently
 * fall back to the default Admin Firestore instance.
 */
export function createStagingShipmentServices() {
  const runtime = createShipmentFirestoreRuntime();
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
  return {
    runtime,
    transportPricingStore: createTransportPricingStore(runtime.db),
  };
}
