"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, ClipboardList, LayoutDashboard, LogOut, PackageSearch, Search } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { FeedbackState } from "@/components/design-system/FeedbackState";

type Application = { locationId: string; locationName: string; lifecycle?: string; operationalStatus?: string };
type Worker = { personnelId: string; name: string; role: string; status: "active" | "inactive" };
type IdentifiedParcel = { parcelId: string; parcelReference: string; packageType: string; description: string; quantity: number; declaredWeight: number | null; weightUnit: string | null };
type PendingIdentification = {
  shipmentId: string;
  shipmentReference: string;
  endpoint: "origin" | "destination";
  parcels: Array<{ parcelId: string; parcelReference: string; packageType?: string; description?: string }>;
  idempotencyKey: string;
};
type Identification = {
  shipmentId: string;
  shipmentReference: string;
  serviceType: string | null;
  serviceCode: string | null;
  status: string;
  destination: { type: string; pudoLocationId?: string };
  parcels: IdentifiedParcel[];
  identifiedByWorker: { workerId: string; name: string; role: string };
  custodyAccepted: false;
};

const navigation: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Incoming parcels", href: "/pudo-partner/incoming-parcels", section: "STATION", icon: PackageSearch },
  { label: "Parcel timeline", href: "/pudo-partner/parcel-operations", section: "STATION", icon: ClipboardList },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

function isActivated(item: Application | undefined) {
  return item?.lifecycle === "active" && item.operationalStatus === "active";
}
function roleLabel(role: string) {
  return role.replaceAll("_", " ").replace(/\b\w/g, value => value.toUpperCase());
}

