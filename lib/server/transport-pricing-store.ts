import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { assertAddressTransportPricingConfiguration } from "../shipment/address-transport-pricing.mjs";

type Row = Record<string, unknown>;

function asRow(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  const timestamp = asRow(value);
  if (typeof timestamp.toDate === "function") {
    const date = (timestamp.toDate as () => Date)();
    return date instanceof Date ? date.toISOString() : null;
  }
  return typeof value === "string" ? value : null;
}

function publicConfiguration(data: Row, identity: { profileId?: string; profileName?: string } = {}) {
  if (typeof data.versionId !== "string" || !data.versionId.trim() ||
      typeof data.baseRatePerKm !== "number" ||
      !data.packageRatesPerKgPerKm || typeof data.packageRatesPerKgPerKm !== "object" ||
      typeof data.volumetricDivisorCm3PerKg !== "number" || data.volumetricDivisorCm3PerKg <= 0) return null;
  const configuration = assertAddressTransportPricingConfiguration({
    routingProvider: data.routingProvider === "google_maps" ? "google_maps" : "openrouteservice",
    baseRatePerKm: data.baseRatePerKm,
    packageRatesPerKgPerKm: data.packageRatesPerKgPerKm,
    volumetricDivisorCm3PerKg: data.volumetricDivisorCm3PerKg,
  });
  return {
    ...identity,
    ...configuration,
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
    if (!configuration) return null;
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
      const rows = profileSnapshot.docs.map((doc) => {
        const data = asRow(doc.data());
        const draft = data.draftConfiguration && typeof data.draftConfiguration === "object" ? asRow(data.draftConfiguration) : null;
        const hasDraftChanges = Boolean(data.versionId && draft && ["routingProvider", "baseRatePerKm", "packageRatesPerKgPerKm", "volumetricDivisorCm3PerKg"].some((key) => JSON.stringify(draft[key]) !== JSON.stringify(data[key])));
        const currentConfiguration = publicConfiguration(data);
        const newModelDraft = Boolean(draft && typeof draft.baseRatePerKm === "number" && typeof draft.volumetricDivisorCm3PerKg === "number");
        const status = currentConfiguration
          ? doc.id === activeId ? "active" : "published"
          : newModelDraft ? "draft" : "legacy";
        return {
          profileId: doc.id,
          name: String(data.name ?? "Untitled profile"),
          status,
          hasDraftChanges,
          versionId: data.versionId ?? null,
          versionNumber: data.versionNumber ?? null,
          routingProvider: data.routingProvider === "google_maps" ? "google_maps" : "openrouteservice",
          configuration: draft && typeof draft.baseRatePerKm === "number" ? draft : currentConfiguration ?? {
            routingProvider: "openrouteservice",
            baseRatePerKm: 500, packageRatesPerKgPerKm: {}, volumetricDivisorCm3PerKg: 0,
          },
          publishedAt: iso(data.publishedAt),
          publishedBy: data.publishedBy ?? null,
        };
      });
      if (legacySnapshot.exists && !rows.some((row) => row.profileId === activeId)) {
        const legacy = publicConfiguration(asRow(legacySnapshot.data()), { profileId: "legacy-current", profileName: "Transport Pricing 1" });
        if (legacy) rows.unshift({
          profileId: "legacy-current", name: "Transport Pricing 1", hasDraftChanges: false,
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
      const source: Row | null = active ? active as unknown as Row : legacySnapshot?.exists ? asRow(legacySnapshot.data()) : null;
      const startingConfiguration = source && typeof source.baseRatePerKm === "number"
        ? {
            routingProvider: source.routingProvider === "google_maps" ? "google_maps" as const : "openrouteservice" as const,
            baseRatePerKm: source.baseRatePerKm,
            packageRatesPerKgPerKm: source.packageRatesPerKgPerKm ?? {},
            volumetricDivisorCm3PerKg: source.volumetricDivisorCm3PerKg ?? 0,
          }
        : {
            routingProvider: "openrouteservice" as const,
            baseRatePerKm: 500,
            packageRatesPerKgPerKm: {},
            volumetricDivisorCm3PerKg: 0,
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
      const configuration = assertAddressTransportPricingConfiguration(input);
      const ref = profiles.doc(profileId);
      const snapshot = await ref.get();
      if (!snapshot.exists) throw new TypeError("Pricing profile was not found.");
      await ref.update({ draftConfiguration: configuration, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid });
      return { profileId };
    },

    async publish(actorUid: string, input: unknown, profileId?: string) {
      if (typeof actorUid !== "string" || !actorUid.trim()) throw new TypeError("An Admin actor is required.");
      const configuration = assertAddressTransportPricingConfiguration(input);
      if (!profileId || profileId === "legacy-current") {
        throw new TypeError("Choose or create a named pricing profile before publishing.");
      }
      const profileRef = profiles.doc(profileId);
      const versionRef = profileRef.collection("versions").doc();
      await db.runTransaction(async (transaction) => {
        const current = await transaction.get(profileRef);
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
      });
      return { profileId, versionId: versionRef.id };
    },

    async activate(actorUid: string, profileId: string) {
      if (!actorUid.trim()) throw new TypeError("An Admin actor is required.");
      if (!profileId || profileId === "legacy-current") {
        throw new TypeError("Legacy additive pricing profiles cannot be activated under the new parcel-based pricing model. Create and publish a new profile.");
      }
      const profileRef = profiles.doc(profileId);
      await db.runTransaction(async (transaction) => {
        const profile = await transaction.get(profileRef);
        if (!profile.exists || !publicConfiguration(profile.data() ?? {})) {
          throw new TypeError("Publish a valid new-model pricing version before activating this profile. Legacy additive pricing cannot be activated.");
        }
        transaction.set(settingsRef, {
          activeProfileId: profileId, activatedAt: FieldValue.serverTimestamp(), activatedBy: actorUid,
        });
      });
      return { profileId };
    },
  };
}
