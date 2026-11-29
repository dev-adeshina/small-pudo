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
  ratePerKm: number;
  collectionPudoFee: number;
  deliveryPudoFee: number;
  versionId?: string;
  versionNumber?: number;
  publishedAt?: string | null;
  publishedBy?: string;
};

const EMPTY: Configuration = { ratePerKm: 0, collectionPudoFee: 0, deliveryPudoFee: 0 };

export default function CommercialPricingDefinitionsPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [configuration, setConfiguration] = useState<Configuration>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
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
        if (data.configuration) setConfiguration(data.configuration);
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

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PUT",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          ratePerKm: Number(configuration.ratePerKm),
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
      setConfiguration(latest.configuration ?? configuration);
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
      topbarContent={<div className="flex items-center gap-3"><span>{email}</span><Button variant="secondary" onClick={() => void logoutAdmin()}><LogOut size={16} /> Sign out</Button></div>}
    >
      {loading ? <FeedbackState variant="loading" title="Loading transport pricing" description="Retrieving the current published configuration." /> : (
        <main className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-6">
          {error ? <p role="alert" className="rounded-lg border border-red-300 p-3 text-red-800">{error}</p> : null}
          {notice ? <p role="status" className="rounded-lg border border-green-300 p-3 text-green-800">{notice}</p> : null}
          <section className="rounded-xl border p-5">
            <h2 className="text-xl font-semibold">Transport charge configuration</h2>
            <p className="mt-2 text-sm text-slate-600">Admin sets the rate and PUDO fees. The system obtains road distance from GeoMap and calculates the charge using the formula below.</p>
            <form onSubmit={publish} className="mt-5 space-y-4">
              <label className="block"><span className="mb-1 block font-medium">Rate per kilometre</span><input type="number" min="0.000001" step="any" required value={configuration.ratePerKm} onChange={(event) => setConfiguration((current) => ({ ...current, ratePerKm: Number(event.target.value) }))} className="w-full rounded-lg border p-3" /></label>
              <label className="block"><span className="mb-1 block font-medium">Collection PUDO fee</span><input type="number" min="0" step="any" required value={configuration.collectionPudoFee} onChange={(event) => setConfiguration((current) => ({ ...current, collectionPudoFee: Number(event.target.value) }))} className="w-full rounded-lg border p-3" /></label>
              <label className="block"><span className="mb-1 block font-medium">Delivery PUDO fee</span><input type="number" min="0" step="any" required value={configuration.deliveryPudoFee} onChange={(event) => setConfiguration((current) => ({ ...current, deliveryPudoFee: Number(event.target.value) }))} className="w-full rounded-lg border p-3" /></label>
              <div className="rounded-lg bg-slate-50 p-4 text-sm">
                <strong>Calculation</strong>
                <p className="mt-1">(GeoMap road distance × rate per km + collection PUDO fee + delivery PUDO fee) × 1.10</p>
                <p className="mt-2 text-slate-600">The 10% is applied to the complete subtotal, including both PUDO fees. A fee is applied only when that shipment endpoint uses a PUDO.</p>
              </div>
              <Button type="submit" loading={saving}>Publish pricing</Button>
            </form>
          </section>
          {configuration.versionNumber ? <section className="rounded-xl border p-5 text-sm">
            <h3 className="font-semibold">Current published version</h3>
            <p>Version {configuration.versionNumber} · {configuration.versionId}</p>
            <p>Published by Admin UID: {configuration.publishedBy ?? "—"}</p>
          </section> : <p className="text-sm text-slate-600">No transport pricing has been published yet.</p>}
        </main>
      )}
    </WorkspaceShell>
  );
}
