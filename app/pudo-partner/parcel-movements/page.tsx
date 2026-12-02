"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, ClipboardList, LayoutDashboard, PackageSearch, Truck } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";

type Location = { locationId: string; locationName: string; lifecycle?: string; operationalStatus?: string };
type Worker = { personnelId: string; name: string; role: string; status: "active" | "inactive" };
type Lookup = { shipmentId: string; shipmentReference: string; endpoint: "origin" | "destination"; serviceType: string; parcels: Array<{ parcelId: string; parcelReference: string; description: string; packageType: string }> };
type ParcelState = { custodyState: string; currentCustodianType?: string | null; currentCustodianWorkerId?: string | null; currentCustodianProviderName?: string | null; movementAssignments?: Record<string, { workerId: string; workerName?: string; transportMode?: string }> };
type MovementEvent = { eventId: string; eventType: string; handoverType?: string; occurredAt: string; performedByWorkerName?: string; fromCustody?: string; toCustody?: string; providerName?: string; providerRepresentativeName?: string; transportMode?: string; summary?: string; receiverAcknowledged?: boolean };
type Action = { kind: "assign" | "handover"; stage: string; label: string; description: string; receiver: "worker" | "provider" | "pudo" | "recipient" };

const nav: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Incoming parcels", href: "/pudo-partner/incoming-parcels", section: "STATION", icon: PackageSearch },
  { label: "Parcel timeline", href: "/pudo-partner/parcel-operations", section: "STATION", icon: ClipboardList },
  { label: "Parcel movements", href: "/pudo-partner/parcel-movements", section: "STATION", icon: Truck },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

const roleLabel = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());
const localStages = new Set(["origin_collection", "origin_dispatch", "destination_collection", "destination_delivery"]);
const assignmentFor = (stage: string) => stage;

function nextActions(lookup: Lookup, parcel: ParcelState | null): Action[] {
  if (!parcel) return [];
  const state = parcel.custodyState || "none";
  const assigned = parcel.movementAssignments ?? {};
  const actions: Action[] = [];
  if (state === "none" && lookup.endpoint === "origin" && ["door_to_pudo", "door_to_door"].includes(lookup.serviceType)) {
    if (!assigned.origin_collection) actions.push({ kind: "assign", stage: "origin_collection", label: "Assign origin collection", description: "Choose the PUDO worker and transport method to collect the parcel from the sender.", receiver: "worker" });
    else actions.push({ kind: "handover", stage: "origin_collection", label: "Record collection from sender", description: "Record the physical collection from the sender by the assigned worker.", receiver: "worker" });
  }
  if (state === "origin_local_transport" && lookup.endpoint === "origin") {
    actions.push({ kind: "handover", stage: "origin_collection_arrived", label: "Record arrival at origin PUDO", description: "The collection worker has brought the parcel to the PUDO for inspection. Intake acceptance remains a separate step.", receiver: "pudo" });
  }
  if (state === "origin_pudo" && lookup.endpoint === "origin") {
    actions.push({ kind: "handover", stage: "provider_pickup", label: "Provider collects from this PUDO", description: "Record the independent transport provider's representative collecting the parcel here.", receiver: "provider" });
    if (!assigned.origin_dispatch) actions.push({ kind: "assign", stage: "origin_dispatch", label: "Assign PUDO dispatch", description: "Assign local PUDO transport to take the parcel to the provider's station.", receiver: "worker" });
    else actions.push({ kind: "handover", stage: "origin_dispatch", label: "Hand over to PUDO dispatch worker", description: "Record the parcel physically leaving PUDO custody with the assigned local worker.", receiver: "worker" });
  }
  if (state === "origin_dispatch_transport" && lookup.endpoint === "origin") {
    actions.push({ kind: "handover", stage: "provider_received_from_origin_dispatch", label: "Provider receives dispatched parcel", description: "Record the provider representative receiving the parcel at the provider's station.", receiver: "provider" });
  }
  if (state === "intercity_transport_provider" && lookup.endpoint === "destination") {
    actions.push({ kind: "handover", stage: "provider_delivery", label: "Provider delivers to destination PUDO", description: "Record the provider's representative handing the parcel directly to this PUDO.", receiver: "pudo" });
    if (!assigned.destination_collection) actions.push({ kind: "assign", stage: "destination_collection", label: "Assign collection from provider station", description: "Assign local PUDO transport to collect the parcel from the provider's station.", receiver: "worker" });
    else actions.push({ kind: "handover", stage: "destination_collection", label: "Provider hands over to collection worker", description: "Record the provider handing the parcel to the assigned destination PUDO worker.", receiver: "worker" });
  }
  if (state === "destination_collection_transport" && lookup.endpoint === "destination") {
    actions.push({ kind: "handover", stage: "destination_collection_received", label: "Record arrival at destination PUDO", description: "Record the assigned collection worker handing the parcel into destination PUDO receiving.", receiver: "pudo" });
  }
  if (state === "destination_pudo" && lookup.endpoint === "destination") {
    if (["pudo_to_door", "door_to_door"].includes(lookup.serviceType)) {
      if (!assigned.destination_delivery) actions.push({ kind: "assign", stage: "destination_delivery", label: "Assign final local delivery", description: "Assign destination PUDO transport to deliver the parcel to the recipient's address.", receiver: "worker" });
      else actions.push({ kind: "handover", stage: "destination_delivery", label: "Hand over to delivery worker", description: "Record the parcel leaving destination PUDO custody with the assigned delivery worker.", receiver: "worker" });
    } else {
      actions.push({ kind: "handover", stage: "recipient_collection", label: "Record recipient collection", description: "Record the recipient collecting the parcel from destination PUDO.", receiver: "recipient" });
    }
  }
  if (state === "destination_delivery_transport" && lookup.endpoint === "destination") {
    actions.push({ kind: "handover", stage: "recipient_delivery", label: "Record delivery to recipient", description: "Record the assigned local worker delivering the parcel to the recipient.", receiver: "recipient" });
  }
  return actions;
}

