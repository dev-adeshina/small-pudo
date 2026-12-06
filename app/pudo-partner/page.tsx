"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, ClipboardList, Package, PackageSearch, Camera, Bike, CalendarClock, MapPin, Plus, LogOut, LayoutDashboard } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { NIGERIAN_STATES } from "@/lib/geo/nigeria-location";

type PartnerProfile = {
  businessName: string;
  contactName: string;
  email: string;
  legalName?: string;
  ninMasked?: string;
  selfieSubmitted?: boolean;
  profileCompletionStatus?: "complete" | "incomplete";
  identitySubmissionStatus?: "not_submitted" | "submitted";
  identityVerificationStatus?: "not_started" | "pending" | "verified" | "rejected";
  accountStatus: "pending" | "approved" | "suspended" | "revoked";
};
type Application = { locationId: string; locationName: string; status: string; lifecycle?: string; operationalStatus?: string; createdAt?: unknown };
type DashboardLocation = {
  locationId: string; locationName: string; address: string; lifecycle: string;
  approvalStatus: string; activationStatus: string; active: boolean;
  currentAvailability: "not_active" | "not_configured" | "temporarily_unavailable" | "open_now" | "closed_now";
  availabilityConfigured: boolean; capacityLimitCount: number; capacityConfigurationStale: boolean;
};
type DashboardActivity = {
  id: string; locationId: string; locationName: string; action: string; label: string;
  actorType: string; timestamp: unknown; version: number | null; availabilityStatus: string | null;
};
type PartnerDashboardData = {
  locations: DashboardLocation[];
  recentActivity: DashboardActivity[];
  summary: { totalLocations: number; activeLocations: number; openNow: number; temporarilyUnavailable: number; capacityNeedsAttention: number };
};

const navigation: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner#overview", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Shipments", href: "/pudo-partner#shipments", section: "OPERATIONS", icon: Package },
  { label: "Parcel intake", href: "/pudo-partner#intake", section: "OPERATIONS", icon: Camera },
  { label: "Door pickup", href: "/pudo-partner#door-pickup", section: "OPERATIONS", icon: Bike },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Parcel timeline", href: "/pudo-partner/parcel-operations", section: "OPERATIONS", icon: ClipboardList },
  { label: "Parcel movements", href: "/pudo-partner/parcel-movements", section: "OPERATIONS", icon: Bike },
  { label: "Activity history", href: "/pudo-partner/activity-history", section: "OPERATIONS", icon: Activity },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
  { label: "Assignments", href: "/pudo-partner#assignments", section: "STATION", icon: CalendarClock },
  { label: "Station profile", href: "/pudo-partner#locations", section: "STATION", icon: MapPin },
];

