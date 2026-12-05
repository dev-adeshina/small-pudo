"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, LayoutDashboard, ClipboardList, Truck, Search, PackageSearch, History } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";

type Location = { locationId: string; locationName: string; lifecycle?: string; operationalStatus?: string };
type Worker = { personnelId: string; name: string; role: string; status: "active" | "inactive" };
type Parcel = { parcelId: string; parcelReference: string; packageType: string; description: string; declaredWeight?: number | null; dimensions?: unknown };
type Lookup = { shipmentId: string; shipmentReference: string; endpoint: "origin" | "destination"; prepaymentInspectionOnly?: boolean; parcels: Parcel[] };
type PendingIdentification = { shipmentId: string; shipmentReference: string; parcels: Parcel[]; idempotencyKey: string };
type Identification = { shipmentId: string; shipmentReference: string; status: string; parcels: Array<{ parcelId: string; parcelReference: string; packageType: string; description: string; quantity: number; declaredWeight: number | null; weightUnit: string | null }>; identifiedByWorker: { workerId: string; name: string; role: string }; custodyAccepted: false };
type Event = { eventId: string; eventType: string; handoverType?: string; inspectionPhase?: string; occurredAt: string; performedByWorkerName?: string; performedByWorkerRole?: string; measurements?: Record<string, unknown>; condition?: string; packagingCondition?: string; inspectionResult?: string; intakeOutcome?: string; reason?: string; photoEvidenceIds?: string[]; assignment?: { driverName?: string; assignedWorkerId?: string; assignedWorkerName?: string }; receivedByWorkerId?: string; receiverAcknowledged?: boolean };
type ActivityType = "worker_assigned" | "inspection_recorded" | "intake_accepted" | "intake_refused" | "intake_held" | "intake_resolution_recorded" | "driver_assigned" | "custody_transferred_to_driver" | "destination_received";

const nav: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Parcel timeline", href: "/pudo-partner/parcel-operations", section: "STATION", icon: ClipboardList },
  { label: "Parcel movements", href: "/pudo-partner/parcel-movements", section: "STATION", icon: Truck },
  { label: "Activity history", href: "/pudo-partner/activity-history", section: "STATION", icon: History },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

const physicalActivities = new Set<ActivityType>(["inspection_recorded", "intake_accepted", "intake_refused", "intake_held", "custody_transferred_to_driver", "destination_received"]);
const labels: Record<ActivityType, string> = {
  worker_assigned: "Worker assigned to parcel",
  inspection_recorded: "Physical inspection",
  intake_accepted: "Intake accepted",
  intake_refused: "Intake refused",
  intake_held: "Intake held",
  intake_resolution_recorded: "Resolve intake decision",
  driver_assigned: "Driver assigned",
  custody_transferred_to_driver: "Physical handover to driver",
  destination_received: "Received at destination PUDO",
};
const roleLabel = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());

