"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Camera, Eye, RefreshCw, Search, ShieldCheck, X } from "lucide-react";

import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { PageHeader } from "@/components/design-system/PageHeader";
import { Button } from "@/components/design-system/Button";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { PudoPartnerAccountActions } from "@/components/admin/PudoPartnerAccountActions";

type Partner = {
  uid: string;
  businessName: string;
  contactName: string;
  email: string;
  phone: string;
  legalName: string;
  ninMasked: string | null;
  selfieSubmitted: boolean;
  profileCompletionStatus: "complete" | "incomplete";
  identitySubmissionStatus: "submitted" | "not_submitted";
  identityVerificationStatus: string;
  accountStatus: string;
  reportStatus: string;
  createdAt: string | null;
  profileCompletedAt: string | null;
};

type PartnerDetails = {
  partner: Partner & { accountStatusReason: string; updatedAt: string | null };
  locations: Array<{
    locationId: string; name: string; partnerBusinessName: string; address: string;
    registrationNote: string; lifecycle: string; createdAt: string | null;
    submittedAt: string | null; updatedAt: string | null;
    geo: { latitude: number | null; longitude: number | null; captureMethod: string | null; accuracyMeters: number | null } | null;
    application: { status: string; createdAt: string | null; updatedAt: string | null } | null;
    approval: { status: string; reason: string; actorUid: string | null; createdAt: string | null; updatedAt: string | null; validUntil: string | null } | null;
    verification: { status: string; reason: string; actorUid: string | null; createdAt: string | null; updatedAt: string | null; validUntil: string | null } | null;
    activation: { status: string; reason: string; actorUid: string | null; createdAt: string | null; updatedAt: string | null; validUntil: string | null } | null;
    capabilities: string[]; capabilityVersion: number | null;
    operations: { availability: unknown; capacity: Array<{ capabilityId: string; maximum: number; unit: string; basis: string }>; version: number | null; capabilityVersion: number | null } | null;
    auditHistory: Array<{ id: string; action: string; actorUid: string | null; reason: string; timestamp: string | null }>;
  }>;
  history: Array<{ id: string; type: string; action: string; previousStatus: string | null; newStatus: string | null; reason: string; actorUid: string | null; createdAt: string | null }>;
};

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

