"use client";

import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, ChevronLeft, ChevronRight, ClipboardList, History, LayoutDashboard, RefreshCw, Truck } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";

type Location = { locationId: string; locationName: string };
type ActivityRow = {
  eventId: string; shipmentReference: string; parcelReference: string | null;
  locationId: string; locationName: string; eventType: string; handoverType: string | null;
  occurredAt: string | null; summary: string; workerName: string | null; receiverName: string | null;
  providerName: string | null; providerRepresentativeName: string | null;
  fromCustody: string | null; toCustody: string | null; inspectionResult: string | null;
};

const navigation: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Parcel timeline", href: "/pudo-partner/parcel-operations", section: "OPERATIONS", icon: ClipboardList },
  { label: "Parcel movements", href: "/pudo-partner/parcel-movements", section: "OPERATIONS", icon: Truck },
  { label: "Activity history", href: "/pudo-partner/activity-history", section: "OPERATIONS", icon: History },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

const readable = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());
const formatDate = (value: string | null) => value ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "Time unavailable";

export default function PudoPartnerActivityHistoryPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [locationId, setLocationId] = useState("all");
  const [eventType, setEventType] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;
  const [error, setError] = useState("");

  const load = useCallback(async (currentUser: User, selectedLocation: string, selectedType: string, term: string, quiet = false) => {
    if (!quiet) setLoading(true);
    setRefreshing(true);
    setError("");
    try {
      const token = await currentUser.getIdToken();
      const params = new URLSearchParams();
      if (selectedLocation !== "all") params.set("locationId", selectedLocation);
      if (selectedType !== "all") params.set("eventType", selectedType);
      if (term.trim()) params.set("search", term.trim());
      const response = await fetch(`/api/pudo-partner/activity-history?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Unable to load activity history.");
      setLocations(Array.isArray(data.locations) ? data.locations : []);
      setActivities(Array.isArray(data.activities) ? data.activities : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load activity history.");
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => onAuthStateChanged(auth, current => {
    setUser(current);
    if (!current) router.replace("/pudo-partner/sign-in");
  }), [router]);

  useEffect(() => { setCurrentPage(1); }, [locationId, eventType, search]);

  useEffect(() => {
    if (!user) return;
    const timer = window.setTimeout(() => void load(user, locationId, eventType, search), 250);
    return () => window.clearTimeout(timer);
  }, [search, user, locationId, eventType, load]);

  const totalPages = Math.max(1, Math.ceil(activities.length / pageSize));
  const pageActivities = activities.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="PUDO PARTNER WORKSPACE" navigation={navigation}>
      <PageHeader eyebrow="PUDO OPERATIONS" title="Activity history" description="A chronological, read-only record of parcel identification, intake, inspections and physical handovers recorded at your PUDO locations." />
      <SurfaceCard>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm font-medium">PUDO location
            <select className="min-w-56 rounded-lg border border-slate-300 bg-white px-3 py-2" value={locationId} onChange={event => setLocationId(event.target.value)}>
              <option value="all">All partner locations</option>
              {locations.map(location => <option key={location.locationId} value={location.locationId}>{location.locationName}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Activity type
            <select className="min-w-56 rounded-lg border border-slate-300 bg-white px-3 py-2" value={eventType} onChange={event => setEventType(event.target.value)}>
              <option value="all">All activities</option>
              {[...new Set(activities.map(item => item.eventType))].sort().map(type => <option key={type} value={type}>{readable(type)}</option>)}
            </select>
          </label>
          <label className="grid min-w-56 flex-1 gap-1 text-sm font-medium">Search shipment, parcel, worker or provider
            <input className="rounded-lg border border-slate-300 bg-white px-3 py-2" value={search} onChange={event => setSearch(event.target.value)} placeholder="Enter a reference or name" />
          </label>
          <Button variant="secondary" size="md" className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap px-4" leadingIcon={<RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />} onClick={() => user && void load(user, locationId, eventType, search, true)} disabled={loading || refreshing}>Refresh</Button>
        </div>
      </SurfaceCard>
      {error && <FeedbackState variant="error" title="Activity history unavailable" description={error} />}
      {loading ? <FeedbackState variant="loading" title="Loading activity history" description="Retrieving parcel events from your authorised PUDO locations." /> :
        activities.length === 0 ? <FeedbackState variant="empty" title="No parcel activity found" description="Activities recorded at your PUDO locations will appear here. Incoming identification is shown separately from physical receipt and custody." /> :
        <div className="grid gap-3">
          {pageActivities.map(item => (
            <SurfaceCard key={item.eventId}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{item.locationName} · {readable(item.eventType)}</p>
                  <h2 className="mt-1 text-base font-semibold text-slate-900">{item.shipmentReference}{item.parcelReference ? ` · ${item.parcelReference}` : ""}</h2>
                  <p className="mt-2 text-sm text-slate-700">{item.summary}</p>
                </div>
                <time className="whitespace-nowrap text-sm text-slate-500">{formatDate(item.occurredAt)}</time>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">
                {item.workerName && <span>Recorded by: {item.workerName}</span>}
                {item.receiverName && <span>Received by: {item.receiverName}</span>}
                {item.providerName && <span>Provider: {item.providerName}</span>}
                {item.providerRepresentativeName && <span>Representative: {item.providerRepresentativeName}</span>}
                {item.fromCustody && item.toCustody && <span>Custody: {readable(item.fromCustody)} → {readable(item.toCustody)}</span>}
                {item.inspectionResult && <span>Inspection: {readable(item.inspectionResult)}</span>}
              </div>
            </SurfaceCard>
          ))}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-slate-500">Showing <span className="font-semibold text-slate-800">{(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, activities.length)}</span> of <span className="font-semibold text-slate-800">{activities.length}</span> activities</p>
            <div className="flex items-center justify-between gap-2 sm:justify-end">
              <Button variant="outline" size="sm" className="inline-flex items-center gap-2" leadingIcon={<ChevronLeft size={15} />} disabled={currentPage === 1} onClick={() => setCurrentPage(page => Math.max(1, page - 1))}>Previous</Button>
              <span className="min-w-20 text-center text-sm font-medium text-slate-700">Page {currentPage} of {totalPages}</span>
              <Button variant="outline" size="sm" className="inline-flex items-center gap-2" trailingIcon={<ChevronRight size={15} />} disabled={currentPage >= totalPages} onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}>Next</Button>
            </div>
          </div>
        </div>}
    </WorkspaceShell>
  );
}
