import { FieldValue } from "firebase-admin/firestore";

import { adminDb } from "@/lib/firebase-admin";
import { createAdminPudoLocationApprovalStore } from "@/lib/server/admin-pudo-location-approval-store-core";

export const adminPudoLocationApprovalStore = createAdminPudoLocationApprovalStore({
  db: adminDb,
  serverTimestamp: () => FieldValue.serverTimestamp(),
});
