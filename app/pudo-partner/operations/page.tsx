"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Activity, CalendarClock, LayoutDashboard, LogOut, PackageSearch } from "lucide-react";
import { auth } from "@/lib/firebase";
import { WorkspaceShell, type WorkspaceNavigationItem } from "@/components/design-system/WorkspaceShell";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";

type CapabilityId = "walk_in_intake" | "parcel_measurement" | "custody_acceptance" | "payment_collection" | "parcel_handover" | "parcel_release";
type Interval = { start: string; end: string };
type Availability = {
  timezone: string;
  status: "available" | "unavailable";
  statusReason: string;
  weeklySchedule: Array<{ dayOfWeek: number; intervals: Interval[] }>;
  exceptions: Array<{ date: string; status: "closed" | "hours"; intervals: Interval[] }>;
};
type Capacity = { capabilityId: CapabilityId; maximum: number; unit: string; basis: "at_a_time" | "per_hour" | "per_day" };
type ServiceFees = { collectionFeeNgn: number; receivingFeeNgn: number; originAddressCollectionFeeNgn?: number; originDispatchFeeNgn?: number; destinationProviderCollectionFeeNgn?: number; destinationAddressDeliveryFeeNgn?: number; version?: number; reason?: string };
type Application = { locationId: string; locationName: string; lifecycle?: string; operationalStatus?: string };
type History = { versionId: string; version: number; reason: string; configuredBy?: string; configuredByType?: string; configuredAt?: unknown; availability?: Availability; capacity?: Capacity[] };
type OperationsData = {
  location: { locationId: string; name: string; address: string; operationalStatus: string };
  capabilities: CapabilityId[];
  availability: Availability | null;
  capacity: Capacity[];
  serviceFees: ServiceFees | null;
  capacityConfigurationStale: boolean;
  version: number;
  reason?: string | null;
  history: History[];
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const OPTIONS: Array<{ id: CapabilityId; label: string }> = [
  { id: "walk_in_intake", label: "Walk-in parcel intake" },
  { id: "parcel_measurement", label: "Parcel measurement" },
  { id: "custody_acceptance", label: "Physical custody acceptance" },
  { id: "payment_collection", label: "Payment collection" },
  { id: "parcel_handover", label: "Parcel handover" },
  { id: "parcel_release", label: "Parcel release / collection" },
];
const EMPTY_WEEK = DAYS.map((_, dayOfWeek) => ({ dayOfWeek, intervals: [] as Interval[] }));
const navigation: WorkspaceNavigationItem[] = [
  { label: "Overview", href: "/pudo-partner", section: "WORKSPACE", icon: LayoutDashboard },
  { label: "Personnel", href: "/pudo-partner/personnel", section: "STATION", icon: Activity },
  { label: "Incoming parcels", href: "/pudo-partner/incoming-parcels", section: "OPERATIONS", icon: PackageSearch },
  { label: "Availability & capacity", href: "/pudo-partner/operations", section: "STATION", icon: CalendarClock },
];

function defaultAvailability(): Availability {
  return { timezone: "Africa/Lagos", status: "available", statusReason: "", weeklySchedule: EMPTY_WEEK, exceptions: [] };
}
function parseExceptions(value: string): Availability["exceptions"] {
  if (!value.trim()) return [];
  return value.split("\n").map(line => {
    const [date, rule] = line.split("|").map(part => part.trim());
    if (!date || !rule) throw new Error("Each exception must use YYYY-MM-DD | closed or YYYY-MM-DD | HH:mm-HH:mm.");
    if (rule.toLowerCase() === "closed") return { date, status: "closed" as const, intervals: [] };
    const intervals = rule.split(",").map(part => {
      const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(part.trim());
      if (!match) throw new Error(`Invalid replacement hours for ${date}.`);
      return { start: match[1], end: match[2] };
    });
    return { date, status: "hours" as const, intervals };
  });
}
function dateLabel(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "_seconds" in value && typeof value._seconds === "number") {
    return new Date(value._seconds * 1000).toLocaleString();
  }
  return "—";
}
function isActivated(item: Application) {
  return item.lifecycle === "active" && item.operationalStatus === "active";
}

