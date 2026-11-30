"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { useRouter } from "next/navigation";
import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { LogOut } from "lucide-react";
import { logoutAdmin } from "@/lib/auth";

type PackageRateKey = "parcel" | "box" | "other";
type Configuration = {
  routingProvider: "openrouteservice" | "google_maps";
  baseRatePerKm: number;
  packageRatesPerKgPerKm: Partial<Record<PackageRateKey, number>>;
  volumetricDivisorCm3PerKg: number;
  profileId?: string;
  profileName?: string;
  versionId?: string;
  versionNumber?: number;
  publishedAt?: string | null;
  publishedBy?: string;
};
type Profile = {
  profileId: string;
  name: string;
  status: "active" | "published" | "draft" | "legacy";
  hasDraftChanges?: boolean;
  versionId?: string | null;
  versionNumber?: number | null;
  configuration?: Configuration | null;
};

const EMPTY: Configuration = {
  routingProvider: "openrouteservice",
  baseRatePerKm: 500,
  packageRatesPerKgPerKm: {},
  volumetricDivisorCm3PerKg: 0,
};

function numericRates(configuration: Configuration) {
  return {
    routingProvider: configuration.routingProvider,
    baseRatePerKm: Number(configuration.baseRatePerKm),
    packageRatesPerKgPerKm: Object.fromEntries(
      Object.entries(configuration.packageRatesPerKgPerKm).filter(([, value]) => value !== undefined).map(([key, value]) => [key, Number(value)]),
    ),
    volumetricDivisorCm3PerKg: Number(configuration.volumetricDivisorCm3PerKg),
  };
}

