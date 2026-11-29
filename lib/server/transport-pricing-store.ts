import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { assertTransportPricingConfiguration } from "@/lib/shipment/transport-pricing.mjs";

export function createTransportPricingStore(db: Firestore) {
  const configRef = db.collection("verilyftTransportPricing").doc("current");

  return {
    async getCurrent() {
      const snapshot = await configRef.get();
      if (!snapshot.exists) return null;
      const data = snapshot.data() ?? {};
      if (typeof data.versionId !== "string" || !data.versionId.trim()) return null;
      return {
        routingProvider: data.routingProvider === "google_maps" ? "google_maps" : "openrouteservice",
        ratePerKm: data.ratePerKm as number,
        documentRatePerKm: data.documentRatePerKm as number,
        parcelRatePerKm: data.parcelRatePerKm as number,
        boxRatePerKm: data.boxRatePerKm as number,
        weightRatePerKgPerKm: data.weightRatePerKgPerKm as number,
        collectionPudoFee: data.collectionPudoFee as number,
        deliveryPudoFee: data.deliveryPudoFee as number,
        versionId: data.versionId,
        versionNumber: typeof data.versionNumber === "number" ? data.versionNumber : null,
      };
    },

    async publish(actorUid: string, input: unknown) {
      if (typeof actorUid !== "string" || !actorUid.trim()) throw new TypeError("An Admin actor is required.");
      const configuration = assertTransportPricingConfiguration(input);
      const versionRef = configRef.collection("versions").doc();
      await db.runTransaction(async (transaction) => {
        const current = await transaction.get(configRef);
        const nextVersion = Number(current.data()?.versionNumber ?? 0) + 1;
        const version = {
          ...configuration,
          routingProvider: configuration.routingProvider ?? "openrouteservice",
          versionId: versionRef.id,
          versionNumber: nextVersion,
          publishedAt: FieldValue.serverTimestamp(),
          publishedBy: actorUid,
        };
        transaction.create(versionRef, version);
        transaction.set(configRef, version);
      });
      return { versionId: versionRef.id };
    },
  };
}