export default function PudoPartnerOperationsPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [locations, setLocations] = useState<Application[]>([]);
  const [locationId, setLocationId] = useState("");
  const [data, setData] = useState<OperationsData | null>(null);
  const [availability, setAvailability] = useState<Availability>(defaultAvailability);
  const [capacity, setCapacity] = useState<Record<string, { maximum: string; unit: string; basis: Capacity["basis"] }>>({});
  const [exceptionsText, setExceptionsText] = useState("");
  const [reason, setReason] = useState("");
  const [serviceFees, setServiceFees] = useState({ collectionFeeNgn: "", receivingFeeNgn: "", originAddressCollectionFeeNgn: "0", originDispatchFeeNgn: "0", destinationProviderCollectionFeeNgn: "0", destinationAddressDeliveryFeeNgn: "0" });
  const [serviceFeeReason, setServiceFeeReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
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

  const load = useCallback(async (selectedId: string): Promise<OperationsData> => {
    const response = await fetch(`/api/pudo-partner/operations/${encodeURIComponent(selectedId)}`, {
      headers: await requestHeaders(), cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to load availability and capacity.");
    return result as OperationsData;
  }, [requestHeaders]);

  const applyOperationsData = useCallback((next: OperationsData) => {
    setData(next);
    setServiceFees({
      collectionFeeNgn: next.serviceFees ? String(next.serviceFees.collectionFeeNgn) : "",
      receivingFeeNgn: next.serviceFees ? String(next.serviceFees.receivingFeeNgn) : "",
      originAddressCollectionFeeNgn: String(next.serviceFees?.originAddressCollectionFeeNgn ?? 0),
      originDispatchFeeNgn: String(next.serviceFees?.originDispatchFeeNgn ?? 0),
      destinationProviderCollectionFeeNgn: String(next.serviceFees?.destinationProviderCollectionFeeNgn ?? 0),
      destinationAddressDeliveryFeeNgn: String(next.serviceFees?.destinationAddressDeliveryFeeNgn ?? 0),
    });
    const nextAvailability = next.availability ?? defaultAvailability();
    setAvailability(nextAvailability);
    setExceptionsText(nextAvailability.exceptions.map(item => item.status === "closed"
      ? `${item.date} | closed`
      : `${item.date} | ${item.intervals.map(range => `${range.start}-${range.end}`).join(", ")}`).join("\n"));
    const mapped: Record<string, { maximum: string; unit: string; basis: Capacity["basis"] }> = {};
    for (const item of next.capacity ?? []) mapped[item.capabilityId] = {
      maximum: String(item.maximum), unit: item.unit, basis: item.basis,
    };
    setCapacity(mapped);
  }, []);

  const handleLocationChange = useCallback(async (selectedId: string) => {
    setLocationId(selectedId);
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const next = await load(selectedId);
      applyOperationsData(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load operational configuration.");
    } finally {
      setLoading(false);
    }
  }, [applyOperationsData, load]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setError("");
      try {
        const response = await fetch("/api/pudo-partner/applications", {
          headers: await requestHeaders(), cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Unable to load your PUDO locations.");
        const active = (result.applications ?? []).filter(isActivated) as Application[];
        if (cancelled) return;
        setLocations(active);
        setLocationId(active[0]?.locationId ?? "");
        if (active.length > 0) {
          const operations = await load(active[0].locationId);
          if (!cancelled) applyOperationsData(operations);
        }
        if (!cancelled) setLoading(false);
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Unable to load PUDO locations.");
          setLoading(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [user, requestHeaders, load, applyOperationsData]);

  const enabledOptions = useMemo(() => OPTIONS.filter(item => data?.capabilities.includes(item.id)), [data]);

  function updateDay(dayOfWeek: number, field: "start" | "end", value: string) {
    setAvailability(current => ({
      ...current,
      weeklySchedule: current.weeklySchedule.map(day => {
        if (day.dayOfWeek !== dayOfWeek) return day;
        const interval = day.intervals[0] ?? { start: "", end: "" };
        const next = { ...interval, [field]: value };
        return { ...day, intervals: next.start || next.end ? [next] : [] };
      }),
    }));
  }

  async function save() {
    if (!user || !locationId) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const capacityPayload = enabledOptions.flatMap(item => {
        const value = capacity[item.id];
        if (!value || !value.maximum.trim()) return [];
        const maximum = Number(value.maximum);
        if (!Number.isFinite(maximum) || maximum <= 0) throw new Error(`Enter a positive capacity for ${item.label}.`);
        if (!value.unit.trim()) throw new Error(`Enter the capacity unit for ${item.label}.`);
        return [{ capabilityId: item.id, maximum, unit: value.unit, basis: value.basis }];
      });
      const response = await fetch(`/api/pudo-partner/operations/${encodeURIComponent(locationId)}`, {
        method: "PUT",
        headers: { ...(await requestHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ availability: { ...availability, exceptions: parseExceptions(exceptionsText) }, capacity: capacityPayload, reason }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to save availability and capacity.");
      const refreshed = await load(locationId);
      applyOperationsData(refreshed);
      setReason("");
      setNotice(`Availability and capacity saved as version ${result.version}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save availability and capacity.");
    } finally { setSaving(false); }
  }

  async function saveServiceFees() {
    if (!user || !locationId) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const feeFields = Object.keys(serviceFees) as Array<keyof typeof serviceFees>;
      const parsedFees = Object.fromEntries(feeFields.map(field => {
        const raw = serviceFees[field].trim();
        if ((field === "collectionFeeNgn" || field === "receivingFeeNgn") && !raw) {
          throw new Error("Enter both base PUDO service fees. Use 0 where a base service is free.");
        }
        const amount = raw ? Number(raw) : 0;
        if (!Number.isFinite(amount) || amount < 0) throw new Error("Every PUDO service fee must be a valid non-negative NGN amount.");
        return [field, amount];
      })) as Record<keyof typeof serviceFees, number>;
      if (!serviceFeeReason.trim()) throw new Error("Explain the reason for this service-fee configuration.");
      const response = await fetch(`/api/pudo-partner/operations/${encodeURIComponent(locationId)}`, {
        method: "PATCH",
        headers: { ...(await requestHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ serviceFees: parsedFees, reason: serviceFeeReason }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to save PUDO service fees.");
      const refreshed = await load(locationId);
      applyOperationsData(refreshed);
      setServiceFeeReason("");
      setNotice(`PUDO service fees saved as version ${result.serviceFees?.version ?? "new"}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save PUDO service fees.");
    } finally { setSaving(false); }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try { await signOut(auth); router.replace("/pudo-partner/sign-in"); }
    catch { setError("We could not sign you out. Please try again."); setSigningOut(false); }
  }

  if (loading && !user) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Loading station operations" description="Checking your partner access." /></div></main>;

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="PUDO PARTNER" navigation={navigation}
      topbarContent={<Button variant="outline" size="sm" leadingIcon={<LogOut size={15} />} onClick={handleSignOut} loading={signingOut}>Sign out</Button>}
      breadcrumbs={[{ label: "PUDO workspace", href: "/pudo-partner" }, { label: "Availability & capacity" }]}>
      <div className="vl-pudo-dashboard">
        <PageHeader eyebrow="Station management" title="Availability & capacity"
          description="Maintain your station&apos;s local opening schedule, temporary closures and declared handling limits. VeriLyft Operations approval and location activation remain separate controls." />
        {error && <div className="vl-pudo-alert"><FeedbackState variant="error" title="Something needs attention" description={error} /></div>}
        {notice && <p className="vl-pudo-footnote" role="status">{notice}</p>}
        {loading && <FeedbackState variant="loading" title="Loading operational configuration" description="Retrieving the selected station's saved schedule and capacity." />}
        {!loading && locations.length === 0 && !error && (
          <SurfaceCard><FeedbackState variant="empty" title="No activated PUDO locations" description="Availability and capacity can be configured after VeriLyft Operations approves and activates one of your PUDO locations." action={<Link className="vl-button vl-button--primary" href="/pudo-partner#locations">View locations</Link>} /></SurfaceCard>
        )}
        {locations.length > 0 && (
          <>
            <SurfaceCard>
              <label className="vl-field"><span className="vl-field__label">PUDO location</span>
                <select className="vl-field__input" value={locationId} onChange={event => { void handleLocationChange(event.target.value); }}>
                  {locations.map(item => <option key={item.locationId} value={item.locationId}>{item.locationName}</option>)}
                </select>
              </label>
              {data && <p className="vl-pudo-footnote">{data.location.address} · Operational status: {data.location.operationalStatus} · Configuration version: {data.version}</p>}
            </SurfaceCard>
            {!loading && data && (
              <>
                <SurfaceCard>
                  <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">PARTNER SERVICE FEES</span><h2>Service fees</h2><p>Configure your base PUDO processing fees and optional local transport services. These are partner-managed charges, separate from the central intercity transport tariff. Enter zero where a service is free.</p></div></div>
                  <div className="vl-pudo-form">
                    <label className="vl-field"><span className="vl-field__label">Base origin inspection, collection & acceptance fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.collectionFeeNgn} onChange={event => setServiceFees(current => ({ ...current, collectionFeeNgn: event.target.value }))} placeholder="0.00" /><small>Base fee when this PUDO receives, inspects and accepts a parcel into origin custody.</small></label>
                    <label className="vl-field"><span className="vl-field__label">Base destination receiving & inspection fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.receivingFeeNgn} onChange={event => setServiceFees(current => ({ ...current, receivingFeeNgn: event.target.value }))} placeholder="0.00" /><small>Base fee when this PUDO receives and inspects an intercity parcel at destination.</small></label>
                    <label className="vl-field"><span className="vl-field__label">Optional origin address collection fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.originAddressCollectionFeeNgn} onChange={event => setServiceFees(current => ({ ...current, originAddressCollectionFeeNgn: event.target.value }))} /><small>Applies only when this PUDO sends local transport to collect from the sender&apos;s address.</small></label>
                    <label className="vl-field"><span className="vl-field__label">Optional origin dispatch fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.originDispatchFeeNgn} onChange={event => setServiceFees(current => ({ ...current, originDispatchFeeNgn: event.target.value }))} /><small>Applies only when this PUDO sends its own transport to the intercity provider&apos;s station.</small></label>
                    <label className="vl-field"><span className="vl-field__label">Optional destination provider-station collection fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.destinationProviderCollectionFeeNgn} onChange={event => setServiceFees(current => ({ ...current, destinationProviderCollectionFeeNgn: event.target.value }))} /><small>Applies only when this PUDO sends its own transport to collect from the provider&apos;s station.</small></label>
                    <label className="vl-field"><span className="vl-field__label">Optional destination address delivery fee (NGN)</span><input className="vl-field__input" type="number" min="0" step="0.01" value={serviceFees.destinationAddressDeliveryFeeNgn} onChange={event => setServiceFees(current => ({ ...current, destinationAddressDeliveryFeeNgn: event.target.value }))} /><small>Applies only when this PUDO sends local transport to deliver to the recipient&apos;s address.</small></label>
                  </div>
                  <label className="vl-field"><span className="vl-field__label">Reason for service-fee change</span><textarea className="vl-field__input" rows={2} maxLength={1000} value={serviceFeeReason} onChange={event => setServiceFeeReason(event.target.value)} placeholder="Explain the basis for these partner service fees." /></label>
                  <p className="vl-pudo-footnote">Current fee version: {data.serviceFees?.version ?? "Not configured"} · Changes are recorded in the PUDO audit history. All selected local-service fees, including provider-station dispatch or collection, are included in the customer&apos;s initial quotation. Unselected optional services are not charged.</p>
                  <div className="vl-pudo-form-actions"><Button onClick={() => void saveServiceFees()} loading={saving} disabled={!serviceFeeReason.trim()}>Save service fees</Button></div>
                </SurfaceCard>
                <SurfaceCard>
                  <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">OPENING HOURS</span><h2>Availability schedule</h2><p>Set the station&apos;s IANA time zone, normal weekly hours and dated exceptions. A temporary unavailable status overrides the weekly schedule.</p></div></div>
                  <div className="vl-pudo-form">
                    <label className="vl-field"><span className="vl-field__label">Location time zone</span><input className="vl-field__input" value={availability.timezone} onChange={event => setAvailability(current => ({ ...current, timezone: event.target.value }))} placeholder="Africa/Lagos" /></label>
                    <label className="vl-field"><span className="vl-field__label">Availability status</span><select className="vl-field__input" value={availability.status} onChange={event => setAvailability(current => ({ ...current, status: event.target.value as Availability["status"] }))}><option value="available">Available according to schedule</option><option value="unavailable">Temporarily unavailable</option></select></label>
                    {availability.status === "unavailable" && <label className="vl-field"><span className="vl-field__label">Reason for unavailability</span><input className="vl-field__input" value={availability.statusReason} onChange={event => setAvailability(current => ({ ...current, statusReason: event.target.value }))} maxLength={500} /></label>}
                  </div>
                  <h3>Weekly operating hours</h3>
                  <p className="vl-pudo-footnote">Enter one daily opening interval. Leave both times blank for a closed day. Split overnight hours across dates.</p>
                  <div className="vl-pudo-form">
                    {DAYS.map((day, index) => {
                      const interval = availability.weeklySchedule.find(item => item.dayOfWeek === index)?.intervals[0];
                      return <div className="vl-pudo-form" key={day}>
                        <strong>{day}</strong>
                        <label className="vl-field"><span className="vl-field__label">{day} opens</span><input className="vl-field__input" type="time" value={interval?.start ?? ""} onChange={event => updateDay(index, "start", event.target.value)} /></label>
                        <label className="vl-field"><span className="vl-field__label">{day} closes</span><input className="vl-field__input" type="time" value={interval?.end ?? ""} onChange={event => updateDay(index, "end", event.target.value)} /></label>
                      </div>;
                    })}
                  </div>
                  <label className="vl-field"><span className="vl-field__label">Date exceptions (one per line)</span><textarea className="vl-field__input" rows={4} value={exceptionsText} onChange={event => setExceptionsText(event.target.value)} placeholder={"2026-12-25 | closed\n2026-12-31 | 09:00-13:00"} /><small>Format: YYYY-MM-DD | closed, or YYYY-MM-DD | HH:mm-HH:mm. Exceptions replace the weekly schedule for that date.</small></label>
                </SurfaceCard>
                <SurfaceCard>
                  <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">DECLARED LIMITS</span><h2>Capacity</h2><p>Enter the actual maximum this station can handle for each approved capability. These are declared limits, not live capacity consumption or reservations.</p></div></div>
                  {data.capacityConfigurationStale && <p className="vl-pudo-alert" role="status">Approved capabilities have changed since the last capacity configuration. Reconfirm and save the limits before relying on them.</p>}
                  {enabledOptions.length === 0 ? <p>No approved capabilities are available for capacity configuration.</p> : enabledOptions.map(item => (
                    <div className="vl-pudo-form" key={item.id}>
                      <strong>{item.label}</strong>
                      <label className="vl-field"><span className="vl-field__label">Maximum</span><input className="vl-field__input" type="number" min="0" step="any" value={capacity[item.id]?.maximum ?? ""} onChange={event => setCapacity(current => ({ ...current, [item.id]: { maximum: event.target.value, unit: current[item.id]?.unit ?? "", basis: current[item.id]?.basis ?? "at_a_time" } }))} placeholder="Actual limit" /></label>
                      <label className="vl-field"><span className="vl-field__label">Unit</span><input className="vl-field__input" value={capacity[item.id]?.unit ?? ""} onChange={event => setCapacity(current => ({ ...current, [item.id]: { maximum: current[item.id]?.maximum ?? "", unit: event.target.value, basis: current[item.id]?.basis ?? "at_a_time" } }))} placeholder="e.g. parcels" /></label>
                      <label className="vl-field"><span className="vl-field__label">Limit basis</span><select className="vl-field__input" value={capacity[item.id]?.basis ?? "at_a_time"} onChange={event => setCapacity(current => ({ ...current, [item.id]: { maximum: current[item.id]?.maximum ?? "", unit: current[item.id]?.unit ?? "", basis: event.target.value as Capacity["basis"] } }))}><option value="at_a_time">At a time</option><option value="per_hour">Per hour</option><option value="per_day">Per day</option></select></label>
                    </div>
                  ))}
                </SurfaceCard>
                <SurfaceCard>
                  <label className="vl-field"><span className="vl-field__label">Reason for this configuration change</span><textarea className="vl-field__input" rows={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} placeholder="Explain the operational basis for this schedule and capacity configuration." /></label>
                  <div className="vl-pudo-form-actions"><Button onClick={() => void save()} loading={saving} disabled={!reason.trim()}>Save availability & capacity</Button></div>
                </SurfaceCard>
                <SurfaceCard>
                  <div className="vl-pudo-section-heading"><div><span className="vl-page-header__eyebrow">AUDIT HISTORY</span><h2>Configuration history</h2></div></div>
                  {data.history.length === 0 ? <p>No configuration versions recorded yet.</p> : <div className="vl-pudo-location-list">
                    {data.history.map(item => <article className="vl-pudo-location-row" key={item.versionId}>
                      <div className="vl-pudo-location-copy"><strong>Version {item.version}</strong><small>{item.availability?.status ?? "No status"} · {item.capacity?.length ?? 0} capacity limits · {item.configuredByType === "pudo_partner" ? "Partner update" : "Operations update"}</small><small>{item.reason}</small><small>{dateLabel(item.configuredAt)}</small></div>
                    </article>)}
                  </div>}
                </SurfaceCard>
              </>
            )}
          </>
        )}
        <p className="vl-pudo-footnote">Your updates are versioned and recorded in the location audit history. They do not activate a location, grant capabilities, approve service coverage, reserve capacity or guarantee quote eligibility. VeriLyft Operations retains oversight of location activation and capability approval.</p>
      </div>
    </WorkspaceShell>
  );
}
