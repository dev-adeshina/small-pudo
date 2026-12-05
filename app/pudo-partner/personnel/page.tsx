"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, LayoutDashboard, LogOut, PackageSearch, Pencil, Plus, UserRound, UserX } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { FeedbackState } from "@/components/design-system/FeedbackState";

type Application = {
  locationId: string;
  locationName: string;
  status: string;
  lifecycle?: string;
  operationalStatus?: string;
};
type Personnel = { personnelId: string; name: string; phone: string; email: string; role: string; status: "active" | "inactive" };

const roleOptions = [
  { value: "bike_rider", label: "Bike rider" },
  { value: "driver", label: "Driver" },
  { value: "parcel_handler", label: "Parcel handler" },
  { value: "collection_personnel", label: "Collection personnel" },
  { value: "delivery_personnel", label: "Delivery personnel" },
];

function isActivatedLocation(item: Application | undefined) {
  return item?.lifecycle === "active" && item.operationalStatus === "active";
}

const navigation: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Incoming parcels", href: "/pudo-partner/incoming-parcels", section: "OPERATIONS", icon: PackageSearch },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

export default function PudoPersonnelPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [locationId, setLocationId] = useState("");
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");
  const [editingId, setEditingId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => onAuthStateChanged(auth, current => {
    setUser(current);
    if (!current) { setLoading(false); router.replace("/pudo-partner/sign-in"); }
  }), [router]);

  const requestHeaders = useCallback(async () => {
    if (!user) throw new Error("Please sign in again.");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }, [user]);

  const loadPersonnel = useCallback(async (selectedLocationId: string) => {
    if (!user || !selectedLocationId) { setPersonnel([]); return; }
    const response = await fetch(`/api/pudo-partner/personnel?locationId=${encodeURIComponent(selectedLocationId)}`, {
      headers: await requestHeaders(), cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load personnel.");
    setPersonnel(data.personnel ?? []);
  }, [requestHeaders, user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setError("");
      try {
        const response = await fetch("/api/pudo-partner/applications", {
          headers: await requestHeaders(), cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load your PUDO locations.");
        const rows: Application[] = data.applications ?? [];
        if (cancelled) return;
        setApplications(rows);
        const initialLocation = rows.find(isActivatedLocation) ?? rows[0];
        const first = initialLocation?.locationId ?? "";
        setLocationId(first);
        if (first && isActivatedLocation(initialLocation)) await loadPersonnel(first);
        else setPersonnel([]);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load personnel.");
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [user, requestHeaders, loadPersonnel]);

  const activeCount = useMemo(() => personnel.filter(item => item.status === "active").length, [personnel]);
  const selectedLocation = applications.find(item => item.locationId === locationId);
  const canManagePersonnel = isActivatedLocation(selectedLocation);

  async function changeLocation(nextId: string) {
    setLocationId(nextId); setError(""); setNotice("");
    resetForm();
    const selected = applications.find(item => item.locationId === nextId);
    if (!isActivatedLocation(selected)) {
      setPersonnel([]);
      setNotice("Personnel registration and management become available after this PUDO location is activated.");
      return;
    }
    try { await loadPersonnel(nextId); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load personnel."); }
  }

  function beginEdit(item: Personnel) {
    setEditingId(item.personnelId); setName(item.name); setPhone(item.phone); setEmail(item.email); setRole(item.role); setNotice(""); setError("");
  }

  function resetForm() { setEditingId(""); setName(""); setPhone(""); setEmail(""); setRole(""); }

  async function savePersonnel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wasEditing = Boolean(editingId);
    setBusy(true); setError(""); setNotice("");
    try {
      const headers = { ...(await requestHeaders()), "Content-Type": "application/json" };
      const response = await fetch("/api/pudo-partner/personnel", {
        method: editingId ? "PATCH" : "POST",
        headers,
        body: JSON.stringify({ locationId, ...(editingId ? { personnelId: editingId } : {}), name, phone, email, role }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to save personnel.");
      resetForm();
      await loadPersonnel(locationId);
      setNotice(wasEditing ? "Personnel record updated." : "Personnel member registered.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save personnel.");
    } finally { setBusy(false); }
  }

  async function deactivate(item: Personnel) {
    if (!window.confirm(`Deactivate ${item.name}? The record will remain in the station history.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/pudo-partner/personnel", {
        method: "PATCH",
        headers: { ...(await requestHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deactivate", locationId, personnelId: item.personnelId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to deactivate personnel.");
      if (editingId === item.personnelId) resetForm();
      await loadPersonnel(locationId);
      setNotice("Personnel member deactivated. The audit record has been retained.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to deactivate personnel.");
    } finally { setBusy(false); }
  }

  async function reactivate(item: Personnel) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/pudo-partner/personnel", {
        method: "PATCH",
        headers: { ...(await requestHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_status", status: "active", locationId, personnelId: item.personnelId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to reactivate worker.");
      await loadPersonnel(locationId);
      setNotice("Worker reactivated. The status change has been recorded.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reactivate worker.");
    } finally { setBusy(false); }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try { await signOut(auth); router.replace("/pudo-partner/sign-in"); }
    catch { setError("We could not sign you out. Please try again."); setSigningOut(false); }
  }

  if (loading) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Loading station personnel" description="Checking your partner access and registered locations." /></div></main>;

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="PUDO PARTNER"
      navigation={navigation}
      topbarContent={<Button variant="outline" size="sm" leadingIcon={<LogOut size={15} />} onClick={handleSignOut} loading={signingOut}>Sign out</Button>}
      breadcrumbs={[{ label: "PUDO workspace", href: "/pudo-partner" }, { label: "Personnel" }]}
    >
      <div className="vl-pudo-dashboard">
        <PageHeader
          eyebrow="Station management"
          title="Personnel"
          description="Maintain worker profiles, contact details, operational roles and active status for this PUDO location."
        />
        {error && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Something needs attention" description={error} /></div>}
        {notice && <p className="vl-pudo-footnote" role="status">{notice}</p>}
        {applications.length === 0 ? (
          <SurfaceCard><FeedbackState variant="empty" title="No PUDO location registered" description="Register a station before adding its personnel." action={<Link className="vl-button vl-button--primary" href="/pudo-partner#locations">Register a location</Link>} /></SurfaceCard>
        ) : (
          <>
            <SurfaceCard>
              <div className="vl-pudo-form">
                <label className="vl-field">
                  <span className="vl-field__label">PUDO location</span>
                  <select className="vl-field__input" value={locationId} onChange={event => void changeLocation(event.target.value)}>
                    {applications.map(item => <option key={item.locationId} value={item.locationId}>{item.locationName || "PUDO location"} — {isActivatedLocation(item) ? "Activated" : item.operationalStatus === "suspended" ? "Suspended" : "Not activated"}</option>)}
                  </select>
                </label>
                {canManagePersonnel && <div className="vl-pudo-metric"><span className="vl-pudo-metric__label">Active personnel</span><strong>{activeCount}</strong><span className="vl-pudo-metric__hint">Roster entries for this location</span></div>}
              </div>
            </SurfaceCard>

            {!canManagePersonnel ? (
              <SurfaceCard><FeedbackState variant="empty" title="PUDO activation required" description="Personnel registration and management are locked until Admin approval activates this location and enables its standard capabilities." /></SurfaceCard>
            ) : (
              <>
            <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">PERSONNEL REGISTER</span><h2>{editingId ? "Update personnel" : "Register personnel"}</h2><p>Register each worker with a reachable phone number and the operational role they perform at this location.</p></div></div>
            <SurfaceCard>
              <form className="vl-pudo-form" onSubmit={savePersonnel}>
                <label className="vl-field"><span className="vl-field__label">Full name</span><input className="vl-field__input" value={name} onChange={event => setName(event.target.value)} required maxLength={120} disabled={busy} /></label>
                <label className="vl-field"><span className="vl-field__label">Phone number</span><input className="vl-field__input" type="tel" value={phone} onChange={event => setPhone(event.target.value)} required maxLength={30} disabled={busy} placeholder="+234..." /></label>
                <label className="vl-field"><span className="vl-field__label">Email address (optional)</span><input className="vl-field__input" type="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254} disabled={busy} /></label>
                <label className="vl-field"><span className="vl-field__label">Operational role</span><select className="vl-field__input" value={role} onChange={event => setRole(event.target.value)} required disabled={busy}>
                  <option value="">Select a role</option>
                  {roleOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select></label>
                <div className="vl-pudo-form-actions">
                  <Button type="submit" loading={busy} leadingIcon={editingId ? <Pencil size={16} /> : <Plus size={16} />}>{editingId ? "Save changes" : "Register person"}</Button>
                  {editingId && <Button type="button" variant="secondary" onClick={resetForm} disabled={busy}>Cancel edit</Button>}
                </div>
              </form>
            </SurfaceCard>

            <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">CURRENT ROSTER</span><h2>Registered people</h2></div></div>
            <SurfaceCard>
              {personnel.length === 0 ? (
                <FeedbackState variant="empty" title="No personnel registered" description="Add the first person who works at this location." />
              ) : (
                <div className="vl-pudo-location-list">
                  {personnel.map(item => (
                    <article className="vl-pudo-location-row" key={item.personnelId}>
                      <span className="vl-pudo-location-icon"><UserRound size={19} /></span>
                      <div className="vl-pudo-location-copy"><strong>{item.name}</strong><small>{roleOptions.find(option => option.value === item.role)?.label ?? item.role}</small><small>{item.phone}{item.email ? ` · ${item.email}` : ""}</small></div>
                      <StatusBadge label={item.status === "active" ? "Active" : "Inactive"} tone={item.status === "active" ? "success" : "neutral"} />
                      {item.status === "active" && <Button size="sm" variant="secondary" leadingIcon={<Pencil size={14} />} onClick={() => beginEdit(item)} disabled={busy}>Edit</Button>}
                      {item.status === "active" && <Button size="sm" variant="outline" leadingIcon={<UserX size={14} />} onClick={() => void deactivate(item)} disabled={busy}>Deactivate</Button>}
                      {item.status === "inactive" && <Button size="sm" variant="secondary" onClick={() => void reactivate(item)} disabled={busy}>Reactivate</Button>}
                    </article>
                  ))}
                </div>
              )}
            </SurfaceCard>
              </>
            )}
          </>
        )}
        <p className="vl-pudo-footnote">Worker profiles are location-scoped operational identities, not Firebase login accounts. They do not grant Admin or partner permissions. The authenticated PUDO Partner manages the roster; worker actions must be separately attributed to the named worker when operational workflows support them.</p>
      </div>
    </WorkspaceShell>
  );
}