export default function TransportPricingPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [configuration, setConfiguration] = useState<Configuration>(EMPTY);
  const [publishedConfiguration, setPublishedConfiguration] = useState<Configuration | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [newProfileName, setNewProfileName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const reload = useCallback(async (idToken: string) => {
    const response = await fetch("/api/admin/transport-pricing", {
      headers: { Authorization: "Bearer " + idToken }, cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Unable to load transport pricing.");
    setProfiles(data.profiles ?? []);
    if (data.configuration) {
      const loaded = { ...EMPTY, ...data.configuration };
      setConfiguration(loaded);
      setPublishedConfiguration(loaded);
      setSelectedProfileId(loaded.profileId ?? "");
    } else {
      setPublishedConfiguration(null);
    }
    return data;
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (!user) { router.replace("/admin/sign-in"); return; }
      if (!user.emailVerified) { router.replace("/admin/verify-email?email=" + encodeURIComponent(user.email ?? "")); return; }
      try {
        const verifiedEmail = await verifyAdminAccess(user);
        const idToken = await user.getIdToken();
        if (!active) return;
        setEmail(verifiedEmail);
        setToken(idToken);
        await reload(idToken);
      } catch (cause) {
        if (!active) return;
        if (cause instanceof Error && cause.name === "NotAdmin") { router.replace("/account"); return; }
        setError(cause instanceof Error ? cause.message : "Unable to load transport pricing.");
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => { active = false; unsubscribe(); };
  }, [reload, router]);

  async function handleLogout() {
    setSigningOut(true);
    try { await logoutAdmin(); router.replace("/admin/sign-in"); }
    finally { setSigningOut(false); }
  }

  async function createProfile() {
    if (!token || !newProfileName.trim()) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ name: newProfileName }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to create pricing profile.");
      const latest = await reload(token);
      const created = (latest.profiles ?? []).find((profile: Profile) => profile.profileId === data.profileId);
      setSelectedProfileId(data.profileId);
      setConfiguration({ ...EMPTY, ...(created?.configuration ?? {}) });
      setNewProfileName("");
      setNotice("Pricing profile created. Set its rates and volumetric divisor, then save and publish it.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create pricing profile.");
    } finally { setSaving(false); }
  }

  async function saveDraft() {
    if (!token || !selectedProfileId || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_draft", profileId: selectedProfileId, configuration: numericRates(configuration) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to save pricing draft.");
      await reload(token);
      setNotice("Pricing draft saved. It is not active until published and activated.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save pricing draft.");
    } finally { setSaving(false); }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !selectedProfileId || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PUT",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: selectedProfileId, configuration: numericRates(configuration) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to publish transport pricing.");
      await reload(token);
      setNotice("New transport pricing version published. Activate the profile separately to use it for new calculations.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to publish transport pricing.");
    } finally { setSaving(false); }
  }

  async function activate(profileId: string) {
    if (!token || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "activate", profileId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to activate pricing profile.");
      await reload(token);
      setNotice("Active pricing profile changed. Existing route and pricing snapshots remain unchanged.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to activate pricing profile.");
    } finally { setSaving(false); }
  }

  const updatePackageRate = (key: PackageRateKey, raw: string) => {
    setConfiguration((current) => {
      const next = { ...current.packageRatesPerKgPerKm };
      if (raw === "") delete next[key];
      else next[key] = Number(raw);
      return { ...current, packageRatesPerKgPerKm: next };
    });
  };

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="Admin workspace"
      navigation={adminWorkspaceNavigation}
      topbarContent={<div className="vl-admin-topbar"><span className="vl-admin-identity" title={email}>{email}</span>
        <Button variant="ghost" size="sm" leadingIcon={<LogOut size={16} />} onClick={handleLogout} loading={signingOut} aria-label="Sign out">Sign out</Button>
      </div>}
    >
      {loading ? <FeedbackState variant="loading" title="Loading transport pricing" description="Retrieving the current published configuration." /> : (
        <main className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-6">
          {error && <p role="alert" className="rounded-lg border border-red-300 p-3 text-red-800">{error}</p>}
          {notice && <p role="status" className="rounded-lg border border-green-300 p-3 text-green-800">{notice}</p>}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 bg-slate-50 p-6 md:p-8">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">TRANSPORT PRICING · ADMIN CONTROL</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">Transport pricing</h1>
              <p className="mt-2 text-sm text-slate-600">Versioned road-distance rates. Package-specific rates replace the default rate; they are never added to it.</p>
            </div>

            <div className="space-y-4 border-b border-slate-200 p-6 md:p-8">
              <div><h2 className="text-lg font-semibold">Pricing profiles</h2><p className="text-sm text-slate-500">Publish immutable versions and activate one profile for new calculations.</p></div>
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <input value={newProfileName} onChange={(event) => setNewProfileName(event.target.value)} placeholder="New pricing profile name" className="rounded-lg border border-slate-300 p-3" />
                <Button type="button" loading={saving} onClick={() => void createProfile()}>Create profile</Button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {profiles.map((profile) => <div key={profile.profileId} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{profile.name}</p><p className="mt-1 text-xs uppercase tracking-wide text-slate-500">{profile.status}{profile.hasDraftChanges ? " · unpublished edits" : ""}{profile.versionNumber ? " · v" + profile.versionNumber : " · not published"}</p></div>
                    {profile.status === "active" ? <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">Active</span> : profile.status === "legacy" ? <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Legacy additive · not used</span> : <Button type="button" variant="secondary" size="sm" disabled={!profile.versionId || saving} onClick={() => void activate(profile.profileId)}>Activate</Button>}
                  </div>
                  <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={() => { setSelectedProfileId(profile.profileId); setConfiguration({ ...EMPTY, ...(profile.configuration ?? {}) }); }}>Edit this profile</Button>
                </div>)}
              </div>
            </div>

            {publishedConfiguration ? <div className="border-b border-slate-200 p-6 md:p-8">
              <h2 className="text-lg font-semibold">Currently active profile</h2>
              <p className="text-sm text-slate-500">{publishedConfiguration.profileName ?? "Pricing profile"} · version {publishedConfiguration.versionNumber}</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border p-4"><p className="text-xs text-slate-500">Default rate</p><p className="mt-2 text-xl font-semibold">₦{publishedConfiguration.baseRatePerKm.toLocaleString("en-NG")}</p><p className="text-xs text-slate-500">per road km (documents)</p></div>
                {(["parcel", "box", "other"] as const).map((key) => <div key={key} className="rounded-xl border p-4"><p className="text-xs capitalize text-slate-500">{key} rate</p><p className="mt-2 text-xl font-semibold">{publishedConfiguration.packageRatesPerKgPerKm[key] == null ? "Default" : "₦" + publishedConfiguration.packageRatesPerKgPerKm[key]?.toLocaleString("en-NG")}</p><p className="text-xs text-slate-500">per kg · per road km</p></div>)}
                <div className="rounded-xl border p-4"><p className="text-xs text-slate-500">Volumetric divisor</p><p className="mt-2 text-xl font-semibold">{publishedConfiguration.volumetricDivisorCm3PerKg.toLocaleString("en-NG")}</p><p className="text-xs text-slate-500">cm³ per kg</p></div>
                <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-4"><p className="text-xs font-medium text-indigo-700">Road routing provider</p><p className="mt-2 text-lg font-semibold text-indigo-950">{publishedConfiguration.routingProvider === "google_maps" ? "Google Maps Routes" : "OpenRouteService"}</p></div>
              </div>
            </div> : <div className="border-b border-slate-200 p-6 text-sm text-slate-600">No active pricing profile uses the new parcel-based pricing model. Create a new profile, configure it and activate it. Existing legacy pricing values are not carried forward.</div>}

            <div className="p-6 md:p-8">
              <div className="mb-5"><h2 className="text-lg font-semibold">Edit selected profile</h2><p className="text-sm text-slate-500">Rates are in NGN. Leave a package rate blank to use the default base rate.</p></div>
              <form onSubmit={publish} className="space-y-5">
                <label className="block rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <span className="mb-1 block font-semibold">Road routing provider</span>
                  <select value={configuration.routingProvider} onChange={(event) => setConfiguration((current) => ({ ...current, routingProvider: event.target.value as Configuration["routingProvider"] }))} className="w-full rounded-lg border border-slate-300 bg-white p-3">
                    <option value="openrouteservice">OpenRouteService</option>
                    <option value="google_maps">Google Maps Routes</option>
                  </select>
                </label>
                <label className="block"><span className="mb-1 block font-medium">Default base rate (NGN/km)</span><input type="number" min="0.000001" step="any" required value={configuration.baseRatePerKm} onChange={(event) => setConfiguration((current) => ({ ...current, baseRatePerKm: Number(event.target.value) }))} className="w-full rounded-lg border border-slate-300 p-3" /><span className="text-xs text-slate-500">Documents use this rate directly: default rate × billable inter-PUDO road kilometres. Package rates apply per kg per km.</span></label>
                <div className="grid gap-4 md:grid-cols-3">
                  {(["parcel", "box", "other"] as const).map((key) => <label key={key} className="block"><span className="mb-1 block font-medium capitalize">{key} rate (NGN/kg/km)</span><input type="number" min="0.000001" step="any" value={configuration.packageRatesPerKgPerKm[key] ?? ""} onChange={(event) => updatePackageRate(key, event.target.value)} className="w-full rounded-lg border border-slate-300 p-3" placeholder="Use default rate" /><span className="text-xs text-slate-500">Overrides default for this package type.</span></label>)}
                </div>
                <label className="block"><span className="mb-1 block font-medium">Volumetric divisor (cm³/kg)</span><input type="number" min="0.000001" step="any" required value={configuration.volumetricDivisorCm3PerKg || ""} onChange={(event) => setConfiguration((current) => ({ ...current, volumetricDivisorCm3PerKg: Number(event.target.value) }))} className="w-full rounded-lg border border-slate-300 p-3" placeholder="Set the approved divisor" /><span className="text-xs text-slate-500">Volumetric weight = length × width × height ÷ divisor. Dimensions are normalized to centimetres.</span></label>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
                  <strong>Pricing rules</strong>
                  <p className="mt-2">Document: default rate × road km.</p>
                  <p>Package: selected package rate (or default rate) × chargeable weight × road km.</p>
                  <p>Chargeable weight = greater of physically measured actual weight and volumetric weight.</p>
                  <p>Each parcel is calculated independently, then parcel charges are summed. The origin PUDO configures its collection service fee and the destination PUDO configures its receiving service fee in the partner workspace.</p>
                  <p>The final customer total is (central transport + origin collection fee + destination receiving fee) × 1.10. The 10% uplift is applied once to the combined subtotal.</p>
                  <p className="mt-2 text-slate-600">Declared customer measurements may be used for estimates only. Final customer-payable pricing requires physically inspected measurements.</p>
                </div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-5">
                  <Button type="button" variant="secondary" loading={saving} disabled={!selectedProfileId} onClick={() => void saveDraft()}>Save draft</Button>
                  <Button type="submit" loading={saving} disabled={!selectedProfileId}>Publish new version</Button>
                </div>
              </form>
            </div>
          </section>
        </main>
      )}
    </WorkspaceShell>
  );
}