export default function AdminPudoPartnersPage() {
  const router = useRouter();
  const [admin, setAdmin] = useState<User | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selfiePartner, setSelfiePartner] = useState<Partner | null>(null);
  const [selfieUrl, setSelfieUrl] = useState("");
  const [selfieExpiry, setSelfieExpiry] = useState("");
  const [selfieLoading, setSelfieLoading] = useState(false);
  const [selfieError, setSelfieError] = useState("");
  const [detailPartner, setDetailPartner] = useState<Partner | null>(null);
  const [detailData, setDetailData] = useState<PartnerDetails | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  const loadPartners = useCallback(async (user: User, quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/pudo-partners", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to load PUDO partners.");
      setPartners(Array.isArray(data?.partners) ? data.partners : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load PUDO partners.");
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
        void loadPartners(user);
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
  }, [loadPartners, router]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return partners;
    return partners.filter((partner) => [
      partner.businessName, partner.contactName, partner.email, partner.phone,
      partner.legalName, partner.uid, partner.ninMasked,
    ].some((value) => value?.toLowerCase().includes(term)));
  }, [partners, search]);

  async function viewDetails(partner: Partner) {
    if (!admin) return;
    setDetailPartner(partner);
    setDetailData(null);
    setDetailError("");
    setDetailLoading(true);
    try {
      const token = await admin.getIdToken();
      const response = await fetch(
        `/api/admin/pudo-partners/${encodeURIComponent(partner.uid)}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.partner) {
        throw new Error(typeof data?.error === "string" ? data.error : "Unable to retrieve full PUDO partner details.");
      }
      setDetailData(data as PartnerDetails);
    } catch (cause) {
      setDetailError(cause instanceof Error ? cause.message : "Unable to retrieve full PUDO partner details.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function viewSelfie(partner: Partner) {
    if (!admin) return;
    setSelfiePartner(partner);
    setSelfieUrl("");
    setSelfieExpiry("");
    setSelfieError("");
    setSelfieLoading(true);
    try {
      const token = await admin.getIdToken();
      const response = await fetch(
        `/api/admin/pudo-partners/${encodeURIComponent(partner.uid)}/selfie`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.url !== "string") {
        throw new Error(typeof data?.error === "string" ? data.error : "Unable to retrieve the private selfie.");
      }
      setSelfieUrl(data.url);
      setSelfieExpiry(typeof data.expiresAt === "string" ? data.expiresAt : "");
    } catch (cause) {
      setSelfieError(cause instanceof Error ? cause.message : "Unable to retrieve the private selfie.");
    } finally {
      setSelfieLoading(false);
    }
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
      breadcrumbs={[{ label: "Home", href: "/" }, { label: "Admin", href: "/admin" }, { label: "PUDO partners" }]}
      topbarContent={<div className="vl-workspace__account-actions"><span>{adminEmail}</span><Button variant="ghost" size="sm" onClick={handleLogout} loading={signingOut}>Sign out</Button></div>}
    >
      <div className="vl-admin-shipments-page">
        <PageHeader
          eyebrow="ADMINISTRATION / PUDO NETWORK"
          title="PUDO partner management"
          description="Manage partner account approval, access restrictions and reports. Location approval is a separate Admin decision."
          actions={<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><Button variant="secondary" onClick={() => router.push("/admin/pudo-locations")}>Review PUDO locations</Button><Button variant="secondary" leadingIcon={<RefreshCw size={16} />} onClick={() => admin && void loadPartners(admin, true)} loading={refreshing}>Refresh</Button></div>}
        />

        <section className="vl-admin-shipment-metrics" aria-label="PUDO partner summary">
          <article><span>PARTNER ACCOUNTS</span><strong>{loading || error ? "—" : partners.length}</strong><small>Latest 100 records</small></article>
          <article><span>PROFILES COMPLETE</span><strong>{loading || error ? "—" : partners.filter((partner) => partner.profileCompletionStatus === "complete").length}</strong><small>Required profile details submitted</small></article>
          <article><span>PENDING APPROVAL</span><strong>{loading || error ? "—" : partners.filter((partner) => partner.accountStatus === "pending").length}</strong><small>Awaiting Admin decision</small></article>
          <article><span>APPROVED ACCOUNTS</span><strong>{loading || error ? "—" : partners.filter((partner) => partner.accountStatus === "approved").length}</strong><small>Eligible to proceed with PUDO onboarding</small></article>
          <article><span>REPORTED ACCOUNTS</span><strong>{loading || error ? "—" : partners.filter((partner) => partner.reportStatus === "flagged").length}</strong><small>Flagged for Admin attention</small></article>
        </section>

        <section className="vl-admin-shipments-panel">
          <div className="vl-admin-shipments-heading">
            <div><span className="vl-admin-section-label">PARTNER REGISTER</span><h2>Registered PUDO partners</h2><p>Identity information is restricted to the verified Admin workspace.</p></div>
            <span className="vl-admin-shipments-count">{filtered.length} of {partners.length} records</span>
          </div>
          <label className="vl-admin-shipments-search"><Search size={17} /><span className="sr-only">Search PUDO partners</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search business, legal name, email or partner ID" /></label>

          {error ? (
            <FeedbackState variant="error" title="PUDO partner records could not be loaded" description={error} action={<Button size="sm" variant="secondary" onClick={() => admin && void loadPartners(admin)}>Try again</Button>} />
          ) : loading ? (
            <FeedbackState variant="loading" title="Loading PUDO partner records" description="Retrieving partner profiles from the configured Firebase environment." />
          ) : filtered.length === 0 ? (
            <FeedbackState variant="empty" icon={<ShieldCheck size={26} />} title="No PUDO partners found" description={partners.length === 0 ? "New partner registrations will appear here." : "Try another search term."} />
          ) : (
            <div className="vl-admin-shipments-table-wrap">
              <table className="vl-admin-shipments-table">
                <thead><tr><th>Partner</th><th>Legal identity</th><th>NIN</th><th>Profile</th><th>Identity submission</th><th>Account status</th><th>Report</th><th>Registered</th><th>Selfie</th><th>Account actions</th></tr></thead>
                <tbody>
                  {filtered.map((partner) => (
                    <tr key={partner.uid}>
                      <td data-label="Partner"><strong>{partner.businessName || "Business name unavailable"}</strong><small>{partner.contactName} · {partner.email}</small><small>{partner.uid}</small><Button size="sm" variant="ghost" onClick={() => void viewDetails(partner)}>View full details</Button></td>
                      <td data-label="Legal identity">{partner.legalName || "Not submitted"}</td>
                      <td data-label="NIN">{partner.ninMasked || "Not submitted"}</td>
                      <td data-label="Profile"><StatusBadge label={readable(partner.profileCompletionStatus)} tone={partner.profileCompletionStatus === "complete" ? "success" : "warning"} /></td>
                      <td data-label="Identity submission"><StatusBadge label={readable(partner.identitySubmissionStatus)} tone={partner.identitySubmissionStatus === "submitted" ? "info" : "neutral"} /></td>
                      <td data-label="Account status"><StatusBadge label={readable(partner.accountStatus)} tone={partner.accountStatus === "approved" ? "success" : partner.accountStatus === "suspended" || partner.accountStatus === "revoked" ? "danger" : "warning"} /></td>
                      <td data-label="Report">{partner.reportStatus === "flagged" ? <StatusBadge label="Reported" tone="danger" /> : "—"}</td>
                      <td data-label="Registered">{formatDate(partner.createdAt)}</td>
                      <td data-label="Selfie">{partner.selfieSubmitted ? <Button size="sm" variant="secondary" leadingIcon={<Eye size={15} />} onClick={() => void viewSelfie(partner)}>View</Button> : "Not submitted"}</td>
                      <td data-label="Account actions"><PudoPartnerAccountActions partnerUid={partner.uid} accountStatus={partner.accountStatus} reportStatus={partner.reportStatus} onUpdated={() => admin && void loadPartners(admin, true)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="vl-admin-shipments-footnote">The register is bounded to the latest 100 partner accounts. Partner-account approval and individual PUDO-location approval are separate Admin decisions. Approving a partner does not approve its locations, and approving a location does not change the partner account status. Raw NIN values and storage identifiers are never returned to this page. Viewing a selfie creates a private link that expires after five minutes.</p>
        </section>
      </div>

      {detailPartner && (
        <div role="presentation" style={{ position: "fixed", inset: 0, zIndex: 990, background: "rgba(12, 20, 32, .72)", display: "grid", placeItems: "center", padding: 16 }}>
          <section role="dialog" aria-modal="true" aria-labelledby="pudo-partner-details-title" style={{ width: "min(100%, 1100px)", maxHeight: "92vh", overflow: "auto", background: "white", borderRadius: 16, padding: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <div><span className="vl-admin-section-label">COMPLETE PARTNER RECORD</span><h2 id="pudo-partner-details-title">{detailPartner.businessName}</h2><p>{detailPartner.contactName} · {detailPartner.email}</p></div>
              <Button variant="ghost" size="sm" onClick={() => { setDetailPartner(null); setDetailData(null); }}>Close</Button>
            </div>
            {detailLoading ? <FeedbackState variant="loading" title="Loading complete partner record" description="Retrieving the partner profile, registered locations, operational records and audit history." /> :
              detailError ? <FeedbackState variant="error" title="Partner details unavailable" description={detailError} /> : detailData ? (
                <div style={{ display: "grid", gap: 24 }}>
                  <section>
                    <h3>Partner account and contact</h3>
                    <div className="vl-admin-shipment-metrics">
                      <article><span>BUSINESS</span><strong>{detailData.partner.businessName || "—"}</strong><small>Registered business name</small></article>
                      <article><span>CONTACT</span><strong>{detailData.partner.contactName || "—"}</strong><small>{detailData.partner.phone || "Phone not recorded"}</small></article>
                      <article><span>LEGAL NAME</span><strong>{detailData.partner.legalName || "Not submitted"}</strong><small>NIN: {detailData.partner.ninMasked || "Not submitted"}</small></article>
                      <article><span>ACCOUNT STATUS</span><strong>{readable(detailData.partner.accountStatus)}</strong><small>{detailData.partner.accountStatusReason || "No current status reason recorded"}</small></article>
                      <article><span>IDENTITY SUBMISSION</span><strong>{readable(detailData.partner.identitySubmissionStatus)}</strong><small>Verification: {readable(detailData.partner.identityVerificationStatus)}</small></article>
                    </div>
                    <p className="vl-admin-shipments-footnote">Partner ID: {detailData.partner.uid} · Registered: {formatDate(detailData.partner.createdAt)} · Profile completed: {formatDate(detailData.partner.profileCompletedAt)} · Selfie submitted: {detailData.partner.selfieSubmitted ? "Yes (restricted view)" : "No"}</p>
                  </section>

                  <section>
                    <h3>Registered PUDO locations ({detailData.locations.length})</h3>
                    {detailData.locations.length === 0 ? <p>This partner has not submitted a PUDO location application.</p> : detailData.locations.map((location) => (
                      <article key={location.locationId} style={{ border: "1px solid #d9e0e8", borderRadius: 12, padding: 18, marginTop: 14 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                          <div><h4>{location.name || "Unnamed PUDO location"}</h4><p>{location.partnerBusinessName} · {location.address || "Address not recorded"}</p><small>Location ID: {location.locationId}</small></div>
                          <StatusBadge label={readable(location.lifecycle)} tone={location.lifecycle === "active" ? "success" : location.lifecycle === "withdrawn" ? "danger" : "warning"} />
                        </div>
                        {location.registrationNote && <p><strong>Partner notes:</strong> {location.registrationNote}</p>}
                        <p><strong>Coordinates:</strong> {location.geo?.latitude ?? "—"}, {location.geo?.longitude ?? "—"} · Capture: {location.geo?.captureMethod ?? "not recorded"}{location.geo?.accuracyMeters !== null && location.geo?.accuracyMeters !== undefined ? ` · Accuracy ±${location.geo.accuracyMeters} m` : ""}</p>
                        <p><strong>Submitted:</strong> {formatDate(location.submittedAt)} · <strong>Last updated:</strong> {formatDate(location.updatedAt)}</p>
                        <div className="vl-admin-shipment-metrics">
                          <article><span>APPLICATION</span><strong>{readable(location.application?.status ?? "not_recorded")}</strong><small>Partner application record</small></article>
                          <article><span>LOCATION APPROVAL</span><strong>{readable(location.approval?.status ?? "pending_review")}</strong><small>{location.approval?.reason || "Awaiting Admin location approval"} · Admin: {location.approval?.actorUid || "—"}</small></article>
                          <article><span>ACTIVATION</span><strong>{readable(location.activation?.status ?? "not_activated")}</strong><small>{location.activation?.reason || "No activation reason recorded"}</small></article>
                          <article><span>CAPABILITIES</span><strong>{location.capabilities.length}</strong><small>{location.capabilities.map(readable).join(", ") || "No approved capabilities"}</small></article>
                        </div>
                        <div style={{ marginTop: 12 }}>
                          <strong>Operating availability and capacity</strong>
                          {location.operations ? <>
                            <p>Configuration version: {location.operations.version ?? "—"} · Capability version: {location.operations.capabilityVersion ?? "—"}</p>
                            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", background: "#f5f7fa", padding: 12, borderRadius: 8 }}>{JSON.stringify(location.operations.availability, null, 2)}</pre>
                            {location.operations.capacity.length ? <ul>{location.operations.capacity.map((limit) => <li key={limit.capabilityId}>{readable(limit.capabilityId)}: {limit.maximum} {limit.unit} ({readable(limit.basis)})</li>)}</ul> : <p>No capacity limits configured.</p>}
                          </> : <p>Operating availability and capacity have not been configured.</p>}
                        </div>
                        {location.auditHistory.length > 0 && <div style={{ marginTop: 12 }}><strong>Location activity history</strong><ul>{location.auditHistory.map((event) => <li key={event.id}>{readable(event.action)} · {formatDate(event.timestamp)} · {event.actorUid || "Actor not recorded"}{event.reason ? ` · ${event.reason}` : ""}</li>)}</ul></div>}
                      </article>
                    ))}
                  </section>

                  <section>
                    <h3>Partner account action history</h3>
                    {detailData.history.length === 0 ? <p>No account actions or reports have been recorded.</p> : <ul>{detailData.history.map((event) => <li key={event.id}>{readable(event.action)} · {formatDate(event.createdAt)} · {event.previousStatus ? readable(event.previousStatus) + " → " : ""}{event.newStatus ? readable(event.newStatus) : ""} · Admin: {event.actorUid || "not recorded"} · {event.reason}</li>)}</ul>}
                  </section>
                </div>
              ) : null}
          </section>
        </div>
      )}

      {selfiePartner && (
        <div role="presentation" style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(12, 20, 32, .72)", display: "grid", placeItems: "center", padding: 24 }}>
          <section role="dialog" aria-modal="true" aria-labelledby="pudo-selfie-title" style={{ width: "min(100%, 520px)", maxHeight: "90vh", overflow: "auto", background: "white", borderRadius: 16, padding: 24 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
              <div><span className="vl-admin-section-label">PRIVATE IDENTITY DOCUMENT</span><h2 id="pudo-selfie-title">{selfiePartner.legalName || selfiePartner.contactName}</h2><p>{selfiePartner.businessName}</p></div>
              <Button variant="ghost" size="sm" leadingIcon={<X size={16} />} onClick={() => setSelfiePartner(null)}>Close</Button>
            </div>
            {selfieLoading ? <FeedbackState variant="loading" title="Retrieving private selfie" /> : selfieError ? <FeedbackState variant="error" title="Selfie unavailable" description={selfieError} /> : selfieUrl ? (
              <div style={{ display: "grid", justifyItems: "center", gap: 12 }}>
                <Image src={selfieUrl} alt={`Submitted identity selfie for ${selfiePartner.legalName || selfiePartner.contactName}`} width={360} height={360} unoptimized style={{ width: "100%", maxWidth: 360, height: "auto", objectFit: "contain", borderRadius: 12 }} />
                <p className="vl-admin-shipments-footnote">Private access expires {formatDate(selfieExpiry)}. Close this window when finished.</p>
              </div>
            ) : <FeedbackState variant="empty" icon={<Camera size={24} />} title="No selfie available" />}
          </section>
        </div>
      )}
    </WorkspaceShell>
  );
}
