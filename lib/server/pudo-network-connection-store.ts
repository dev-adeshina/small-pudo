import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { createPudoNetworkConnectionStore } from "@/lib/server/pudo-network-connection-store-core";

export function createStagingPudoNetworkConnectionStore(db: Firestore) {
  return createPudoNetworkConnectionStore({
    db,
    serverTimestamp: () => FieldValue.serverTimestamp(),
  });
}
