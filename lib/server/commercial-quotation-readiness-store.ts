import { FieldValue, type Firestore } from "firebase-admin/firestore";

import { createCommercialQuotationReadinessStore } from "@/lib/server/commercial-quotation-readiness-core";

/**
 * DEC-047 store factory. A Firestore instance must be supplied explicitly so
 * eligibility/evidence never silently falls back to the default Firebase DB.
 */
export function createCommercialQuotationReadinessStoreForDb(db: Firestore) {
  return createCommercialQuotationReadinessStore({
    db,
    serverTimestamp: () => FieldValue.serverTimestamp(),
  });
}
