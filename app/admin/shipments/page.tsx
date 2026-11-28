"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Package, RefreshCw, Search } from "lucide-react";

import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { PageHeader } from "@/components/design-system/PageHeader";
import { Pagination } from "@/components/design-system/Pagination";
import { StatusBadge } from "@/components/design-system/StatusBadge";

type Endpoint = {
  type?: string;
  pudoLocationId?: string;
  city?: string;
  state?: string;
  country?: string;
  addressDescription?: string;
};

type ShipmentRow = {
  shipmentId: string;
  shipmentReference: string;
  customerId: string | null;
  customer?: { displayName?: string; email?: string; phone?: string };
  serviceType: string;
  status: string;
  submittedAt: string | null;
  paymentStatus: string;
  quoteId: string | null;
  paymentId: string | null;
  sender: { fullName?: string; email?: string | null; phone?: string } | null;
  recipient: { fullName?: string; email?: string | null; phone?: string } | null;
  origin: Endpoint | null;
  destination: Endpoint | null;
};

const PAGE_SIZE = 12;

const SERVICE_LABELS: Record<string, string> = {
  pudo_to_pudo: "PUDO to PUDO",
  door_to_pudo: "Door to PUDO",
  pudo_to_door: "PUDO to Door",
  door_to_door: "Door to Door",
};

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function endpointLabel(endpoint: Endpoint | null) {
  if (!endpoint) return "—";
  if (endpoint.type === "pudo") return "PUDO location";
  return [endpoint.city, endpoint.state, endpoint.country].filter(Boolean).join(", ") || "Address endpoint";
}

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  const value = status.toLowerCase();
  if (["confirmed", "delivered", "completed"].includes(value)) return "success";
  if (["submitted", "under review", "awaiting payment", "quoted"].includes(value)) return "warning";
  if (["rejected", "cancelled", "failed"].includes(value)) return "danger";
  if (["in transit", "received at pudo", "collected", "dispatched"].includes(value)) return "info";
  return "neutral";
}

