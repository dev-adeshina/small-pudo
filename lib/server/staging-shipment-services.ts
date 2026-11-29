import { FieldValue } from "firebase-admin/firestore";

import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";
import { createTransportPricingStore } from "@/lib/server/transport-pricing-store";
import { createShipmentFirestoreRuntime } from "@/lib/shipment/firestore-runtime.mjs";
import { createStagingPudoNetworkConnectionStore } from "@/lib/server/pudo-network-connection-store";

/**
 * All staging shipment, DEC-047 and transport-pricing operations must share
 * the explicitly selected shipment Firestore app/database. Never silently
 * fall back to the default Admin Firestore instance.
 */
export function createStagingShipmentServices() {
  const runtime = createShipmentFirestoreRuntime();
  if (!process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID !== runtime.config.projectId) {
    throw new Error("Admin authentication and shipment data must use the same explicitly configured Firebase project.");
  }
  return {
    runtime,
    readinessStore: createCommercialQuotationReadinessStore({
      db: runtime.db,
      serverTimestamp: () => FieldValue.serverTimestamp(),
    }),
    transportPricingStore: createTransportPricingStore(runtime.db),
    pudoNetworkConnectionStore: createStagingPudoNetworkConnectionStore(runtime.db),
  };
}