export default function ParcelOperationsPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState("");
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [workerId, setWorkerId] = useState("");
  const [driverWorkerId, setDriverWorkerId] = useState("");
  const [reference, setReference] = useState("");
  const [identifyReference, setIdentifyReference] = useState("");
  const [pendingIdentification, setPendingIdentification] = useState<PendingIdentification | null>(null);
  const [identification, setIdentification] = useState<Identification | null>(null);
  const [identificationPhotos, setIdentificationPhotos] = useState<Record<string, File[]>>({});
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [parcelId, setParcelId] = useState("");
  const [activityType, setActivityType] = useState<ActivityType>("inspection_recorded");
  const [activityIdempotencyKey, setActivityIdempotencyKey] = useState("");
  const [timeline, setTimeline] = useState<Event[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [weight, setWeight] = useState("");
  const [weightUnit, setWeightUnit] = useState("kg");
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [dimensionUnit, setDimensionUnit] = useState("cm");
  const [condition, setCondition] = useState("good");
  const [packagingCondition, setPackagingCondition] = useState("intact");
  const [inspectionResult, setInspectionResult] = useState("passed");
  const [contentsMatch, setContentsMatch] = useState(true);
  const [visibleDamage, setVisibleDamage] = useState(false);
  const [discrepancy, setDiscrepancy] = useState("");
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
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
    if (!user || !id) { setWorkers([]); setWorkerId(""); return; }
    const response = await fetch(`/api/pudo-partner/personnel?locationId=${encodeURIComponent(id)}`, { headers: await headers(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load registered personnel.");
    const active = (data.personnel ?? []).filter((item: Worker) => item.status === "active") as Worker[];
    setWorkers(active);
    setWorkerId(active[0]?.personnelId ?? "");
    setDriverWorkerId(active.find(item => ["driver", "bike_rider"].includes(item.role))?.personnelId ?? "");
  }, [headers, user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/pudo-partner/applications", { headers: await headers(), cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load your PUDO locations.");
        const active = (data.applications ?? []).filter((item: Location) => item.lifecycle === "active" && item.operationalStatus === "active") as Location[];
        if (cancelled) return;
        setLocations(active);
        if (active[0]) { setLocationId(active[0].locationId); await loadWorkers(active[0].locationId); }
      } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load parcel operations."); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [headers, loadWorkers, user]);

  async function identifyIncomingParcel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!locationId || !workerId) { setError("Select an active PUDO location and registered worker."); return; }
    setBusy(true); setError(""); setNotice(""); setIdentification(null);
    try {
      if (!pendingIdentification) {
        const response = await fetch(`/api/pudo-partner/parcel-timeline?reference=${encodeURIComponent(identifyReference.trim())}&locationId=${encodeURIComponent(locationId)}`, { headers: await headers(), cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to find this parcel.");
        if (data.endpoint !== "origin") throw new Error("Incoming parcel identification must be recorded at the booked origin PUDO.");
        const parcels = (data.parcels ?? []) as Parcel[];
        if (!parcels.length) throw new Error("No parcel items were found for this shipment.");
        setPendingIdentification({ shipmentId: data.shipmentId, shipmentReference: data.shipmentReference, parcels, idempotencyKey: crypto.randomUUID() });
        setIdentificationPhotos({});
        setNotice("Shipment found. Add at least one photograph for every parcel before recording identification.");
        return;
      }
      const photoEvidenceIdsByParcel: Record<string, string[]> = {};
      for (const parcel of pendingIdentification.parcels) {
        const selectedFiles = identificationPhotos[parcel.parcelId] ?? [];
        if (selectedFiles.length < 1 || selectedFiles.length > 8) throw new Error(`Add between one and eight photographs for ${parcel.parcelReference}.`);
        const ids: string[] = [];
        for (const file of selectedFiles) {
          const form = new FormData();
          form.append("locationId", locationId); form.append("workerId", workerId);
          form.append("shipmentId", pendingIdentification.shipmentId); form.append("parcelId", parcel.parcelId); form.append("file", file);
          const upload = await fetch("/api/pudo-partner/parcel-evidence", { method: "POST", headers: await headers(), body: form });
          const uploaded = await upload.json();
          if (!upload.ok || !uploaded.evidenceId) throw new Error(uploaded.error || `Unable to upload a photograph for ${parcel.parcelReference}.`);
          ids.push(uploaded.evidenceId);
        }
        photoEvidenceIdsByParcel[parcel.parcelId] = ids;
      }
      const response = await fetch("/api/pudo-partner/incoming-parcels", {
        method: "POST",
        headers: { ...(await headers()), "Content-Type": "application/json", "Idempotency-Key": pendingIdentification.idempotencyKey },
        body: JSON.stringify({ locationId, workerId, reference: identifyReference.trim(), photoEvidenceIdsByParcel }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to identify this parcel.");
      setIdentification(data.identification as Identification);
      setPendingIdentification(null); setIdentificationPhotos({});
      setNotice(data.alreadyRecorded ? "This identification was already recorded." : "Parcel identification recorded. Physical intake and custody remain separate steps.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to identify this parcel."); }
    finally { setBusy(false); }
  }

  async function lookupParcel() {
    setBusy(true); setError(""); setNotice(""); setLookup(null); setTimeline([]); setActivityIdempotencyKey("");
    try {
      const response = await fetch(`/api/pudo-partner/parcel-timeline?reference=${encodeURIComponent(reference.trim())}&locationId=${encodeURIComponent(locationId)}`, { headers: await headers(), cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to find the shipment or parcel.");
      setLookup(data);
      setParcelId(data.parcels?.[0]?.parcelId ?? "");
      setActivityType("worker_assigned");
      if (data.parcels?.[0]) await loadTimeline(data.shipmentId, data.parcels[0].parcelId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to find parcel."); }
    finally { setBusy(false); }
  }

  async function loadTimeline(shipmentId: string, selectedParcelId: string) {
    const response = await fetch(`/api/pudo-partner/parcel-timeline?shipmentId=${encodeURIComponent(shipmentId)}&parcelId=${encodeURIComponent(selectedParcelId)}`, { headers: await headers(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load parcel history.");
    const events = (data.timeline ?? []) as Event[];
    setTimeline(events);
    const assignedEvent = [...events].reverse().find(event =>
      event.eventType === "worker_assigned" ||
      (event.eventType === "movement_worker_assigned" && event.handoverType === "origin_collection")
    );
    const assignedWorkerId = assignedEvent?.assignment?.assignedWorkerId ??
      (assignedEvent as Event & { assignedWorkerId?: string } | undefined)?.assignedWorkerId;
    if (assignedWorkerId && workers.some(worker => worker.personnelId === assignedWorkerId)) {
      setWorkerId(assignedWorkerId);
    }
  }

  async function viewEvidence(evidenceId: string) {
    try {
      const response = await fetch(`/api/pudo-partner/parcel-evidence?evidenceId=${encodeURIComponent(evidenceId)}`, { headers: await headers(), cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.url) throw new Error(data.error || "Unable to open this parcel photograph.");
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to open parcel photograph.");
    }
  }

  async function submitActivity() {
    if (!lookup || !parcelId || !workerId) { setError("Select the parcel and registered person responsible for this activity."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const evidenceIds: string[] = [];
      if (physicalActivities.has(activityType)) {
        if (!files.length) throw new Error("Upload at least one photograph of this parcel for the physical-handling step.");
        for (const file of files) {
          const form = new FormData();
          form.append("locationId", locationId); form.append("workerId", workerId); form.append("activityType", activityType);
          form.append("shipmentId", lookup.shipmentId); form.append("parcelId", parcelId); form.append("file", file);
          const upload = await fetch("/api/pudo-partner/parcel-evidence", { method: "POST", headers: await headers(), body: form });
          const uploaded = await upload.json();
          if (!upload.ok || !uploaded.evidenceId) throw new Error(uploaded.error || "A parcel photograph could not be uploaded.");
          evidenceIds.push(uploaded.evidenceId);
        }
      }
      const payload: Record<string, unknown> = {
        activityType, shipmentId: lookup.shipmentId, parcelId, locationId, workerId,
        photoEvidenceIds: evidenceIds,
      };
      if (activityType === "inspection_recorded") {
        payload.measurements = { weight: Number(weight), weightUnit, length: Number(length), width: Number(width), height: Number(height), dimensionUnit };
        payload.condition = condition; payload.packagingCondition = packagingCondition;
        payload.inspectionResult = inspectionResult; payload.contentsMatch = contentsMatch;
        payload.visibleDamage = visibleDamage; payload.discrepancy = discrepancy;
      }
      if (activityType === "intake_refused" || activityType === "intake_held" || activityType === "intake_resolution_recorded") payload.reason = reason;
      if (activityType === "driver_assigned" || activityType === "custody_transferred_to_driver") {
        if (!driverWorkerId) throw new Error("Select a registered driver.");
        payload.driverWorkerId = driverWorkerId;
      }
      if (activityType === "custody_transferred_to_driver" || activityType === "destination_received") {
        if (!acknowledged) throw new Error("Confirm that the receiving person acknowledged the physical handover.");
        payload.receiverAcknowledged = true;
      }
      const idempotencyKey = activityIdempotencyKey || crypto.randomUUID();
      if (!activityIdempotencyKey) setActivityIdempotencyKey(idempotencyKey);
      const response = await fetch("/api/pudo-partner/parcel-timeline", {
        method: "POST", headers: { ...(await headers()), "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to record parcel activity.");
      setNotice(data.alreadyRecorded ? "This activity was already recorded." : "Parcel activity recorded successfully.");
      setFiles([]); setReason(""); setAcknowledged(false); setActivityIdempotencyKey("");
      if (activityType === "worker_assigned") {
        setActivityType(lookup.endpoint === "destination" ? "destination_received" : "inspection_recorded");
      } else if (activityType === "intake_held") {
        setActivityType("intake_resolution_recorded");
      } else if (activityType === "intake_resolution_recorded") {
        setActivityType("intake_accepted");
      } else if (activityType === "intake_accepted") {
        setActivityType("driver_assigned");
      } else if (activityType === "intake_refused") {
        setActivityType("worker_assigned");
      }
      await loadTimeline(lookup.shipmentId, parcelId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to record parcel activity."); }
    finally { setBusy(false); }
  }

  const selectedParcel = lookup?.parcels.find(item => item.parcelId === parcelId);
  const latest = (type: string) => [...timeline].reverse().find(item => item.eventType === type);
  const assignmentEvent = latest("worker_assigned") ?? [...timeline].reverse().find(item => item.eventType === "movement_worker_assigned" && item.handoverType === "origin_collection");
  const physicalInspectionEvent = [...timeline].reverse().find(item => item.eventType === "inspection_recorded" && item.inspectionPhase === "physical_intake");
  const lastIntakeDecision = [...timeline].reverse().find(item => ["intake_accepted", "intake_refused", "intake_held", "intake_resolution_recorded"].includes(item.eventType));
  const intakeNeedsResolution = ["intake_held", "intake_refused"].includes(String(lastIntakeDecision?.eventType));
  const intakeAccepted = lastIntakeDecision?.eventType === "intake_accepted";
  const canChooseIntakeOutcome = !lastIntakeDecision || lastIntakeDecision.eventType === "intake_resolution_recorded";
  const showActionForm = activityType === "worker_assigned" ? !assignmentEvent
    : activityType === "inspection_recorded" ? Boolean(assignmentEvent) && !physicalInspectionEvent && !intakeAccepted
    : ["intake_accepted", "intake_refused", "intake_held"].includes(activityType) ? Boolean(physicalInspectionEvent) && canChooseIntakeOutcome
    : activityType === "intake_resolution_recorded" ? intakeNeedsResolution
    : ["driver_assigned", "custody_transferred_to_driver"].includes(activityType) ? false
    : activityType === "destination_received" ? false
    : false;
  const options: ActivityType[] = lookup?.prepaymentInspectionOnly
    ? ["worker_assigned", "inspection_recorded"]
    : lookup?.endpoint === "destination"
      ? []
      : intakeNeedsResolution
        ? ["intake_resolution_recorded"]
        : intakeAccepted
          ? []
          : ["worker_assigned", "inspection_recorded", "intake_accepted", "intake_refused", "intake_held"];

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="PUDO PARTNER" navigation={nav} breadcrumbs={[{ label: "PUDO workspace", href: "/pudo-partner" }, { label: "Parcel timeline" }]}>
      <div className="space-y-6">
        <PageHeader title="Parcel activity timeline" description="Record every parcel-handling step, the registered person responsible, measurements and private photographic evidence." />
        <SurfaceCard>
          <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto]">
            <label className="text-sm font-medium">PUDO location
              <select className="mt-1 w-full rounded-lg border p-3" value={locationId} onChange={async event => { const id = event.target.value; setLocationId(id); setLookup(null); setTimeline([]); try { await loadWorkers(id); } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load personnel."); } }}>
                {locations.map(item => <option key={item.locationId} value={item.locationId}>{item.locationName}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium">Shipment / parcel reference
              <input className="mt-1 w-full rounded-lg border p-3" value={reference} onChange={event => setReference(event.target.value)} placeholder="Scan or enter reference" />
            </label>
            <div className="flex items-end"><Button onClick={lookupParcel} disabled={busy || !locationId || !reference.trim()}>Find parcel</Button></div>
          </div>
          {lookup && <div className="mt-4 rounded-lg bg-slate-50 p-4 text-sm"><p><strong>{lookup.shipmentReference}</strong> · {lookup.endpoint === "origin" ? "Origin PUDO" : "Destination PUDO"}</p>{lookup.prepaymentInspectionOnly && <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">Pre-payment inspection only: assign the registered origin worker and record actual parcel measurements with photographs. Intake acceptance, custody, driver assignment and dispatch remain locked until payment is confirmed.</p>}<label className="mt-3 block font-medium">Parcel / item<select className="mt-1 w-full rounded-lg border p-3" value={parcelId} onChange={async event => { setParcelId(event.target.value); setActivityType("worker_assigned"); setFiles([]); setAcknowledged(false); setActivityIdempotencyKey(""); await loadTimeline(lookup.shipmentId, event.target.value); }} >{lookup.parcels.map(item => <option key={item.parcelId} value={item.parcelId}>{item.parcelReference} — {item.description || item.packageType}</option>)}</select></label>{selectedParcel && <p className="mt-2 text-slate-600">Declared weight: {selectedParcel.declaredWeight ?? "Not supplied"} · Actual measurements are recorded during inspection.</p>}</div>}
        </SurfaceCard>

        {lookup && selectedParcel && <SurfaceCard>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Parcel progress</p><h2 className="mt-1 text-lg font-semibold">{selectedParcel.parcelReference}</h2><p className="mt-1 text-sm text-slate-600">Complete each step below. Your parcel history is recorded automatically.</p></div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">{lookup.endpoint === "origin" ? "Origin PUDO" : "Destination PUDO"}</span>
          </div>
          <div className="mt-5 space-y-3">
            {lookup.endpoint === "origin" && <div className="rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">1. Worker assignment</p><p className="mt-1 text-sm text-slate-600">{assignmentEvent ? `Assigned: ${assignmentEvent.assignment?.assignedWorkerName ?? "Registered worker"}` : "No worker has been assigned to this parcel yet."}</p></div><span className={`rounded-full px-3 py-1 text-xs font-medium ${assignmentEvent ? "bg-green-50 text-green-700" : "bg-amber-50 text-amber-800"}`}>{assignmentEvent ? "Completed" : "Outstanding"}</span></div>
              {!assignmentEvent && <Button className="mt-3" onClick={() => { setActivityType("worker_assigned"); setFiles([]); setReason(""); }}>Assign worker</Button>}
            </div>}
            {lookup.endpoint === "origin" && <div className="rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">2. Physical inspection</p><p className="mt-1 text-sm text-slate-600">{physicalInspectionEvent ? "Physical intake inspection has been recorded." : "Record actual measurements, parcel condition and photographs."}</p></div><span className={`rounded-full px-3 py-1 text-xs font-medium ${physicalInspectionEvent ? "bg-green-50 text-green-700" : "bg-amber-50 text-amber-800"}`}>{physicalInspectionEvent ? "Completed" : "Outstanding"}</span></div>
              {assignmentEvent && !physicalInspectionEvent && !intakeAccepted && <Button className="mt-3" onClick={() => { setActivityType("inspection_recorded"); setFiles([]); }}>Record physical inspection</Button>}
            </div>}
            <div className="rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">{lookup.endpoint === "destination" ? "3. Destination receipt" : "3. Intake decision"}</p><p className="mt-1 text-sm text-slate-600">{lookup.endpoint === "destination" ? "Confirm the parcel has physically arrived and the receiving worker has acknowledged it." : intakeAccepted ? "Parcel accepted into origin PUDO custody." : intakeNeedsResolution ? "This parcel is held/refused. Record an explicit resolution before continuing." : physicalInspectionEvent ? "Choose one outcome after inspection." : "Complete physical inspection before making an intake decision."}</p></div><span className={`rounded-full px-3 py-1 text-xs font-medium ${intakeAccepted ? "bg-green-50 text-green-700" : intakeNeedsResolution ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700"}`}>{intakeAccepted ? "Accepted" : intakeNeedsResolution ? "Resolution required" : lastIntakeDecision ? labels[lastIntakeDecision.eventType as ActivityType] : "Not completed"}</span></div>
              {lookup.endpoint === "destination" && <p className="mt-3 text-sm text-slate-600">Provider handover, destination collection and destination inspection are handled in <Link className="underline" href="/pudo-partner/parcel-movements">Parcel movements</Link>.</p>}
              {intakeNeedsResolution && <Button className="mt-3" onClick={() => { setActivityType("intake_resolution_recorded"); setFiles([]); }}>Record resolution</Button>}
              {lookup.endpoint === "origin" && physicalInspectionEvent && canChooseIntakeOutcome && <div className="mt-3 flex flex-wrap gap-2"><Button onClick={() => { setActivityType("intake_accepted"); setFiles([]); }}>Accept parcel</Button><Button variant="secondary" onClick={() => { setActivityType("intake_held"); setFiles([]); }}>Place on hold</Button><Button variant="secondary" onClick={() => { setActivityType("intake_refused"); setFiles([]); }}>Refuse parcel</Button></div>}
              {intakeAccepted && <><p className="mt-2 text-sm text-green-700">Origin PUDO custody is established. The next step is provider pickup or dispatch through the PUDO&apos;s local transport.</p><Link className="mt-3 inline-block text-sm font-medium underline" href="/pudo-partner/parcel-movements">Continue to parcel movements</Link></>}
            </div>
          </div>
          {showActionForm && <>
          {(!assignmentEvent || activityType !== "worker_assigned") && <div className="mt-5 border-t pt-4">
            <h3 className="font-semibold">{labels[activityType]}</h3>
            <p className="mt-1 text-sm text-slate-600">The authenticated partner records the activity. Select the registered person who physically performed it.</p>
          </div>}
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-medium">Person responsible
              <select className="mt-1 w-full rounded-lg border p-3" value={workerId} onChange={event => { setWorkerId(event.target.value); setFiles([]); setActivityIdempotencyKey(""); }}>
                {workers.map(item => <option key={item.personnelId} value={item.personnelId}>{item.name} — {roleLabel(item.role)}</option>)}
              </select>
            </label>
          </div>

          {activityType === "inspection_recorded" && <div className="mt-4 space-y-4">
            <h3 className="font-semibold">Actual parcel measurements</h3>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <label className="text-sm">Weight<input type="number" min="0.01" step="0.01" className="mt-1 w-full rounded-lg border p-3" value={weight} onChange={e => setWeight(e.target.value)} /></label>
              <label className="text-sm">Weight unit<select className="mt-1 w-full rounded-lg border p-3" value={weightUnit} onChange={e => setWeightUnit(e.target.value)}><option value="kg">kg</option><option value="g">g</option></select></label>
              <label className="text-sm">Length<input type="number" min="0.01" step="0.01" className="mt-1 w-full rounded-lg border p-3" value={length} onChange={e => setLength(e.target.value)} /></label>
              <label className="text-sm">Width<input type="number" min="0.01" step="0.01" className="mt-1 w-full rounded-lg border p-3" value={width} onChange={e => setWidth(e.target.value)} /></label>
              <label className="text-sm">Height<input type="number" min="0.01" step="0.01" className="mt-1 w-full rounded-lg border p-3" value={height} onChange={e => setHeight(e.target.value)} /></label>
              <label className="text-sm">Dimension unit<select className="mt-1 w-full rounded-lg border p-3" value={dimensionUnit} onChange={e => setDimensionUnit(e.target.value)}><option value="cm">cm</option><option value="m">m</option></select></label>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-sm">Physical condition<select className="mt-1 w-full rounded-lg border p-3" value={condition} onChange={e => setCondition(e.target.value)}><option value="good">Good</option><option value="damaged">Damaged</option><option value="opened">Opened</option><option value="tampered">Tampered</option></select></label>
              <label className="text-sm">Packaging condition<select className="mt-1 w-full rounded-lg border p-3" value={packagingCondition} onChange={e => setPackagingCondition(e.target.value)}><option value="intact">Intact</option><option value="damaged">Damaged</option><option value="repacked">Repacked</option></select></label>
              <label className="text-sm">Inspection result<select className="mt-1 w-full rounded-lg border p-3" value={inspectionResult} onChange={e => setInspectionResult(e.target.value)}><option value="passed">Passed</option><option value="failed">Failed</option><option value="held">Held</option></select></label>
            </div>
            <div className="flex flex-wrap gap-5 text-sm"><label><input type="checkbox" checked={contentsMatch} onChange={e => setContentsMatch(e.target.checked)} /> Contents match description</label><label><input type="checkbox" checked={visibleDamage} onChange={e => setVisibleDamage(e.target.checked)} /> Visible damage observed</label></div>
            <label className="block text-sm">Discrepancy / inspection notes<textarea className="mt-1 w-full rounded-lg border p-3" value={discrepancy} onChange={e => setDiscrepancy(e.target.value)} rows={2} /></label>
          </div>}

          {(activityType === "intake_refused" || activityType === "intake_held" || activityType === "intake_resolution_recorded") && <label className="mt-4 block text-sm font-medium">Reason<textarea className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={e => setReason(e.target.value)} rows={3} /></label>}

          {(activityType === "driver_assigned" || activityType === "custody_transferred_to_driver") && <label className="mt-4 block text-sm font-medium">Registered driver / bike rider
            <select className="mt-1 w-full rounded-lg border p-3" value={driverWorkerId} onChange={e => setDriverWorkerId(e.target.value)}>{workers.filter(item => ["driver", "bike_rider"].includes(item.role)).map(item => <option key={item.personnelId} value={item.personnelId}>{item.name} — {roleLabel(item.role)}</option>)}</select>
          </label>}

          {(activityType === "custody_transferred_to_driver" || activityType === "destination_received") && <label className="mt-4 block text-sm"><input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} /> Receiving person has acknowledged the physical handover / receipt.</label>}

          {physicalActivities.has(activityType) && <label className="mt-4 block text-sm font-medium">Parcel photographs (required for this physical step)
            <input className="mt-2 block w-full rounded-lg border p-3" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e => setFiles(Array.from(e.target.files ?? []))} />
            <span className="mt-1 block text-xs text-slate-500">JPG, PNG or WebP; maximum 5MB per photograph. Add up to 8 views of this parcel for this activity.</span>
          </label>}
          <div className="mt-5"><Button onClick={submitActivity} disabled={busy || !workerId || !options.includes(activityType)}>{busy ? "Saving…" : activityType === "worker_assigned" ? "Save worker assignment" : activityType === "inspection_recorded" ? "Save physical inspection" : activityType === "intake_accepted" ? "Confirm intake acceptance" : activityType === "intake_held" ? "Confirm hold" : activityType === "intake_refused" ? "Confirm refusal" : activityType === "intake_resolution_recorded" ? "Save resolution" : "Save parcel activity"}</Button><Button variant="secondary" className="ml-2" onClick={() => { setActivityType("worker_assigned"); setFiles([]); setReason(""); setAcknowledged(false); setActivityIdempotencyKey(""); }} disabled={busy}>Cancel</Button></div>
          </>}
        </SurfaceCard>}

        {lookup && <SurfaceCard>
          <h2 className="text-lg font-semibold">Parcel timeline</h2>
          {timeline.length === 0 ? <p className="mt-3 text-sm text-slate-500">No parcel activities have been recorded yet.</p> : <ol className="mt-4 space-y-4">{timeline.map(item => <li key={item.eventId} className="border-l-2 border-slate-200 pl-4">
            <p className="font-semibold">{labels[item.eventType as ActivityType] ?? item.eventType.replaceAll("_", " ")}</p>
            <p className="text-sm text-slate-600">{item.performedByWorkerName ?? "Registered personnel"} · {item.performedByWorkerRole ? roleLabel(item.performedByWorkerRole) : "Personnel"} · {new Date(item.occurredAt).toLocaleString()}</p>
            {item.measurements && <p className="mt-1 text-sm">Weight {String(item.measurements.weight)} {String(item.measurements.weightUnit)} · {String(item.measurements.length)} × {String(item.measurements.width)} × {String(item.measurements.height)} {String(item.measurements.dimensionUnit)} · {item.condition} · {item.packagingCondition}</p>}
            {item.inspectionResult && <p className="text-sm">Inspection: {item.inspectionResult}</p>}
            {item.intakeOutcome && <p className="text-sm">Outcome: {item.intakeOutcome} — {item.reason}</p>}
            {item.assignment?.assignedWorkerName && <p className="text-sm">Assigned worker: {item.assignment.assignedWorkerName}</p>}
            {item.assignment?.driverName && <p className="text-sm">Assigned driver: {item.assignment.driverName}</p>}
            {item.photoEvidenceIds?.length ? <div className="mt-1 flex flex-wrap gap-2 text-xs">{item.photoEvidenceIds.map((id, index) => <button key={id} type="button" className="underline" onClick={() => void viewEvidence(id)}>View parcel photo {index + 1}</button>)}</div> : null}
            {item.receiverAcknowledged && <p className="text-xs text-slate-500">Receiving person acknowledged the transfer.</p>}
          </li>)}</ol>}
        </SurfaceCard>}

        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-700">{notice}</p>}
        {loading && <p className="text-sm text-slate-500">Loading PUDO locations…</p>}
        {!loading && locations.length === 0 && <SurfaceCard><p className="text-sm">No active PUDO locations are available to this partner account.</p><Link className="mt-2 inline-block text-sm underline" href="/pudo-partner">Return to partner overview</Link></SurfaceCard>}
      </div>
    </WorkspaceShell>
  );
}