function formatActivityTimestamp(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Time unavailable";
  let date: Date;
  if (typeof value === "object" && value !== null) {
    const timestamp = value as { seconds?: unknown; _seconds?: unknown; toDate?: () => Date };
    if (typeof timestamp.toDate === "function") date = timestamp.toDate();
    else {
      const seconds = Number(timestamp.seconds ?? timestamp._seconds);
      date = Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(Number.NaN);
    }
  } else {
    date = new Date(value as string | number);
  }
  if (!Number.isFinite(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

const statusLabel = (status: string) => ({
  submitted: "Submitted — awaiting Admin review",
  pending_inspection: "Awaiting physical inspection",
  inspection_recorded: "Inspection recorded",
  clarification_required: "Clarification requested",
  approved: "Approved and activated",
  approved_to_activate: "Approved and activated",
  not_approved: "Not approved",
}[status] ?? status.replaceAll("_", " "));

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (status === "approved" || status === "approved_to_activate") return "success";
  if (status === "not_approved") return "danger";
  if (status === "clarification_required") return "warning";
  if (status === "submitted" || status === "pending_inspection") return "info";
  return "neutral";
}

export default function PudoPartnerDashboard() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<PartnerProfile | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [dashboard, setDashboard] = useState<PartnerDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileNotice, setProfileNotice] = useState("");
  const [legalName, setLegalName] = useState("");
  const [nin, setNin] = useState("");
  const [selfieFile, setSelfieFile] = useState<File | null>(null);
  const [identityConsent, setIdentityConsent] = useState(false);
  const [locationName, setLocationName] = useState("");
  const [address, setAddress] = useState("");
  const [locationState, setLocationState] = useState("");
  const [locationCity, setLocationCity] = useState("");
  const [note, setNote] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");

  useEffect(() => onAuthStateChanged(auth, current => {
    setUser(current);
    if (!current) { setLoading(false); router.replace("/pudo-partner/sign-in"); }
  }), [router]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        setError("");
        const headers = { Authorization: `Bearer ${token}` };
        const [accountResponse, applicationsResponse, dashboardResponse] = await Promise.all([
          fetch("/api/pudo-partner/account", { headers, cache: "no-store" }),
          fetch("/api/pudo-partner/applications", { headers, cache: "no-store" }),
          fetch("/api/pudo-partner/dashboard", { headers, cache: "no-store" }),
        ]);
        const accountData = await accountResponse.json();
        const applicationsData = await applicationsResponse.json();
        const dashboardData = await dashboardResponse.json();
        if (!accountResponse.ok) throw new Error(accountData.error || "Unable to load partner account.");
        if (!applicationsResponse.ok) throw new Error(applicationsData.error || "Unable to load applications.");
        if (!dashboardResponse.ok) throw new Error(dashboardData.error || "Unable to load station activity.");
        if (!cancelled) {
          setProfile(accountData.profile);
          setApplications(applicationsData.applications ?? []);
          setDashboard(dashboardData);
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load partner workspace.");
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [user, reloadKey]);

  const awaitingReview = useMemo(() => applications.filter(item =>
    ["submitted", "pending_inspection", "inspection_recorded", "clarification_required"].includes(item.status)
  ).length, [applications]);

  async function completePartnerProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileBusy(true);
    setError("");
    setProfileNotice("");
    try {
      if (!user) throw new Error("Please sign in again.");
      if (!/^\d{11}$/.test(nin.trim())) throw new Error("Enter an 11-digit NIN.");
      if (!selfieFile) throw new Error("Capture or select a selfie photograph.");
      if (!identityConsent) throw new Error("Please confirm your consent to store these identity details.");

      const token = await user.getIdToken();
      const upload = new FormData();
      upload.append("file", selfieFile);
      const uploadResponse = await fetch("/api/pudo-partner/identity/selfie", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: upload,
      });
      const uploadData = await uploadResponse.json();
      if (!uploadResponse.ok || typeof uploadData.assetId !== "string") {
        throw new Error(uploadData.error || "Unable to securely upload your selfie.");
      }

      const response = await fetch("/api/pudo-partner/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ legalName, nin: nin.trim(), selfiePublicId: uploadData.assetId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to complete your partner profile.");

      setNin("");
      setSelfieFile(null);
      setIdentityConsent(false);
      setProfileNotice("Your partner profile is complete. Identity verification has not yet been performed.");
      setReloadKey(key => key + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to complete your partner profile.");
    } finally {
      setProfileBusy(false);
    }
  }

  async function submitApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      if (!user) throw new Error("Please sign in again.");
      const token = await user.getIdToken();
      const result = await fetch("/api/pudo-partner/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          locationName, address, state: locationState, city: locationCity, registrationNote: note,
          latitude: Number(latitude), longitude: Number(longitude), captureMethod: "manual",
        }),
      });
      const data = await result.json();
      if (!result.ok) throw new Error(data.error || "Unable to submit application.");
      router.push(`/pudo-partner/applications/${data.application.locationId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit application.");
    } finally { setBusy(false); }
  }

  async function handleSignOut() {
    setSigningOut(true);
    setError("");
    try {
      await signOut(auth);
      router.replace("/pudo-partner/sign-in");
    } catch {
      setError("We could not sign you out. Please try again.");
      setSigningOut(false);
    }
  }

  if (loading) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Loading your PUDO workspace" description="Checking your partner account and location applications." /></div></main>;
  if (!user || !profile) return (
    <main className="vl-workspace">
      <div className="vl-workspace__content">
        <FeedbackState
          variant="error"
          title="Partner workspace unavailable"
          description={error || "Sign in with your verified PUDO partner account to continue."}
          action={
            <div className="vl-pudo-feedback-actions">
              {user && (
                <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                  Try again
                </Button>
              )}
              <Link href="/pudo-partner/sign-in" className="vl-button vl-button--primary vl-button--sm">
                Partner sign in
              </Link>
            </div>
          }
        />
      </div>
    </main>
  );

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="PUDO PARTNER"
      navigation={profile.accountStatus === "approved" ? navigation : navigation.filter((item) => item.section === "WORKSPACE" || item.label === "Station profile")}
      topbarContent={
        <div className="vl-pudo-topbar" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="vl-pudo-topbar__identity">PUDO PARTNER</span>
          <Button variant="outline" size="sm" leadingIcon={<LogOut size={15} />} onClick={handleSignOut} loading={signingOut}>Sign out</Button>
        </div>
      }
      breadcrumbs={[{ label: "PUDO workspace" }, { label: "Overview" }]}
    >
      <div className="vl-pudo-dashboard" id="overview">
        <PageHeader
          eyebrow="PUDO station workspace"
          title={profile.businessName}
          description={`Welcome, ${profile.contactName}. Manage your station, shipment handling and operational activity from one place.`}
          actions={profile.accountStatus === "approved" ? <a className="vl-button vl-button--primary" href="#locations"><Plus size={16} /> Add location</a> : undefined}
        />

        {error && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Something needs attention" description={error} /></div>}
        {profile.accountStatus === "pending" && <div className="vl-pudo-alert"><FeedbackState variant="empty" title="Awaiting Admin approval" description="You can complete your partner profile, but you cannot register PUDO locations or use partner operational functions until an Admin approves your account." /></div>}
        {profile.accountStatus === "suspended" && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Partner account suspended" description="Partner operational access is disabled. Contact VeriLyft Admin for assistance." /></div>}
        {profile.accountStatus === "revoked" && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Partner approval revoked" description="Your partner account is no longer authorised to access PUDO onboarding or operational functions." /></div>}
        {profileNotice && <p className="vl-pudo-footnote" role="status">{profileNotice}</p>}

        <section className="vl-pudo-section-heading" id="partner-profile">
          <div>
            <span className="vl-page-header__eyebrow">ACCOUNT PROFILE</span>
            <h2>Partner profile</h2>
            <p>Complete your identity details so your partner account has the information required for future verification.</p>
          </div>
        </section>
        <SurfaceCard>
          {profile.profileCompletionStatus === "complete" ? (
            <div className="vl-pudo-location-list">
              <article className="vl-pudo-location-row">
                <span className="vl-pudo-location-icon"><Camera size={19} /></span>
                <div className="vl-pudo-location-copy">
                  <strong>{profile.legalName || profile.contactName}</strong>
                  <small>NIN: {profile.ninMasked || "Submitted"} · Selfie photograph submitted</small>
                  <small>Identity verification has not been performed. Your information is stored for a future verification step.</small>
                </div>
                <StatusBadge label="Profile complete" tone="success" />
              </article>
            </div>
          ) : (
            <form className="vl-pudo-form" onSubmit={completePartnerProfile}>
              <label className="vl-field vl-pudo-form-wide">
                <span className="vl-field__label">Full legal name</span>
                <input className="vl-field__input" value={legalName} onChange={event => setLegalName(event.target.value)} required maxLength={160} autoComplete="name" disabled={profileBusy} />
              </label>
              <label className="vl-field">
                <span className="vl-field__label">National Identification Number (NIN)</span>
                <input className="vl-field__input" type="text" inputMode="numeric" autoComplete="off" value={nin} onChange={event => setNin(event.target.value.replace(/\D/g, "").slice(0, 11))} required minLength={11} maxLength={11} pattern="[0-9]{11}" placeholder="11-digit NIN" disabled={profileBusy} />
              </label>
              <label className="vl-field">
                <span className="vl-field__label">Selfie photograph</span>
                <input className="vl-field__input" type="file" accept="image/jpeg,image/png,image/webp" capture="user" onChange={event => setSelfieFile(event.target.files?.[0] ?? null)} required disabled={profileBusy} />
                <small>Take a clear photo of your face. JPG, PNG or WebP; maximum 5MB.</small>
              </label>
              {selfieFile && <p className="vl-pudo-footnote vl-pudo-form-wide">Selected photograph: {selfieFile.name}</p>}
              <label className="vl-field vl-pudo-form-wide">
                <span className="vl-field__label">
                  <input type="checkbox" checked={identityConsent} onChange={event => setIdentityConsent(event.target.checked)} required disabled={profileBusy} />
                  {" "}I consent to VeriLyft securely storing the NIN and selfie I submit for future identity verification and related PUDO account administration.
                </span>
              </label>
              <div className="vl-pudo-form-actions">
                <Button type="submit" loading={profileBusy} leadingIcon={<Camera size={16} />}>Complete partner profile</Button>
              </div>
              <p className="vl-pudo-footnote vl-pudo-form-wide">Submitting these details only completes your profile. It does not verify your NIN or authenticate your identity. Your NIN is not shown again after submission, and the selfie is stored using private image delivery.</p>
            </form>
          )}
        </SurfaceCard>

        <section className="vl-pudo-metrics" aria-label="Partner account summary">
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">Account status</span><strong>{profile.accountStatus.replace(/_/g, " ")}</strong><span className="vl-pudo-metric__hint">Admin approval controls PUDO onboarding eligibility</span></article>
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">Registered locations</span><strong>{applications.length}</strong><span className="vl-pudo-metric__hint">Location applications on this account</span></article>
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">In review</span><strong>{awaitingReview}</strong><span className="vl-pudo-metric__hint">Awaiting Admin review or follow-up</span></article>
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">Temporarily unavailable</span><strong>{dashboard?.summary.temporarilyUnavailable ?? "—"}</strong><span className="vl-pudo-metric__hint">Stations temporarily closed by partner configuration</span></article>
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">Active locations</span><strong>{dashboard?.summary.activeLocations ?? "—"}</strong><span className="vl-pudo-metric__hint">Approved and activated stations</span></article>
          <article className="vl-pudo-metric"><span className="vl-pudo-metric__label">Open now</span><strong>{dashboard?.summary.openNow ?? "—"}</strong><span className="vl-pudo-metric__hint">Based on each station&apos;s configured local schedule</span></article>
          <article className="vl-pudo-metric vl-pudo-metric--quiet"><span className="vl-pudo-metric__label">Capacity needs attention</span><strong>{dashboard?.summary.capacityNeedsAttention ?? "—"}</strong><span className="vl-pudo-metric__hint">Stale after a capability change</span></article>
        </section>

        <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">YOUR STATION</span><h2>Location overview</h2></div><a href="#locations" className="vl-pudo-text-link">Manage locations</a></div>
        <SurfaceCard className="vl-pudo-locations" >
          {applications.length === 0 ? (
            <FeedbackState variant="empty" title="No location added yet" description="Register the physical location you want to operate as a VeriLyft PUDO station." action={<a className="vl-button vl-button--primary" href="#locations">Register a location</a>} />
          ) : (
            <div className="vl-pudo-location-list">
              {applications.map(item => (
                <article className="vl-pudo-location-row" key={item.locationId}>
                  <span className="vl-pudo-location-icon"><MapPin size={19} /></span>
                  <div className="vl-pudo-location-copy">
                    <strong>{item.locationName || "PUDO location"}</strong>
                    <small>Location reference: {item.locationId}</small>
                    <small>{dashboard?.locations.find(location => location.locationId === item.locationId)?.address ?? ""}</small>
                  </div>
                  <div className="vl-pudo-location-status">
                    <StatusBadge label={statusLabel(item.status)} tone={statusTone(item.status)} />
                    {(() => {
                      const location = dashboard?.locations.find(entry => entry.locationId === item.locationId);
                      if (!location?.active) return <StatusBadge label="Not operational" tone="neutral" />;
                      const labels = { open_now: "Open now", closed_now: "Closed now", temporarily_unavailable: "Temporarily unavailable", not_configured: "Hours not configured", not_active: "Not active" };
                      const tone = location.currentAvailability === "open_now" ? "success" : location.currentAvailability === "temporarily_unavailable" ? "warning" : "neutral";
                      return <StatusBadge label={labels[location.currentAvailability]} tone={tone} />;
                    })()}
                    {dashboard?.locations.find(location => location.locationId === item.locationId)?.capacityConfigurationStale && <StatusBadge label="Capacity reconfirmation needed" tone="warning" />}
                  </div>
                  <Link className="vl-button vl-button--secondary vl-button--sm" href={`/pudo-partner/applications/${item.locationId}`}>View details</Link>
                </article>
              ))}
            </div>
          )}
        </SurfaceCard>

        <div className="vl-pudo-section-heading" id="shipments"><div><span className="vl-page-header__eyebrow">DAILY OPERATIONS</span><h2>Station operations</h2><p>Use the parcel timeline for identification, intake and inspection, and parcel movements for collections, handovers and delivery.</p></div></div>
        <section className="vl-pudo-operations-grid">
          <article className="vl-pudo-operation-card"><span className="vl-pudo-operation-icon"><PackageSearch size={19} /></span><div><h3>Incoming parcels</h3><p>Find a confirmed booking, identify each parcel and attach its identification photographs.</p><Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/parcel-operations?stage=incoming">Identify incoming parcel</Link></div></article>
          <article className="vl-pudo-operation-card" id="intake"><span className="vl-pudo-operation-icon"><Camera size={19} /></span><div><h3>Parcel intake</h3><p>Record physical receipt, photographs, actual measurements, condition and intake decisions.</p><Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/parcel-operations?stage=intake">Open parcel intake</Link></div></article>
          <article className="vl-pudo-operation-card" id="door-pickup"><span className="vl-pudo-operation-icon"><Bike size={19} /></span><div><h3>Door pickup</h3><p>Record and review local collection and delivery movements carried out by your registered personnel.</p><Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/parcel-movements">Manage collection movements</Link></div></article>
          <article className="vl-pudo-operation-card" id="personnel"><span className="vl-pudo-operation-icon"><Activity size={19} /></span><div><h3>Personnel</h3><p>Maintain the people registered to work for this PUDO location and their operational roles.</p>{profile.accountStatus === "approved" ? <Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/personnel">Manage personnel</Link> : <span className="vl-pudo-coming">Available after Admin approval</span>}</div></article>
          <article className="vl-pudo-operation-card" id="assignments"><span className="vl-pudo-operation-icon"><CalendarClock size={19} /></span><div><h3>Assignments</h3><p>Assign registered personnel to parcel handling and review who is responsible for each recorded activity.</p><Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/parcel-operations">Manage parcel assignments</Link></div></article>
          <article className="vl-pudo-operation-card"><span className="vl-pudo-operation-icon"><ClipboardList size={19} /></span><div><h3>Custody and dispatch</h3><p>Record physical handovers, dispatch to transport providers, destination receipt and recipient fulfilment.</p><Link className="vl-button vl-button--secondary vl-button--sm" href="/pudo-partner/parcel-movements">Open parcel movements</Link></div></article>
        </section>


        <section className="vl-pudo-activity-section" aria-labelledby="recent-station-activity">
          <div className="vl-pudo-section-heading">
            <div><span className="vl-page-header__eyebrow">AUDIT TRAIL</span><h2 id="recent-station-activity">Recent station activity</h2><p>Recorded location and operating-configuration changes for your stations.</p></div>
          </div>
          <SurfaceCard>
            {!dashboard?.recentActivity.length ? (
              <FeedbackState variant="empty" title="No station activity recorded yet" description="Location submissions, Admin activation and availability or capacity changes will appear here when recorded." />
            ) : (
              <div className="vl-pudo-location-list">
                {dashboard.recentActivity.map(event => (
                  <article className="vl-pudo-location-row" key={`${event.locationId}-${event.id}`}>
                    <span className="vl-pudo-location-icon"><Activity size={18} /></span>
                    <div className="vl-pudo-location-copy">
                      <strong>{event.label}</strong>
                      <small>{event.locationName} · {event.actorType.replaceAll("_", " ")}</small>
                      <small>{formatActivityTimestamp(event.timestamp)}</small>
                    </div>
                    {event.version !== null && <StatusBadge label={`Version ${event.version}`} tone="info" />}
                  </article>
                ))}
              </div>
            )}
          </SurfaceCard>
        </section>
        <section id="locations" className="vl-pudo-register">
          <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">LOCATION MANAGEMENT</span><h2>Register a PUDO location</h2><p>Submit a physical station for VeriLyft Operations review. Submission alone does not verify, approve or activate it.</p></div></div>
          <SurfaceCard>
            {profile.accountStatus !== "approved" ? <FeedbackState variant="empty" title="Admin approval required" description="Location registration becomes available after your partner account is approved." /> : <form className="vl-pudo-form" onSubmit={submitApplication}>
              <label className="vl-field"><span className="vl-field__label">Location name</span><input className="vl-field__input" required maxLength={160} value={locationName} onChange={e=>setLocationName(e.target.value)} disabled={busy}/></label>
              <label className="vl-field"><span className="vl-field__label">State</span><select className="vl-field__input" required value={locationState} onChange={e=>setLocationState(e.target.value)} disabled={busy}><option value="">Select state</option>{NIGERIAN_STATES.map(state=><option key={state} value={state}>{state}</option>)}</select></label>
              <label className="vl-field"><span className="vl-field__label">City / area</span><input className="vl-field__input" required maxLength={120} value={locationCity} onChange={e=>setLocationCity(e.target.value)} placeholder="e.g. Bariga, Ikeja, GRA" disabled={busy}/><small>Enter the actual city, town or neighbourhood where this station is located.</small></label>
              <label className="vl-field vl-pudo-form-wide"><span className="vl-field__label">Physical address</span><textarea className="vl-field__input" required maxLength={1000} rows={3} value={address} onChange={e=>setAddress(e.target.value)} disabled={busy}/></label>
              <label className="vl-field vl-pudo-form-wide"><span className="vl-field__label">Additional information (optional)</span><textarea className="vl-field__input" maxLength={1000} rows={2} value={note} onChange={e=>setNote(e.target.value)} disabled={busy}/></label>
              <label className="vl-field"><span className="vl-field__label">Latitude</span><input className="vl-field__input" type="number" step="any" required value={latitude} onChange={e=>setLatitude(e.target.value)} disabled={busy}/></label>
              <label className="vl-field"><span className="vl-field__label">Longitude</span><input className="vl-field__input" type="number" step="any" required value={longitude} onChange={e=>setLongitude(e.target.value)} disabled={busy}/></label>
              <div className="vl-pudo-form-actions"><Button type="submit" loading={busy} leadingIcon={<Plus size={16} />}>Submit location application</Button></div>
            </form>}
          </SurfaceCard>
        </section>
        <p className="vl-pudo-footnote">Your partner account is separate from VeriLyft Admin. Approval, activation, default capabilities and commercial decisions remain under VeriLyft Admin authority.</p>
      </div>
    </WorkspaceShell>
  );
}
