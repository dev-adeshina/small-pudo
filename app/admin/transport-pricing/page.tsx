"use client";

import { useEffect, useState } from "react";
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

type Profile = { profileId: string; name: string; status: "active" | "published" | "draft"; hasDraftChanges?: boolean; versionId?: string | null; versionNumber?: number | null; configuration?: Configuration | null };

type Configuration = {
  routingProvider: "openrouteservice" | "google_maps";
  ratePerKm: number;
  documentRatePerKm: number;
  parcelRatePerKm: number;
  boxRatePerKm: number;
  weightRatePerKgPerKm: number;
  collectionPudoFee: number;
  deliveryPudoFee: number;
  profileId?: string;
  profileName?: string;
  versionId?: string;
  versionNumber?: number;
  publishedAt?: string | null;
  publishedBy?: string;
};

const EMPTY: Configuration = { routingProvider: "openrouteservice", ratePerKm: 0, documentRatePerKm: 0, parcelRatePerKm: 0, boxRatePerKm: 0, weightRatePerKgPerKm: 0, collectionPudoFee: 0, deliveryPudoFee: 0 };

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
        const response = await fetch("/api/admin/transport-pricing", {
          headers: { Authorization: "Bearer " + idToken }, cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load transport pricing.");
        setProfiles(data.profiles ?? []);
        if (data.configuration) { const loaded = { ...EMPTY, ...data.configuration }; setConfiguration(loaded); setPublishedConfiguration(loaded); setSelectedProfileId(loaded.profileId ?? ""); }
      } catch (cause) {
        if (!active) return;
        if (cause instanceof Error && cause.name === "NotAdmin") { router.replace("/account"); return; }
        setError(cause instanceof Error ? cause.message : "Unable to load transport pricing.");
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => { active = false; unsubscribe(); };
  }, [router]);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logoutAdmin();
      router.replace("/admin/sign-in");
    } finally {
      setSigningOut(false);
    }
  }

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PUT",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: selectedProfileId,
          configuration: {
          routingProvider: configuration.routingProvider,
          ratePerKm: Number(configuration.ratePerKm),
          documentRatePerKm: Number(configuration.documentRatePerKm),
          parcelRatePerKm: Number(configuration.parcelRatePerKm),
          boxRatePerKm: Number(configuration.boxRatePerKm),
          weightRatePerKgPerKm: Number(configuration.weightRatePerKgPerKm),
          collectionPudoFee: Number(configuration.collectionPudoFee),
          deliveryPudoFee: Number(configuration.deliveryPudoFee),
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to publish transport pricing.");
      const refreshed = await fetch("/api/admin/transport-pricing", {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      const latest = await refreshed.json();
      if (!refreshed.ok) throw new Error(latest.error ?? "Pricing was saved but could not be reloaded.");
      setProfiles(latest.profiles ?? []);
      const selectedProfile = (latest.profiles ?? []).find((profile: Profile) => profile.profileId === selectedProfileId);
      if (selectedProfile?.configuration) setConfiguration({ ...EMPTY, ...selectedProfile.configuration });
      if (latest.configuration) setPublishedConfiguration({ ...EMPTY, ...latest.configuration });
      setNotice("Transport pricing published successfully.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to publish transport pricing.");
    } finally { setSaving(false); }
  }

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="Admin workspace"
      navigation={adminWorkspaceNavigation}
      topbarContent={
        <div className="vl-admin-topbar">
          <span className="vl-admin-identity" title={email}>{email}</span>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<LogOut size={16} />}
            onClick={handleLogout}
            loading={signingOut}
            aria-label="Sign out"
          >
            Sign out
          </Button>
        </div>
      }
    >
      {loading ? <FeedbackState variant="loading" title="Loading transport pricing" description="Retrieving the current published configuration." /> : (
        <main className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-6">
          {error ? <p role="alert" className="rounded-lg border border-red-300 p-3 text-red-800">{error}</p> : null}
          {notice ? <p role="status" className="rounded-lg border border-green-300 p-3 text-green-800">{notice}</p> : null}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 bg-slate-50 p-6 md:p-8">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">TRANSPORT PRICING · ADMIN CONTROL</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">Transport pricing</h1>
              <p className="mt-2 text-sm text-slate-600">
                Maintain named pricing profiles. Exactly one published profile is active for new route calculations at a time.
              </p>
            </div>

            <div className="border-b border-slate-200 p-6 md:p-8 space-y-4">
              <div><h2 className="text-lg font-semibold">Pricing profiles</h2><p className="text-sm text-slate-500">Create separate configurations, publish immutable versions, and activate one profile globally.</p></div>
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <input value={newProfileName} onChange={e => setNewProfileName(e.target.value)} placeholder="New profile name (e.g. Transport Pricing 2)" className="rounded-lg border border-slate-300 p-3" />
                <Button type="button" onClick={async () => {
                  setError(""); setNotice("");
                  try {
                    const response = await fetch("/api/admin/transport-pricing", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ name: newProfileName }) });
                    const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "Unable to create profile.");
                    const refreshed = await fetch("/api/admin/transport-pricing", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
                    const latest = await refreshed.json(); if (!refreshed.ok) throw new Error(latest.error ?? "Unable to reload profiles.");
                    setProfiles(latest.profiles ?? []); setSelectedProfileId(data.profileId); const createdProfile = (latest.profiles ?? []).find((profile: Profile) => profile.profileId === data.profileId); setConfiguration({ ...EMPTY, ...(createdProfile?.configuration ?? {}) }); setPublishedConfiguration(latest.configuration ? { ...EMPTY, ...latest.configuration } : null); setNewProfileName(""); setNotice("Pricing profile created. Configure and publish it before activation.");
                  } catch (e) { setError(e instanceof Error ? e.message : "Unable to create profile."); }
                }}>Create profile</Button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {profiles.map(profile => <div key={profile.profileId} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{profile.name}</p><p className="mt-1 text-xs uppercase tracking-wide text-slate-500">{profile.status}{profile.hasDraftChanges ? " · unpublished edits" : ""}{profile.versionNumber ? " · v" + profile.versionNumber : " · not published"}</p></div>
                    {profile.status === "active" ? <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">Active</span> : <Button type="button" variant="secondary" size="sm" disabled={!profile.versionId} onClick={async () => {
                      try {
                        const response = await fetch("/api/admin/transport-pricing", { method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ action: "activate", profileId: profile.profileId }) });
                        const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "Unable to activate profile.");
                        const refreshed = await fetch("/api/admin/transport-pricing", { headers: { Authorization: "Bearer " + token }, cache: "no-store" }); const latest = await refreshed.json(); if (!refreshed.ok) throw new Error(latest.error ?? "Unable to reload active profile.");
                        setProfiles(latest.profiles ?? []); if (latest.configuration) { const loaded = { ...EMPTY, ...latest.configuration }; setConfiguration(loaded); setPublishedConfiguration(loaded); setSelectedProfileId(loaded.profileId ?? ""); } setNotice("Active pricing profile changed. Existing shipment snapshots remain unchanged.");
                      } catch (e) { setError(e instanceof Error ? e.message : "Unable to activate profile."); }
                    }}>Activate</Button>}
                  </div>
                  <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={() => { setSelectedProfileId(profile.profileId); const cfg = profile.configuration; setConfiguration({ ...EMPTY, ...(cfg ?? {}) }); }}>Edit this profile</Button>
                </div>)}
              </div>
            </div>
            {publishedConfiguration ? <div className="border-b border-slate-200 p-6 md:p-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div><h2 className="text-lg font-semibold">Currently active profile</h2><p className="text-sm text-slate-500">{publishedConfiguration.profileName ?? "Transport Pricing 1"} · These values are used for new road-route calculations.</p></div>
                <span className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">Published · v{publishedConfiguration.versionNumber} · {publishedConfiguration.versionId}</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ["Base transport", publishedConfiguration.ratePerKm, "per road km"],
                  ["Document add-on", publishedConfiguration.documentRatePerKm, "per road km"],
                  ["Parcel add-on", publishedConfiguration.parcelRatePerKm, "per road km"],
                  ["Box add-on", publishedConfiguration.boxRatePerKm, "per road km"],
                  ["Weight add-on", publishedConfiguration.weightRatePerKgPerKm, "per kg · per km"],
                  ["Collection PUDO", publishedConfiguration.collectionPudoFee, "per shipment"],
                  ["Delivery PUDO", publishedConfiguration.deliveryPudoFee, "per shipment"],
                ].map(([label, value, unit]) => <div key={String(label)} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-semibold tabular-nums">{Number(value).toLocaleString("en-NG")}</p><p className="mt-1 text-xs text-slate-500">{unit}</p>
                </div>)}
                <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-4"><p className="text-xs font-medium text-indigo-700">Road routing provider</p><p className="mt-2 text-lg font-semibold text-indigo-950">{publishedConfiguration.routingProvider === "google_maps" ? "Google Maps Routes" : "OpenRouteService"}</p><p className="mt-1 text-xs text-indigo-700">Selected for new calculations</p></div>
              </div>
              <p className="mt-4 text-xs text-slate-500">Published by Admin UID: {publishedConfiguration.publishedBy ?? "—"} · {publishedConfiguration.publishedAt ? new Date(publishedConfiguration.publishedAt).toLocaleString("en-NG") : "Publication time unavailable"}</p>
            </div> : <div className="border-b border-slate-200 p-6 text-sm text-slate-600">No pricing configuration has been published yet. Configure and publish the first version below.</div>}
            <div className="p-6 md:p-8">
              <div className="mb-5"><h2 className="text-lg font-semibold">Edit selected profile</h2><p className="text-sm text-slate-500">Edits remain unpublished until you publish a new version.</p></div>
            <form onSubmit={publish} className="space-y-5">
              <label className="block rounded-xl border border-slate-200 bg-slate-50 p-4">
                <span className="mb-1 block font-semibold">Road routing provider</span>
                <span className="mb-2 block text-sm text-slate-500">Choose which provider calculates shipment-specific driving distance. The pricing formula stays the same.</span>
                <select value={configuration.routingProvider} onChange={(event) => setConfiguration((current) => ({ ...current, routingProvider: event.target.value as Configuration["routingProvider"] }))} className="w-full rounded-lg border border-slate-300 bg-white p-3 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100">
                  <option value="openrouteservice">OpenRouteService (recommended for staging)</option>
                  <option value="google_maps">Google Maps Routes</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block font-medium">Rate per kilometre</span>
                <span className="mb-2 block text-sm text-slate-500">One rate applied to each kilometre of GeoMap road distance.</span>
                <input type="number" min="0.000001" step="any" required value={configuration.ratePerKm} onChange={(event) => setConfiguration((current) => ({ ...current, ratePerKm: Number(event.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white p-3 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
              </label>
              {([["documentRatePerKm", "Document additional rate per kilometre"], ["parcelRatePerKm", "Parcel additional rate per kilometre"], ["boxRatePerKm", "Box additional rate per kilometre"], ["weightRatePerKgPerKm", "Additional weight rate per kg per kilometre"]] as const).map(([key, label]) => (
                <label className="block" key={key}>
                  <span className="mb-1 block font-medium">{label}</span>
                  <span className="mb-2 block text-sm text-slate-500">{key === "weightRatePerKgPerKm" ? "Charged for each kilogram over each road kilometre, in addition to the base and package rate." : "Added to the universal base rate for each road kilometre when this package type is present."}</span>
                  <input type="number" min="0" step="any" required value={configuration[key]} onChange={(event) => setConfiguration((current) => ({ ...current, [key]: Number(event.target.value) }))} className="w-full rounded-lg border p-3" />
                </label>
              ))}
              <label className="block">
                <span className="mb-1 block font-medium">Collection PUDO fee</span>
                <span className="mb-2 block text-sm text-slate-500">Added only when the shipment’s collection endpoint is a PUDO.</span>
                <input type="number" min="0" step="any" required value={configuration.collectionPudoFee} onChange={(event) => setConfiguration((current) => ({ ...current, collectionPudoFee: Number(event.target.value) }))} className="w-full rounded-lg border p-3" />
              </label>
              <label className="block">
                <span className="mb-1 block font-medium">Delivery PUDO fee</span>
                <span className="mb-2 block text-sm text-slate-500">Added only when the shipment’s delivery endpoint is a PUDO.</span>
                <input type="number" min="0" step="any" required value={configuration.deliveryPudoFee} onChange={(event) => setConfiguration((current) => ({ ...current, deliveryPudoFee: Number(event.target.value) }))} className="w-full rounded-lg border p-3" />
              </label>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
                <strong>How the transport charge is calculated</strong>
                <p className="mt-2 font-medium">(GeoMap km × base rate/km + package rate/km × quantity + total weight kg × weight rate/kg/km × GeoMap km + applicable PUDO fees) × 1.10</p>
                <p className="mt-2 text-slate-600">
                  The package and weight rates are additional to the base rate. The 10% is applied to the complete subtotal, including applicable PUDO fees. A collection or delivery fee is included only when that endpoint uses a PUDO.
                </p>
              </div>

              <div className="rounded-lg bg-slate-50 p-4 text-sm text-slate-700">
                <strong>How package rates apply</strong>
                <p className="mt-1">Every shipment pays the base road-distance charge. Each document, parcel or box also adds its configured package rate per kilometre, multiplied by its quantity. Total declared kilograms add the separate kg/km charge. “Other” items use the base and weight rates only.</p>
              </div>

              <div className="flex flex-col gap-3 border-t border-slate-200 pt-5 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs text-slate-500">Save edits as a draft, then publish an immutable version. Activate it separately to use it for new calculations.</p><div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" disabled={!selectedProfileId || selectedProfileId === "legacy-current" || saving} onClick={async () => { setSaving(true); setError(""); setNotice(""); try { const response = await fetch("/api/admin/transport-pricing", { method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ action: "save_draft", profileId: selectedProfileId, configuration: { routingProvider: configuration.routingProvider, ratePerKm: Number(configuration.ratePerKm), documentRatePerKm: Number(configuration.documentRatePerKm), parcelRatePerKm: Number(configuration.parcelRatePerKm), boxRatePerKm: Number(configuration.boxRatePerKm), weightRatePerKgPerKm: Number(configuration.weightRatePerKgPerKm), collectionPudoFee: Number(configuration.collectionPudoFee), deliveryPudoFee: Number(configuration.deliveryPudoFee) } }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "Unable to save draft."); const refreshed = await fetch("/api/admin/transport-pricing", { headers: { Authorization: "Bearer " + token }, cache: "no-store" }); const latest = await refreshed.json(); if (!refreshed.ok) throw new Error(latest.error ?? "Unable to reload profiles."); setProfiles(latest.profiles ?? []); setNotice("Pricing draft saved. It is not active until published and activated."); } catch (e) { setError(e instanceof Error ? e.message : "Unable to save draft."); } finally { setSaving(false); } }}>Save draft</Button><Button type="submit" loading={saving} disabled={!selectedProfileId || selectedProfileId === "legacy-current"}>{profiles.find((profile) => profile.profileId === selectedProfileId)?.versionId ? "Publish new version" : "Publish profile"}</Button></div></div>
            </form>
            </div>
          </section>
        </main>
      )}
    </WorkspaceShell>
  );
}
