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

type Configuration = {
  routingProvider: "openrouteservice" | "google_maps";
  ratePerKm: number;
  documentRatePerKm: number;
  parcelRatePerKm: number;
  boxRatePerKm: number;
  weightRatePerKgPerKm: number;
  collectionPudoFee: number;
  deliveryPudoFee: number;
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
        if (data.configuration) setConfiguration({ ...EMPTY, ...data.configuration });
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
          routingProvider: configuration.routingProvider,
          ratePerKm: Number(configuration.ratePerKm),
          documentRatePerKm: Number(configuration.documentRatePerKm),
          parcelRatePerKm: Number(configuration.parcelRatePerKm),
          boxRatePerKm: Number(configuration.boxRatePerKm),
          weightRatePerKgPerKm: Number(configuration.weightRatePerKgPerKm),
          collectionPudoFee: Number(configuration.collectionPudoFee),
          deliveryPudoFee: Number(configuration.deliveryPudoFee),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to publish transport pricing.");
      const refreshed = await fetch("/api/admin/transport-pricing", {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      const latest = await refreshed.json();
      if (!refreshed.ok) throw new Error(latest.error ?? "Pricing was saved but could not be reloaded.");
      setConfiguration(latest.configuration ? { ...EMPTY, ...latest.configuration } : configuration);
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
        <main className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-6">
          {error ? <p role="alert" className="rounded-lg border border-red-300 p-3 text-red-800">{error}</p> : null}
          {notice ? <p role="status" className="rounded-lg border border-green-300 p-3 text-green-800">{notice}</p> : null}
          <section className="rounded-xl border p-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">TRANSPORT PRICING</p>
              <h1 className="mt-1 text-2xl font-semibold">Configure transport charges</h1>
              <p className="mt-2 text-sm text-slate-600">
                Configure the universal base rate, additional package-type and weight rates, and endpoint PUDO fees.
              </p>
            </div>
            <form onSubmit={publish} className="mt-6 space-y-5">
              <label className="block">
                <span className="mb-1 block font-medium">Road routing provider</span>
                <span className="mb-2 block text-sm text-slate-500">Choose which provider calculates shipment-specific driving distance. The pricing formula stays the same.</span>
                <select value={configuration.routingProvider} onChange={(event) => setConfiguration((current) => ({ ...current, routingProvider: event.target.value as Configuration["routingProvider"] }))} className="w-full rounded-lg border p-3">
                  <option value="openrouteservice">OpenRouteService (recommended for staging)</option>
                  <option value="google_maps">Google Maps Routes</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block font-medium">Rate per kilometre</span>
                <span className="mb-2 block text-sm text-slate-500">One rate applied to each kilometre of GeoMap road distance.</span>
                <input type="number" min="0.000001" step="any" required value={configuration.ratePerKm} onChange={(event) => setConfiguration((current) => ({ ...current, ratePerKm: Number(event.target.value) }))} className="w-full rounded-lg border p-3" />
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

              <Button type="submit" loading={saving}>Publish pricing</Button>
            </form>
          </section>
          {configuration.versionNumber ? <section className="rounded-xl border p-5 text-sm">
            <h2 className="font-semibold">Current published version</h2>
            <p className="mt-1">Version {configuration.versionNumber} · {configuration.versionId}</p>
            <p className="mt-1">Published by Admin UID: {configuration.publishedBy ?? "—"}</p>
          </section> : <p className="text-sm text-slate-600">No transport pricing has been published yet.</p>}
        </main>
      )}
    </WorkspaceShell>
  );
}
