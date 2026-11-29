import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { assertTransportPricingConfiguration } from "@/lib/shipment/transport-pricing.mjs";

const CONFIG_REF = adminDb.collection("verilyftTransportPricing").doc("current");

export const transportPricingStore = {
  async getCurrent() {
    const snapshot = await CONFIG_REF.get();
    if (!snapshot.exists) return null;
    const data = snapshot.data() ?? {};
    return { ...data, versionId: snapshot.id };
  },

  async publish(actorUid: string, input: unknown) {
    if (typeof actorUid !== "string" || !actorUid.trim()) throw new TypeError("An Admin actor is required.");
    const configuration = assertTransportPricingConfiguration(input);
    const versionRef = CONFIG_REF.collection("versions").doc();
    await adminDb.runTransaction(async (transaction) => {
      const current = await transaction.get(CONFIG_REF);
      const nextVersion = Number(current.data()?.versionNumber ?? 0) + 1;
      const version = {
        ...configuration,
        versionId: versionRef.id,
        versionNumber: nextVersion,
        publishedAt: FieldValue.serverTimestamp(),
        publishedBy: actorUid,
      };
      transaction.create(versionRef, version);
      transaction.set(CONFIG_REF, {
        ...configuration,
        versionId: versionRef.id,
        versionNumber: nextVersion,
        publishedAt: FieldValue.serverTimestamp(),
        publishedBy: actorUid,
      });
    });
    return { versionId: versionRef.id };
  },
};