export default function IncomingParcelsPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [locations, setLocations] = useState<Application[]>([]);
  const [locationId, setLocationId] = useState("");
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [workerId, setWorkerId] = useState("");
  const [reference, setReference] = useState("");
  const [identification, setIdentification] = useState<Identification | null>(null);
  const [pendingIdentification, setPendingIdentification] = useState<PendingIdentification | null>(null);
  const [photoFilesByParcel, setPhotoFilesByParcel] = useState<Record<string, File[]>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => onAuthStateChanged(auth, current => {
    setUser(current);
    if (!current) { setLoading(false); router.replace("/pudo-partner/sign-in"); }
  }), [router]);

  const requestHeaders = useCallback(async () => {
    if (!user) throw new Error("Please sign in again.");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }, [user]);

  const loadWorkers = useCallback(async (selectedLocationId: string) => {
    if (!user || !selectedLocationId) { setWorkers([]); setWorkerId(""); return; }
    const response = await fetch(`/api/pudo-partner/personnel?locationId=${encodeURIComponent(selectedLocationId)}`, {
      headers: await requestHeaders(), cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load location workers.");
    const active = (data.personnel ?? []).filter((item: Worker) => item.status === "active") as Worker[];
    setWorkers(active);
    setWorkerId(active[0]?.personnelId ?? "");
  }, [requestHeaders, user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setError("");
      try {
        const response = await fetch("/api/pudo-partner/applications", { headers: await requestHeaders(), cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load your PUDO locations.");
        const rows: Application[] = data.applications ?? [];
        if (cancelled) return;
        setLocations(rows);
        const first = rows.find(isActivated)?.locationId ?? "";
        setLocationId(first);
        if (first) await loadWorkers(first);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load incoming parcels.");
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [user, requestHeaders, loadWorkers]);

  async function changeLocation(nextId: string) {
    setLocationId(nextId); setIdentification(null); setPendingIdentification(null); setPhotoFilesByParcel({}); setNotice(""); setError("");
    try { await loadWorkers(nextId); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load location workers."); }
  }

  async function identify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice(""); setIdentification(null);
    try {
      if (!pendingIdentification) {
        const lookupResponse = await fetch(
          `/api/pudo-partner/parcel-timeline?reference=${encodeURIComponent(reference.trim())}&locationId=${encodeURIComponent(locationId)}`,
          { headers: await requestHeaders(), cache: "no-store" },
        );
        const lookup = await lookupResponse.json();
        if (!lookupResponse.ok) throw new Error(lookup.error || "Unable to find this parcel.");
        if (lookup.endpoint !== "origin") throw new Error("Incoming parcel identification must be recorded at the booked origin PUDO.");
        const pending: PendingIdentification = {
          shipmentId: lookup.shipmentId,
          shipmentReference: lookup.shipmentReference,
          endpoint: lookup.endpoint,
          parcels: lookup.parcels ?? [],
          idempotencyKey: crypto.randomUUID(),
        };
        if (!pending.parcels.length) throw new Error("No parcel items were found for this shipment.");
        setPendingIdentification(pending);
        setPhotoFilesByParcel({});
        setNotice("Shipment found. Add at least one photograph for every parcel before recording identification.");
        return;
      }

      const photoEvidenceIdsByParcel: Record<string, string[]> = {};
      for (const parcel of pendingIdentification.parcels) {
        const files = photoFilesByParcel[parcel.parcelId] ?? [];
        if (files.length < 1 || files.length > 8) {
          throw new Error(`Add between one and eight photographs for ${parcel.parcelReference}.`);
        }
        const evidenceIds: string[] = [];
        for (const file of files) {
          const form = new FormData();
          form.append("locationId", locationId);
          form.append("workerId", workerId);
          form.append("shipmentId", pendingIdentification.shipmentId);
          form.append("parcelId", parcel.parcelId);
          form.append("file", file);
          const upload = await fetch("/api/pudo-partner/parcel-evidence", {
            method: "POST", headers: await requestHeaders(), body: form,
          });
          const uploaded = await upload.json();
          if (!upload.ok || !uploaded.evidenceId) throw new Error(uploaded.error || `Unable to upload a photograph for ${parcel.parcelReference}.`);
          evidenceIds.push(uploaded.evidenceId);
        }
        photoEvidenceIdsByParcel[parcel.parcelId] = evidenceIds;
      }

      const response = await fetch("/api/pudo-partner/incoming-parcels", {
        method: "POST",
        headers: { ...(await requestHeaders()), "Content-Type": "application/json", "Idempotency-Key": pendingIdentification.idempotencyKey },
        body: JSON.stringify({ locationId, workerId, reference: reference.trim(), photoEvidenceIdsByParcel }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to identify this parcel.");
      setIdentification(data.identification as Identification);
      setPendingIdentification(null);
      setPhotoFilesByParcel({});
      setNotice(data.alreadyRecorded ? "This identification was already recorded." : "Each parcel was photographed and its identification was recorded. Physical intake has not been completed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to identify this parcel.");
    } finally { setBusy(false); }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try { await signOut(auth); router.replace("/pudo-partner/sign-in"); }
    catch { setError("We could not sign you out. Please try again."); setSigningOut(false); }
  }

  if (loading) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Loading incoming parcels" description="Checking your partner access and activated locations." /></div></main>;

  const activeLocations = locations.filter(isActivated);
  const canIdentify = Boolean(locationId && workerId && workers.length);

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="PUDO PARTNER"
      navigation={navigation}
      topbarContent={<Button variant="outline" size="sm" leadingIcon={<LogOut size={15} />} onClick={handleSignOut} loading={signingOut}>Sign out</Button>}
      breadcrumbs={[{ label: "PUDO workspace", href: "/pudo-partner" }, { label: "Incoming parcels" }]}
    >
      <div className="vl-pudo-dashboard">
        <PageHeader eyebrow="Parcel operations" title="Identify incoming parcels" description="Match a confirmed shipment or parcel reference to the booking for this origin PUDO before beginning physical intake." />
        {error && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Unable to identify parcel" description={error} /></div>}
        {notice && <p className="vl-pudo-footnote" role="status">{notice}</p>}
        {activeLocations.length === 0 ? (
          <SurfaceCard><FeedbackState variant="empty" title="No activated PUDO location" description="Incoming parcel identification becomes available after Admin approval and activation." action={<Link className="vl-button vl-button--primary" href="/pudo-partner">View PUDO locations</Link>} /></SurfaceCard>
        ) : (
          <SurfaceCard>
            <form className="vl-pudo-form" onSubmit={identify}>
              <label className="vl-field">
                <span className="vl-field__label">PUDO location</span>
                <select className="vl-field__input" value={locationId} onChange={event => void changeLocation(event.target.value)}>
                  {activeLocations.map(item => <option key={item.locationId} value={item.locationId}>{item.locationName || "PUDO location"}</option>)}
                </select>
              </label>
              <label className="vl-field">
                <span className="vl-field__label">Worker checking the parcel</span>
                <select className="vl-field__input" value={workerId} onChange={event => { setWorkerId(event.target.value); setPendingIdentification(null); setPhotoFilesByParcel({}); }} required disabled={!workers.length}>
                  {workers.length === 0 && <option value="">No active workers registered</option>}
                  {workers.map(worker => <option key={worker.personnelId} value={worker.personnelId}>{worker.name} — {roleLabel(worker.role)}</option>)}
                </select>
              </label>
              <label className="vl-field">
                <span className="vl-field__label">Shipment or parcel reference</span>
                <input className="vl-field__input" value={reference} onChange={event => { setReference(event.target.value); setPendingIdentification(null); setPhotoFilesByParcel({}); }} required maxLength={128} autoComplete="off" placeholder="Scan or enter the reference" />
                <small className="vl-pudo-footnote">A barcode scanner that types into the field can be used. Only confirmed, successfully paid bookings for this origin PUDO are eligible.</small>
              </label>
              {pendingIdentification && <div className="space-y-4 rounded-lg border border-slate-200 p-4">
                <div><strong>{pendingIdentification.shipmentReference}</strong><p className="text-sm text-slate-600">Photograph each parcel separately before identification is recorded.</p></div>
                {pendingIdentification.parcels.map(parcel => (
                  <label key={parcel.parcelId} className="block text-sm font-medium">
                    {parcel.parcelReference} — {parcel.description || parcel.packageType || "Parcel"}
                    <input className="mt-2 block w-full rounded-lg border p-3" type="file" accept="image/jpeg,image/png,image/webp" multiple
                      onChange={event => setPhotoFilesByParcel(current => ({ ...current, [parcel.parcelId]: Array.from(event.target.files ?? []).slice(0, 8) }))} />
                    <span className="mt-1 block text-xs text-slate-500">Required: 1–8 JPG, PNG or WebP photographs, maximum 5MB each.</span>
                  </label>
                ))}
              </div>}
              <div className="vl-pudo-form-actions">
                <Button type="submit" loading={busy} disabled={!canIdentify || !reference.trim() || Boolean(pendingIdentification && pendingIdentification.parcels.some(parcel => !(photoFilesByParcel[parcel.parcelId]?.length)))} leadingIcon={<Search size={16} />}>{pendingIdentification ? "Upload photos and record identification" : "Find shipment"}</Button>
              </div>
            </form>
          </SurfaceCard>
        )}
        {activeLocations.length > 0 && workers.length === 0 && <SurfaceCard><FeedbackState variant="empty" title="No active workers at this location" description="Register and activate a worker profile before recording who checked an incoming parcel." action={<Link className="vl-button vl-button--secondary" href="/pudo-partner/personnel">Manage personnel</Link>} /></SurfaceCard>}
        {identification && (
          <>
            <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">IDENTIFICATION RESULT</span><h2>{identification.shipmentReference}</h2></div><StatusBadge label={identification.status} tone="success" /></div>
            <SurfaceCard>
              <div className="vl-pudo-metrics">
                <div className="vl-pudo-metric"><span className="vl-pudo-metric__label">Service</span><strong>{roleLabel(identification.serviceType ?? "unknown")}</strong></div>
                <div className="vl-pudo-metric"><span className="vl-pudo-metric__label">Parcels matched</span><strong>{identification.parcels.length}</strong></div>
                <div className="vl-pudo-metric"><span className="vl-pudo-metric__label">Checked by</span><strong>{identification.identifiedByWorker.name}</strong></div>
              </div>
              <div className="vl-pudo-location-list">
                {identification.parcels.map(parcel => (
                  <article className="vl-pudo-location-row" key={parcel.parcelId}>
                    <span className="vl-pudo-location-icon"><PackageSearch size={19} /></span>
                    <div className="vl-pudo-location-copy"><strong>{parcel.parcelReference}</strong><small>{parcel.packageType} · {parcel.description}</small><small>Quantity {parcel.quantity}{parcel.declaredWeight ? ` · Declared weight ${parcel.declaredWeight} ${parcel.weightUnit ?? ""}` : ""}</small></div>
                  </article>
                ))}
              </div>
              <p className="vl-pudo-footnote">Identification is a reference-matching event only. It does not confirm parcel condition, measured weight, intake completion or physical custody.</p>
            </SurfaceCard>
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
