import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { createPudoPartnerOperationsStore } from "@/lib/server/pudo-partner-operations-store-core";

export const pudoPartnerOperationsStore = createPudoPartnerOperationsStore({
  db: adminDb,
  serverTimestamp: () => FieldValue.serverTimestamp(),
});
