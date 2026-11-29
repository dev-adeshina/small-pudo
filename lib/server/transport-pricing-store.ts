import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { assertTransportPricingConfiguration } from "../shipment/transport-pricing.mjs";

type PricingConfiguration = ReturnType<typeof assertTransportPricingConfiguration>;
type Row = Record<string, any>;

function iso(value: any): string | null {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : null;
}

function publicConfiguration(data: Row, identity: { profileId?: string; profileName?: string } = {}) {
  if (typeof data.versionId !== "string" || !data.versionId.trim()) return null;
  return {
    ...identity,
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
    publishedAt: iso(data.publishedAt),
    publishedBy: typeof data.publishedBy === "string" ? data.publishedBy : null,
  };
}

export function createTransportPricingStore(db: Firestore) {
  const profiles = db.collection("verilyftTransportPricingProfiles");
  const settingsRef = db.collection("verilyftTransportPricingSettings").doc("current");
  const legacyRef = db.collection("verilyftTransportPricing").doc("current");

  async function activeProfile() {
    const settings = await settingsRef.get();
    if (!settings.exists || typeof settings.data()?.activeProfileId !== "string") return null;
    const profileId = settings.data()?.activeProfileId as string;
    if (profileId === "legacy-current") {
      const legacy = await legacyRef.get();
      return legacy.exists ? publicConfiguration(legacy.data() ?? {}, { profileId, profileName: "Transport Pricing 1" }) : null;
    }
    const snapshot = await profiles.doc(profileId).get();
    if (!snapshot.exists) throw new Error("The active transport pricing profile no longer exists.");
    const data = snapshot.data() ?? {};
    const configuration = publicConfiguration(data, { profileId, profileName: String(data.name ?? "Unnamed profile") });
    if (!configuration) throw new Error("The active transport pricing profile has no published version.");
    return configuration;
  }

  return {
    async getCurrent() {
      const active = await activeProfile();
      if (active) return active;
      // Read-only compatibility for the existing single-profile configuration.
      const snapshot = await legacyRef.get();
      if (!snapshot.exists) return null;
      return publicConfiguration(snapshot.data() ?? {}, { profileId: "legacy-current", profileName: "Transport Pricing 1" });
    },

    async listProfiles() {
      const [profileSnapshot, settingsSnapshot, legacySnapshot] = await Promise.all([
        profiles.get(), settingsRef.get(), legacyRef.get(),
      ]);
      const activeId = settingsSnapshot.data()?.activeProfileId;
      const rows = profileSnapshot.docs.map((doc: any) => {
        const data = doc.data() ?? {};
        const draft = data.draftConfiguration ?? null;
        const hasDraftChanges = Boolean(data.versionId && draft && ["routingProvider", "ratePerKm", "documentRatePerKm", "parcelRatePerKm", "boxRatePerKm", "weightRatePerKgPerKm", "collectionPudoFee", "deliveryPudoFee"].some((key) => draft[key] !== data[key]));
        return {
          profileId: doc.id,
          name: String(data.name ?? "Untitled profile"),
          status: doc.id === activeId ? "active" : data.versionId ? "published" : "draft",
          hasDraftChanges,
          versionId: data.versionId ?? null,
          versionNumber: data.versionNumber ?? null,
          routingProvider: data.routingProvider === "google_maps" ? "google_maps" : "openrouteservice",
          configuration: data.draftConfiguration ?? (data.versionId ? publicConfiguration(data) : null),
          publishedAt: iso(data.publishedAt),
          publishedBy: data.publishedBy ?? null,
        };
      });
      if (legacySnapshot.exists && !rows.some((row: any) => row.profileId === activeId)) {
        const legacy = publicConfiguration(legacySnapshot.data() ?? {}, { profileId: "legacy-current", profileName: "Transport Pricing 1" });
        if (legacy) rows.unshift({
          profileId: "legacy-current", name: "Transport Pricing 1",
          status: activeId === "legacy-current" || !activeId ? "active" : "published", versionId: legacy.versionId,
          versionNumber: legacy.versionNumber, routingProvider: legacy.routingProvider,
          configuration: legacy, publishedAt: legacy.publishedAt, publishedBy: legacy.publishedBy,
        });
      }
      return rows;
    },

    async createProfile(actorUid: string, name: unknown) {
      if (!actorUid.trim()) throw new TypeError("An Admin actor is required.");
      if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60) {
        throw new TypeError("Profile name must contain between 2 and 60 characters.");
      }
      const active = await activeProfile();
      const legacySnapshot = active ? null : await legacyRef.get();
      const source = active ?? (legacySnapshot?.exists ? legacySnapshot.data() : null);
      const startingConfiguration = source ? assertTransportPricingConfiguration({
        routingProvider: source.routingProvider, ratePerKm: source.ratePerKm,
        documentRatePerKm: source.documentRatePerKm, parcelRatePerKm: source.parcelRatePerKm,
        boxRatePerKm: source.boxRatePerKm, weightRatePerKgPerKm: source.weightRatePerKgPerKm,
        collectionPudoFee: source.collectionPudoFee, deliveryPudoFee: source.deliveryPudoFee,
      }) : {
        routingProvider: "openrouteservice" as const, ratePerKm: 0, documentRatePerKm: 0,
        parcelRatePerKm: 0, boxRatePerKm: 0, weightRatePerKgPerKm: 0,
        collectionPudoFee: 0, deliveryPudoFee: 0,
      };
      const ref = profiles.doc();
      await ref.create({
        name: name.trim(),
        draftConfiguration: startingConfiguration,
        createdAt: FieldValue.serverTimestamp(), createdBy: actorUid,
        updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid,
      });
      return { profileId: ref.id };
    },

    async saveDraft(actorUid: string, profileId: string, input: unknown) {
      if (!actorUid.trim()) throw new TypeError("An Admin actor is required.");
      if (!profileId || profileId === "legacy-current") throw new TypeError("Select a saved pricing profile before editing.");
      const configuration = assertTransportPricingConfiguration(input);
      const ref = profiles.doc(profileId);
      const snapshot = await ref.get();
      if (!snapshot.exists) throw new TypeError("Pricing profile was not found.");
      await ref.update({ draftConfiguration: configuration, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid });
      return { profileId };
    },

    async publish(actorUid: string, input: unknown, profileId?: string) {
      if (typeof actorUid !== "string" || !actorUid.trim()) throw new TypeError("An Admin actor is required.");
      const configuration = assertTransportPricingConfiguration(input);
      if (!profileId || profileId === "legacy-current") {
        throw new TypeError("Choose or create a named pricing profile before publishing.");
      }
      const profileRef = profiles.doc(profileId);
      const versionRef = profileRef.collection("versions").doc();
      await db.runTransaction(async (transaction) => {
        const [current, settings] = await Promise.all([transaction.get(profileRef), transaction.get(settingsRef)]);
        if (!current.exists) throw new TypeError("Pricing profile was not found.");
        const data = current.data() ?? {};
        const nextVersion = Number(data.versionNumber ?? 0) + 1;
        const version = {
          ...configuration, routingProvider: configuration.routingProvider ?? "openrouteservice",
          profileId, profileName: data.name, versionId: versionRef.id, versionNumber: nextVersion,
          publishedAt: FieldValue.serverTimestamp(), publishedBy: actorUid,
        };
        transaction.create(versionRef, version);
        transaction.set(profileRef, {
          ...version, name: data.name, draftConfiguration: configuration,
          updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid,
        }, { merge: true });
        if (settings.data()?.activeProfileId === profileId) transaction.set(legacyRef, version);
      });
      return { profileId, versionId: versionRef.id };
    },

    async activate(actorUid: string, profileId: string) {
      if (!actorUid.trim()) throw new TypeError("An Admin actor is required.");
      if (!profileId || profileId === "legacy-current") {
        const legacy = await legacyRef.get();
        if (!legacy.exists) throw new TypeError("The legacy pricing configuration is unavailable.");
        await settingsRef.set({ activeProfileId: "legacy-current", activatedAt: FieldValue.serverTimestamp(), activatedBy: actorUid });
        return { profileId: "legacy-current" };
      }
      const profileRef = profiles.doc(profileId);
      await db.runTransaction(async (transaction) => {
        const profile = await transaction.get(profileRef);
        if (!profile.exists || typeof profile.data()?.versionId !== "string") {
          throw new TypeError("Publish this pricing profile before activating it.");
        }
        const data = profile.data() ?? {};
        transaction.set(settingsRef, {
          activeProfileId: profileId, activatedAt: FieldValue.serverTimestamp(), activatedBy: actorUid,
        });
        // Keep the legacy read-only mirror synchronized for existing preparation checks.
        transaction.set(legacyRef, {
          ...data, activatedAt: FieldValue.serverTimestamp(), activatedBy: actorUid,
        });
      });
      return { profileId };
    },
  };
}