function readable(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function AdminShipmentsPage() {
  const router = useRouter();
  const [admin, setAdmin] = useState<User | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [signingOut, setSigningOut] = useState(false);

  const loadShipments = useCallback(async (user: User, quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");

    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/shipments", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof data?.error === "string" ? data.error : "Unable to load shipments.");
      }
      setShipments(Array.isArray(data?.shipments) ? data.shipments : []);
      setNextCursor(typeof data?.nextCursor === "string" ? data.nextCursor : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load shipments.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  async function loadMoreShipments() {
    if (!admin || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments?cursor=${encodeURIComponent(nextCursor)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to load more shipments.");
      setShipments((current) => [...current, ...(Array.isArray(data?.shipments) ? data.shipments : [])]);
      setNextCursor(typeof data?.nextCursor === "string" ? data.nextCursor : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load more shipments.");
    } finally {
      setLoadingMore(false);
    }
  }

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
        void loadShipments(user);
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
  }, [loadShipments, router]);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logoutAdmin();
      router.replace("/admin/sign-in");
    } finally {
      setSigningOut(false);
    }
  }

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return shipments.filter((shipment) => {
      const statusMatches = statusFilter === "all" || shipment.status.toLowerCase() === statusFilter;
      const serviceMatches = serviceFilter === "all" || shipment.serviceType === serviceFilter;
      const submitted = shipment.submittedAt ? new Date(shipment.submittedAt).getTime() : NaN;
      const from = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : Number.NEGATIVE_INFINITY;
      const to = toDate ? new Date(`${toDate}T23:59:59.999`).getTime() : Number.POSITIVE_INFINITY;
      const dateMatches = Number.isFinite(submitted) && submitted >= from && submitted <= to;
      const searchable = [
        shipment.shipmentReference,
        shipment.shipmentId,
        shipment.customerId,
        shipment.customer?.displayName,
        shipment.customer?.email,
        shipment.sender?.fullName,
        shipment.sender?.email,
        shipment.recipient?.fullName,
        shipment.recipient?.email,
        SERVICE_LABELS[shipment.serviceType] ?? shipment.serviceType,
        endpointLabel(shipment.origin),
        endpointLabel(shipment.destination),
      ].filter(Boolean).join(" ").toLowerCase();
      return statusMatches && serviceMatches && dateMatches && (!term || searchable.includes(term));
    });
  }, [fromDate, search, serviceFilter, shipments, statusFilter, toDate]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const reviewQueue = shipments.filter((shipment) => ["submitted", "under review"].includes(shipment.status.toLowerCase())).length;
  const awaitingQuote = shipments.filter((shipment) => shipment.status.toLowerCase() === "under review").length;
  const awaitingPayment = shipments.filter((shipment) => shipment.status.toLowerCase() === "awaiting payment").length;

  if (checkingAuth) {
    return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Verifying administrator access" description="Confirming your Admin session and permissions." /></div></main>;
  }

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="Admin workspace"
      navigation={adminWorkspaceNavigation}
      breadcrumbs={[{ label: "Home", href: "/" }, { label: "Admin", href: "/admin" }, { label: "Shipments" }]}
      topbarContent={
        <div className="vl-workspace__account-actions">
          <span>{adminEmail}</span>
          <Button variant="ghost" size="sm" onClick={handleLogout} loading={signingOut}>Sign out</Button>
        </div>
      }
    >
      <div className="vl-admin-shipments-page">
        <PageHeader
          eyebrow="ADMINISTRATION / OPERATIONS"
          title="Shipment management"
          description="Review customer shipment requests and monitor their progress through the shipment lifecycle."
          actions={<Button variant="secondary" leadingIcon={<RefreshCw size={16} />} onClick={() => admin && void loadShipments(admin, true)} loading={refreshing}>Refresh</Button>}
        />

        <section className="vl-admin-shipment-metrics" aria-label="Shipment overview">
          <article><span>SHIPMENTS LOADED</span><strong>{loading || error ? "—" : shipments.length}</strong><small>Latest 100 records</small></article>
          <article><span>REVIEW QUEUE</span><strong>{loading || error ? "—" : reviewQueue}</strong><small>Submitted or under review</small></article>
          <article><span>AWAITING QUOTATION</span><strong>{loading || error ? "—" : awaitingQuote}</strong><small>Currently under review</small></article>
          <article><span>AWAITING PAYMENT</span><strong>{loading || error ? "—" : awaitingPayment}</strong><small>Customer accepted a quotation</small></article>
        </section>

        <section className="vl-admin-shipments-panel">
          <div className="vl-admin-shipments-heading">
            <div><span className="vl-admin-section-label">SHIPMENT REGISTER</span><h2>Customer shipments</h2><p>Shipment bookings are managed separately from storefront orders.</p></div>
            <span className="vl-admin-shipments-count">{filtered.length} result{filtered.length === 1 ? "" : "s"}</span>
          </div>

          <div className="vl-admin-shipments-toolbar">
            <label className="vl-admin-shipments-search"><Search size={17} /><span className="sr-only">Search shipments</span><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search reference, customer, sender or recipient" /></label>
            <label className="vl-admin-shipments-filter"><span className="sr-only">Filter shipment status</span><select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}><option value="all">All statuses</option><option value="submitted">Submitted</option><option value="under review">Under review</option><option value="quoted">Quoted</option><option value="awaiting payment">Awaiting payment</option><option value="confirmed">Confirmed</option><option value="cancelled">Cancelled</option><option value="rejected">Rejected</option></select></label>
            <label className="vl-admin-shipments-filter"><span className="sr-only">Filter shipment service</span><select value={serviceFilter} onChange={(event) => { setServiceFilter(event.target.value); setPage(1); }}><option value="all">All services</option><option value="pudo_to_pudo">PUDO to PUDO</option><option value="door_to_pudo">Door to PUDO</option><option value="pudo_to_door">PUDO to Door</option><option value="door_to_door">Door to Door</option></select></label>
            <label className="vl-admin-shipments-filter"><span className="sr-only">Submitted from</span><input aria-label="Submitted from" type="date" value={fromDate} max={toDate || undefined} onChange={(event) => { setFromDate(event.target.value); setPage(1); }} /></label>
            <label className="vl-admin-shipments-filter"><span className="sr-only">Submitted to</span><input aria-label="Submitted to" type="date" value={toDate} min={fromDate || undefined} onChange={(event) => { setToDate(event.target.value); setPage(1); }} /></label>
          </div>

          {error ? (
            <FeedbackState variant="error" title="Shipments could not be loaded" description={error} action={<Button size="sm" variant="secondary" onClick={() => admin && void loadShipments(admin)}>Try again</Button>} />
          ) : loading ? (
            <FeedbackState variant="loading" title="Loading shipment records" description="Retrieving the latest shipment records from the selected Firebase environment." />
          ) : filtered.length === 0 ? (
            <FeedbackState variant="empty" icon={<Package size={26} />} title="No shipments found" description={shipments.length === 0 ? "Customer shipment submissions will appear here." : "Try changing your search or status filter."} />
          ) : (
            <div className="vl-admin-shipments-table-wrap">
              <table className="vl-admin-shipments-table">
                <thead><tr><th>Shipment</th><th>Customer</th><th>Sender</th><th>Service</th><th>Route</th><th>Submitted</th><th>Status</th><th>Payment</th><th><span className="sr-only">Open</span></th></tr></thead>
                <tbody>
                  {visible.map((shipment) => (
                    <tr key={shipment.shipmentId}>
                      <td data-label="Shipment"><Link className="vl-admin-shipment-reference" href={`/admin/shipments/${encodeURIComponent(shipment.shipmentId)}`}>{shipment.shipmentReference}<ArrowUpRight size={14} /></Link><small>{shipment.shipmentId}</small></td>
                      <td data-label="Customer"><strong>{shipment.customer?.displayName || "Customer profile unavailable"}</strong><small>{shipment.customer?.email || shipment.customerId || "Account not linked"}</small></td>
                      <td data-label="Sender"><strong>{shipment.sender?.fullName || "—"}</strong><small>{shipment.sender?.email || shipment.sender?.phone || "Contact not provided"}</small></td>
                      <td data-label="Service">{SERVICE_LABELS[shipment.serviceType] ?? readable(shipment.serviceType)}</td>
                      <td data-label="Route"><span>{endpointLabel(shipment.origin)}</span><small>to {endpointLabel(shipment.destination)}</small></td>
                      <td data-label="Submitted">{formatDate(shipment.submittedAt)}</td>
                      <td data-label="Status"><StatusBadge label={readable(shipment.status)} tone={statusTone(shipment.status)} /></td>
                      <td data-label="Payment">{readable(shipment.paymentStatus || "not_started")}</td>
                      <td data-label="Action"><Link className="vl-admin-shipment-open" href={`/admin/shipments/${encodeURIComponent(shipment.shipmentId)}`}>Review <ArrowUpRight size={14} /></Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!loading && !error && filtered.length > PAGE_SIZE && <Pagination page={currentPage} totalItems={filtered.length} pageSize={PAGE_SIZE} onPageChange={setPage} />}
        </section>
        <div className="vl-admin-shipments-load-more">{nextCursor && <Button variant="secondary" onClick={() => void loadMoreShipments()} loading={loadingMore}>Load next 100 shipments</Button>}<p className="vl-admin-shipments-footnote">Records are loaded in chronological batches of 100. Search and filters apply across all batches loaded in this session. Store orders, legacy shipment drafts and shipment bookings remain separate data authorities.</p></div>
      </div>
    </WorkspaceShell>
  );
}