export default function ParcelMovementsPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState("");
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [reference, setReference] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [parcelId, setParcelId] = useState("");
  const [parcel, setParcel] = useState<ParcelState | null>(null);
  const [timeline, setTimeline] = useState<MovementEvent[]>([]);
  const [selected, setSelected] = useState<Action | null>(null);
  const [actorWorkerId, setActorWorkerId] = useState("");
  const [receivingWorkerId, setReceivingWorkerId] = useState("");
  const [transportMode, setTransportMode] = useState("bike");
  const [providerName, setProviderName] = useState("");
  const [providerRepresentativeName, setProviderRepresentativeName] = useState("");
  const [providerRepresentativePhone, setProviderRepresentativePhone] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => onAuthStateChanged(auth, current => {
    setUser(current);
    if (!current) { setLoading(false); router.replace("/pudo-partner/sign-in"); }
  }), [router]);

  const headers = useCallback(async () => {
    if (!user) throw new Error("Please sign in again.");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }, [user]);

  const loadWorkers = useCallback(async (id: string) => {
    if (!user || !id) return;
    const response = await fetch(`/api/pudo-partner/personnel?locationId=${encodeURIComponent(id)}`, { headers: await headers(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load PUDO personnel.");
    const active = (data.personnel ?? []).filter((item: Worker) => item.status === "active") as Worker[];
    setWorkers(active);
    setActorWorkerId(active[0]?.personnelId ?? "");
    setReceivingWorkerId(active[0]?.personnelId ?? "");
  }, [headers, user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/pudo-partner/applications", { headers: await headers(), cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load PUDO locations.");
        const active = (data.applications ?? []).filter((item: Location) => item.lifecycle === "active" && item.operationalStatus === "active") as Location[];
        if (cancelled) return;
        setLocations(active);
        if (active[0]) { setLocationId(active[0].locationId); await loadWorkers(active[0].locationId); }
      } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load parcel movements."); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [headers, loadWorkers, user]);

  async function refresh(shipmentId: string, selectedParcelId: string) {
    const response = await fetch(`/api/pudo-partner/parcel-timeline?shipmentId=${encodeURIComponent(shipmentId)}&parcelId=${encodeURIComponent(selectedParcelId)}`, { headers: await headers(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load parcel movement history.");
    setTimeline(data.timeline ?? []);
    setParcel(data.parcel ?? null);
  }

  async function findParcel() {
    setBusy(true); setError(""); setNotice(""); setLookup(null); setParcel(null); setTimeline([]); setSelected(null);
    try {
      const response = await fetch(`/api/pudo-partner/parcel-timeline?reference=${encodeURIComponent(reference.trim())}&locationId=${encodeURIComponent(locationId)}`, { headers: await headers(), cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to find the shipment or parcel.");
      setLookup(data);
      const first = data.parcels?.[0];
      if (first) { setParcelId(first.parcelId); await refresh(data.shipmentId, first.parcelId); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to find parcel."); }
    finally { setBusy(false); }
  }

  async function submit(action: Action) {
    if (!lookup || !parcelId || !actorWorkerId) { setError("Select the registered PUDO person recording this operation."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const payload: Record<string, unknown> = {
        actionType: action.kind === "assign" ? "movement_worker_assigned" : "custody_handover_recorded",
        handoverType: action.stage, shipmentId: lookup.shipmentId, parcelId, locationId, workerId: actorWorkerId,
      };
      if (action.kind === "assign") {
        if (!receivingWorkerId) throw new Error("Select the worker to assign.");
        payload.assignedWorkerId = receivingWorkerId;
        payload.transportMode = transportMode;
      } else {
        if (!acknowledged) throw new Error("Confirm that the receiving person acknowledged the physical handover.");
        payload.receiverAcknowledged = true;
        if (action.receiver === "worker" || action.receiver === "pudo") payload.receivingWorkerId = receivingWorkerId;
        if (action.receiver === "provider") {
          payload.providerName = providerName; payload.providerRepresentativeName = providerRepresentativeName;
          payload.providerRepresentativePhone = providerRepresentativePhone;
        }
        if (action.receiver === "recipient") { payload.recipientName = recipientName; payload.recipientPhone = recipientPhone; }
        if (localStages.has(action.stage)) {
          payload.transportMode = transportMode;
          if (action.stage === "origin_collection" || action.stage === "origin_dispatch" ||
              action.stage === "destination_collection" || action.stage === "destination_delivery") {
            payload.receivingWorkerId = receivingWorkerId;
          }
        }
        if (!files.length) throw new Error("Upload at least one photograph of the physical handover.");
        const evidenceIds: string[] = [];
        for (const file of files) {
          const form = new FormData();
          form.append("locationId", locationId); form.append("workerId", actorWorkerId);
          form.append("activityType", "custody_handover_recorded"); form.append("shipmentId", lookup.shipmentId);
          form.append("parcelId", parcelId); form.append("file", file);
          const upload = await fetch("/api/pudo-partner/parcel-evidence", { method: "POST", headers: await headers(), body: form });
          const uploaded = await upload.json();
          if (!upload.ok || !uploaded.evidenceId) throw new Error(uploaded.error || "A handover photograph could not be uploaded.");
          evidenceIds.push(uploaded.evidenceId);
        }
        payload.photoEvidenceIds = evidenceIds;
      }
      const key = crypto.randomUUID();
      const response = await fetch("/api/pudo-partner/parcel-movements", {
        method: "POST", headers: { ...(await headers()), "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to record parcel movement.");
      setNotice(action.kind === "assign" ? "Local transport worker assigned. Custody has not changed." : data.custodyChanged ? "Physical handover recorded and custody updated." : "PUDO arrival recorded. The collection worker remains responsible until intake acceptance.");
      setSelected(null); setFiles([]); setAcknowledged(false);
      await refresh(lookup.shipmentId, parcelId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to record parcel movement."); }
    finally { setBusy(false); }
  }

  const actions = lookup ? nextActions(lookup, parcel) : [];
  const selectedParcel = lookup?.parcels.find(item => item.parcelId === parcelId);
  const assignedWorker = selected?.stage ? parcel?.movementAssignments?.[selected.stage] : null;

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="PUDO PARTNER" navigation={nav} breadcrumbs={[{ label: "PUDO workspace", href: "/pudo-partner" }, { label: "Parcel movements" }]}>
      <div className="space-y-6">
        <PageHeader title="Parcel movements" description="Record local collection, dispatch to an independent transport provider, destination receipt and recipient fulfilment. Physical handovers, not assignments, change custody." />
        <SurfaceCard>
          <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto]">
            <label className="text-sm font-medium">PUDO location
              <select className="mt-1 w-full rounded-lg border p-3" value={locationId} onChange={async e => { const id=e.target.value; setLocationId(id); setLookup(null); setParcel(null); setTimeline([]); setSelected(null); try { await loadWorkers(id); } catch(cause) { setError(cause instanceof Error ? cause.message : "Unable to load personnel."); } }}>
                {locations.map(item => <option key={item.locationId} value={item.locationId}>{item.locationName}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium">Shipment / parcel reference
              <input className="mt-1 w-full rounded-lg border p-3" value={reference} onChange={e => setReference(e.target.value)} placeholder="Enter shipment or parcel reference" />
            </label>
            <div className="flex items-end"><Button onClick={findParcel} disabled={busy || !locationId || !reference.trim()}>Find parcel</Button></div>
          </div>
          {lookup && selectedParcel && <div className="mt-4 rounded-lg bg-slate-50 p-4 text-sm">
            <p><strong>{lookup.shipmentReference}</strong> · {lookup.serviceType?.replaceAll("_", " ").toUpperCase()}</p>
            <p className="mt-1">{selectedParcel.parcelReference} · {selectedParcel.description || selectedParcel.packageType}</p>
            <p className="mt-2">Current custodian: <strong>{parcel?.currentCustodianType ?? parcel?.custodyState ?? "Not yet in custody"}</strong>{parcel?.currentCustodianProviderName ? ` · ${parcel.currentCustodianProviderName}` : ""}</p>
            {lookup.endpoint === "origin" && parcel?.custodyState === "origin_local_transport" && <p className="mt-2 text-amber-800">The collection worker has brought the parcel to the PUDO. Complete physical inspection and intake acceptance on the <Link className="underline" href="/pudo-partner/parcel-operations">parcel timeline</Link> before dispatch.</p>}
          </div>}
        </SurfaceCard>

        {lookup && selectedParcel && <SurfaceCard>
          <h2 className="text-lg font-semibold">Next operational step</h2>
          {actions.length === 0 ? <p className="mt-3 text-sm text-slate-600">No movement action is currently available at this PUDO. Confirm that the parcel has completed its previous inspection, receipt or handover stage.</p> :
            <div className="mt-3 grid gap-3 md:grid-cols-2">{actions.map(action => <div key={action.stage} className="rounded-xl border p-4">
              <h3 className="font-semibold">{action.label}</h3><p className="mt-1 text-sm text-slate-600">{action.description}</p>
              <Button className="mt-3" variant={action.stage.includes("provider") ? "secondary" : "primary"} onClick={() => { setSelected(action); setFiles([]); setAcknowledged(false); setProviderName(""); setProviderRepresentativeName(""); setRecipientName(""); }}>
                {action.kind === "assign" ? "Assign worker" : "Record handover"}
              </Button>
            </div>)}</div>}
        </SurfaceCard>}

        {selected && <SurfaceCard>
          <h2 className="text-lg font-semibold">{selected.kind === "assign" ? "Assign local transport" : selected.label}</h2>
          <p className="mt-1 text-sm text-slate-600">{selected.description}</p>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-medium">Person recording this operation
              <select className="mt-1 w-full rounded-lg border p-3" value={actorWorkerId} onChange={e=>setActorWorkerId(e.target.value)}>{workers.map(w=><option key={w.personnelId} value={w.personnelId}>{w.name} — {roleLabel(w.role)}</option>)}</select>
            </label>
            {(selected.kind === "assign" || selected.receiver === "worker" || selected.receiver === "pudo") && <label className="text-sm font-medium">{selected.kind === "assign" ? "Worker to assign" : selected.receiver === "pudo" ? "PUDO receiving worker" : "Receiving local transport worker"}
              <select className="mt-1 w-full rounded-lg border p-3" value={receivingWorkerId} onChange={e=>setReceivingWorkerId(e.target.value)}>{workers.map(w=><option key={w.personnelId} value={w.personnelId}>{w.name} — {roleLabel(w.role)}</option>)}</select>
            </label>}
            {(selected.kind === "assign" || localStages.has(selected.stage)) && <label className="text-sm font-medium">Transport method
              <select className="mt-1 w-full rounded-lg border p-3" value={transportMode} onChange={e=>setTransportMode(e.target.value)}><option value="bike">Bike</option><option value="car">Car</option><option value="van">Van</option><option value="other">Other</option></select>
            </label>}
            {selected.receiver === "provider" && <>
              <label className="text-sm font-medium">Independent transport provider<input className="mt-1 w-full rounded-lg border p-3" value={providerName} onChange={e=>setProviderName(e.target.value)} placeholder="e.g. GIG Logistics" /></label>
              <label className="text-sm font-medium">Provider representative<input className="mt-1 w-full rounded-lg border p-3" value={providerRepresentativeName} onChange={e=>setProviderRepresentativeName(e.target.value)} /></label>
              <label className="text-sm font-medium">Representative phone (optional)<input className="mt-1 w-full rounded-lg border p-3" value={providerRepresentativePhone} onChange={e=>setProviderRepresentativePhone(e.target.value)} /></label>
            </>}
            {selected.receiver === "recipient" && <>
              <label className="text-sm font-medium">Recipient name<input className="mt-1 w-full rounded-lg border p-3" value={recipientName} onChange={e=>setRecipientName(e.target.value)} /></label>
              <label className="text-sm font-medium">Recipient phone<input className="mt-1 w-full rounded-lg border p-3" value={recipientPhone} onChange={e=>setRecipientPhone(e.target.value)} /></label>
            </>}
          </div>
          {selected.kind === "handover" && <>
            <label className="mt-4 block text-sm"><input type="checkbox" checked={acknowledged} onChange={e=>setAcknowledged(e.target.checked)} /> Receiving person has acknowledged this physical handover or receipt.</label>
            <label className="mt-4 block text-sm font-medium">Handover photographs<input className="mt-2 block w-full rounded-lg border p-3" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e=>setFiles(Array.from(e.target.files ?? []))} /><span className="mt-1 block text-xs text-slate-500">Upload 1–8 parcel photographs. JPG, PNG or WebP; maximum 5MB each.</span></label>
          </>}
          <div className="mt-5 flex gap-2"><Button onClick={()=>void submit(selected)} disabled={busy || !actorWorkerId || (selected.kind === "handover" && (!acknowledged || !files.length))}>{busy ? "Saving…" : selected.kind === "assign" ? "Save assignment" : "Confirm physical handover"}</Button><Button variant="secondary" onClick={()=>setSelected(null)} disabled={busy}>Cancel</Button></div>
        </SurfaceCard>}

        {timeline.length > 0 && <SurfaceCard><h2 className="text-lg font-semibold">Movement history</h2><ol className="mt-4 space-y-3">{timeline.filter(e=>e.handoverType || e.eventType === "movement_worker_assigned").map(e=><li key={e.eventId} className="border-l-2 border-slate-200 pl-4"><p className="font-semibold">{e.handoverType?.replaceAll("_"," ") ?? "worker assigned"}</p><p className="text-sm text-slate-600">{e.performedByWorkerName ?? "PUDO personnel"} · {new Date(e.occurredAt).toLocaleString()}</p>{e.summary && <p className="text-sm">{e.summary}</p>}{e.providerName && <p className="text-sm">Provider: {e.providerName} · {e.providerRepresentativeName}</p>}{e.transportMode && <p className="text-sm">Transport: {e.transportMode}</p>}{e.receiverAcknowledged && <p className="text-xs text-green-700">Receiving party acknowledged.</p>}</li>)}</ol></SurfaceCard>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-700">{notice}</p>}
        {loading && <p className="text-sm text-slate-500">Loading PUDO locations…</p>}
      </div>
    </WorkspaceShell>
  );
}
