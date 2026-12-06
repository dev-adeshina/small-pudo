"use client";

import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";

import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { PageHeader } from "@/components/design-system/PageHeader";
import { Button } from "@/components/design-system/Button";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { NIGERIAN_STATES } from "@/lib/geo/nigeria-location";

type GeographyLocation = { locationId: string; name: string; address: string; state: string; city: string };

type PendingLocation = {
  locationId: string;
  name: string;
  address: string;
  state: string;
  city: string;
  registrationNote: string;
  partnerUid: string;
  partnerBusinessName: string;
  partnerAccountStatus: string;
  applicationStatus: string;
  submittedAt: string | null;
  latitude: number | null;
  longitude: number | null;
  captureMethod: string | null;
};

const DEFAULT_CAPABILITIES = [
  ["walk_in_intake", "Receive parcels"],
  ["parcel_measurement", "Inspect and measure parcels"],
  ["custody_acceptance", "Accept physical custody"],
  ["parcel_handover", "Hand parcels over"],
] as const;

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function readable(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function AdminPudoLocationsPage() {
  const router = useRouter();
  const [admin, setAdmin] = useState<User | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [locations, setLocations] = useState<PendingLocation[]>([]);
  const [geographyLocations, setGeographyLocations] = useState<GeographyLocation[]>([]);
  const [geographyDrafts, setGeographyDrafts] = useState<Record<string, { state: string; city: string }>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyLocation, setBusyLocation] = useState("");
  const [success, setSuccess] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  const loadLocations = useCallback(async (user: User, quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/pudo-locations", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to load PUDO locations.");
      setLocations(Array.isArray(data?.locations) ? data.locations : []);
      const geographyResponse = await fetch("/api/admin/pudo-location-geography", {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const geographyData = await geographyResponse.json().catch(() => null);
      if (!geographyResponse.ok) throw new Error(typeof geographyData?.error === "string" ? geographyData.error : "Unable to load active location geography.");
      const geography = Array.isArray(geographyData?.locations) ? geographyData.locations as GeographyLocation[] : [];
      setGeographyLocations(geography);
      setGeographyDrafts(Object.fromEntries(geography.map((item) => [item.locationId, { state: item.state, city: item.city }])));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load PUDO locations.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (!user) {
        router.replace("/admin/sign-in");
        return;
      }
      if (!user.emailVerified) {
        router.replace(`/admin/verify-email?email=${encodeURIComponent(user.email ?? "")}`);
        return;
      }
      try {
        const email = await verifyAdminAccess(user);
        if (!active) return;
        setAdmin(user);
        setAdminEmail(email);
        setCheckingAuth(false);
        void loadLocations(user);
      } catch (cause) {
        if (!active) return;
        if (cause instanceof Error && cause.name === "NotAdmin") {
          router.replace("/account");
          return;
        }
        router.replace("/admin/sign-in");
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [loadLocations, router]);

  async function approve(location: PendingLocation) {
    if (!admin) return;
    const reason = (reasons[location.locationId] ?? "").trim();
    if (!reason) {
      setError(`Enter an approval reason for ${location.name} before approving it.`);
      return;
    }
    setBusyLocation(location.locationId);
    setError("");
    setSuccess("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(
        `/api/admin/pudo-locations/${encodeURIComponent(location.locationId)}/approval`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ reason }),
        },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to approve this location.");
      setSuccess(`${location.name} has been approved, activated and granted its standard default capabilities. Partner account status was not changed.`);
      setReasons((current) => ({ ...current, [location.locationId]: "" }));
      await loadLocations(admin, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to approve this location.");
    } finally {
      setBusyLocation("");
    }
  }

  async function saveGeography(location: GeographyLocation) {
    if (!admin) return;
    const draft = geographyDrafts[location.locationId];
    if (!draft?.state || !draft.city.trim()) {
      setError("Select a state and enter the city or area before saving.");
      return;
    }
    setBusyLocation(location.locationId);
    setError(""); setSuccess("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch("/api/admin/pudo-location-geography", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ locationId: location.locationId, state: draft.state, city: draft.city }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Unable to save location geography.");
      setSuccess(`${location.name} is now classified under ${data.city}, ${data.state}.`);
      await loadLocations(admin, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save location geography.");
    } finally { setBusyLocation(""); }
  }

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logoutAdmin();
      router.replace("/admin/sign-in");
    } finally {
      setSigningOut(false);
    }
  }

  if (checkingAuth) {
    return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Verifying administrator access" description="Confirming your Admin session and permissions." /></div></main>;
  }

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="Admin workspace"
      navigation={adminWorkspaceNavigation}
      breadcrumbs={[
        { label: "Home", href: "/" },
        { label: "Admin", href: "/admin" },
        { label: "PUDO locations" },
      ]}
      topbarContent={<div className="vl-workspace__account-actions"><span>{adminEmail}</span><Button variant="ghost" size="sm" onClick={handleLogout} loading={signingOut}>Sign out</Button></div>}
    >
      <div className="vl-admin-shipments-page">
        <PageHeader
          eyebrow="ADMINISTRATION / PUDO NETWORK"
          title="PUDO location approvals"
          description="Review partner-submitted locations. Admin approval activates the location and grants the standard default capabilities in one audited operation. Partner-account approval remains independent."
          actions={<Button variant="secondary" leadingIcon={<RefreshCw size={16} />} onClick={() => admin && void loadLocations(admin, true)} loading={refreshing}>Refresh</Button>}
        />

        <section className="vl-admin-shipment-metrics" aria-label="PUDO location approval summary">
          <article><span>AWAITING APPROVAL</span><strong>{loading || error ? "—" : locations.length}</strong><small>Submitted PUDO locations</small></article>
          <article><span>DEFAULT CAPABILITIES</span><strong>{DEFAULT_CAPABILITIES.length}</strong><small>Granted automatically on approval</small></article>
          <article><span>PARTNER ACCOUNT</span><strong>Independent</strong><small>Location approval does not change partner status</small></article>
        </section>

        {success && <div role="status" style={{ marginBottom: 16, padding: 14, borderRadius: 10, background: "#ecfdf3", color: "#166534" }}><strong>{success}</strong></div>}
        {error && <div role="alert" style={{ marginBottom: 16, padding: 14, borderRadius: 10, background: "#fef2f2", color: "#991b1b" }}>{error}</div>}

        <section className="vl-admin-shipments-panel">
          <div className="vl-admin-shipments-heading">
            <div><span className="vl-admin-section-label">LOCATION REGISTER</span><h2>Locations awaiting Admin review</h2><p>Review the submitted location and partner information before making an approval decision.</p></div>
            <span className="vl-admin-shipments-count">{locations.length} records</span>
          </div>

          {loading ? (
            <FeedbackState variant="loading" title="Loading PUDO locations" description="Retrieving submitted locations from the configured Firebase environment." />
          ) : error && locations.length === 0 ? (
            <FeedbackState variant="error" title="PUDO locations could not be loaded" description={error} action={<Button size="sm" variant="secondary" onClick={() => admin && void loadLocations(admin)}>Try again</Button>} />
          ) : locations.length === 0 ? (
            <FeedbackState variant="empty" icon={<ShieldCheck size={26} />} title="No locations awaiting approval" description="New PUDO location applications will appear here after partner submission." />
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              {locations.map((location) => (
                <article key={location.locationId} style={{ border: "1px solid #d9e0e8", borderRadius: 12, padding: 20, display: "grid", gap: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                    <div>
                      <h3 style={{ margin: 0 }}>{location.name}</h3>
                      <p style={{ margin: "6px 0" }}>{location.address}</p>
                      <p style={{ margin: "4px 0" }}><strong>Area:</strong> {location.city || "Not classified"}{location.state ? `, ${location.state}` : ""}</p>
                      <small>Location ID: {location.locationId}</small>
                    </div>
                    <StatusBadge label="Awaiting Admin approval" tone="warning" />
                  </div>

                  <div className="vl-admin-shipment-metrics">
                    <article><span>PARTNER BUSINESS</span><strong>{location.partnerBusinessName || "Not recorded"}</strong><small>{location.partnerUid}</small></article>
                    <article><span>PARTNER ACCOUNT</span><strong>{readable(location.partnerAccountStatus)}</strong><small>Not changed by location approval</small></article>
                    <article><span>APPLICATION</span><strong>{readable(location.applicationStatus)}</strong><small>Submitted {formatDate(location.submittedAt)}</small></article>
                    <article><span>COORDINATES</span><strong>{location.latitude ?? "—"}, {location.longitude ?? "—"}</strong><small>Capture: {location.captureMethod ?? "not recorded"}</small></article>
                  </div>

                  {location.registrationNote && <p><strong>Partner notes:</strong> {location.registrationNote}</p>}

                  <div>
                    <strong>Capabilities granted automatically on approval</strong>
                    <ul>{DEFAULT_CAPABILITIES.map(([id, label]) => <li key={id}>{label} <small>({id})</small></li>)}</ul>
                    <p className="vl-admin-shipments-footnote">Payment collection and parcel release are not included in the standard defaults.</p>
                  </div>

                  <label style={{ display: "grid", gap: 6 }}>
                    <strong>Admin approval reason</strong>
                    <textarea
                      value={reasons[location.locationId] ?? ""}
                      onChange={(event) => setReasons((current) => ({ ...current, [location.locationId]: event.target.value }))}
                      maxLength={1000}
                      rows={3}
                      placeholder="Record why this location is approved for the VeriLyft PUDO network."
                    />
                  </label>

                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <Button
                      leadingIcon={<CheckCircle2 size={16} />}
                      onClick={() => void approve(location)}
                      loading={busyLocation === location.locationId}
                      disabled={Boolean(busyLocation) || !(reasons[location.locationId] ?? "").trim()}
                    >
                      Approve and activate location
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="vl-admin-shipments-panel" style={{ marginTop: 24 }}>
          <div className="vl-admin-shipments-heading">
            <div><span className="vl-admin-section-label">LOCATION CLASSIFICATION</span><h2>Complete existing PUDO location areas</h2><p>Older active locations may not have structured geography. Verify each location&apos;s state and actual city or neighbourhood here; addresses are not automatically reverse-geocoded.</p></div>
            <span className="vl-admin-shipments-count">{geographyLocations.length} need details</span>
          </div>
          {geographyLocations.length === 0 ? (
            <FeedbackState variant="empty" title="All active locations have geography details" description="Every active PUDO location currently has a state and city or area recorded." />
          ) : <div style={{ display: "grid", gap: 14 }}>
            {geographyLocations.map((location) => <article key={location.locationId} style={{ border: "1px solid #d9e0e8", borderRadius: 12, padding: 16, display: "grid", gap: 10 }}>
              <div><strong>{location.name}</strong><p style={{ margin: "4px 0" }}>{location.address}</p><small>{location.locationId}</small></div>
              <div className="vl-admin-shipment-metrics">
                <label style={{ display: "grid", gap: 6 }}><strong>State</strong><select value={geographyDrafts[location.locationId]?.state ?? ""} onChange={(event) => setGeographyDrafts((current) => ({ ...current, [location.locationId]: { state: event.target.value, city: current[location.locationId]?.city ?? "" } }))}><option value="">Select state</option>{NIGERIAN_STATES.map((state) => <option key={state} value={state}>{state}</option>)}</select></label>
                <label style={{ display: "grid", gap: 6 }}><strong>City / area</strong><input maxLength={120} value={geographyDrafts[location.locationId]?.city ?? ""} onChange={(event) => setGeographyDrafts((current) => ({ ...current, [location.locationId]: { state: current[location.locationId]?.state ?? "", city: event.target.value } }))} placeholder="e.g. Bariga, Ikeja, GRA" /></label>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end" }}><Button onClick={() => void saveGeography(location)} loading={busyLocation === location.locationId} disabled={Boolean(busyLocation)}>Save verified location area</Button></div>
            </article>)}
          </div>}
        </section>
      </div>
    </WorkspaceShell>
  );
}
