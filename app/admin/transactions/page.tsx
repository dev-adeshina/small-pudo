"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { PageHeader } from "@/components/design-system/PageHeader";
import { SurfaceCard } from "@/components/design-system/SurfaceCard";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { StatusBadge } from "@/components/design-system/StatusBadge";

type Transaction = {
  id: string; source: "shipment" | "store_order"; sourceId: string | null; sourceReference: string;
  customerName: string | null; customerEmail: string | null; provider: string; providerReference: string | null;
  providerTransactionId: string | number | null; amountMinor: number | null; amount: number | null;
  currency: string; status: string; providerStatus: string | null; createdAt: string | null; completedAt: string | null;
};

const readable = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());
const formatMoney = (amount: number | null, currency: string) => amount === null ? "—" : new Intl.NumberFormat("en-NG", { style: "currency", currency: currency || "NGN", maximumFractionDigits: 2 }).format(amount);
const formatDate = (value: string | null) => value ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const tone = (status: string): "success" | "warning" | "danger" | "info" | "neutral" => {
  if (status === "successful") return "success";
  if (["pending", "initialised"].includes(status)) return "warning";
  if (["failed", "abandoned", "expired", "review_required"].includes(status)) return "danger";
  return "neutral";
};

export default function AdminTransactionsPage() {
  const router = useRouter();
  const [admin, setAdmin] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");\n  const [currentPage, setCurrentPage] = useState(1);\n  const pageSize = 10;

  const load = useCallback(async (user: User, quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/transactions?limit=200", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Unable to load transaction history.");
      setTransactions(Array.isArray(data?.transactions) ? data.transactions : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load transaction history.");
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async user => {
      if (!active) return;
      if (!user) { router.replace("/admin/sign-in"); return; }
      if (!user.emailVerified) { router.replace(`/admin/verify-email?email=${encodeURIComponent(user.email ?? "")}`); return; }
      try {
        await verifyAdminAccess(user);
        if (!active) return;
        setAdmin(user); setCheckingAuth(false); void load(user);
      } catch (cause) {
        if (!active) return;
        if (cause instanceof Error && cause.name === "NotAdmin") router.replace("/account");
        else router.replace("/admin/sign-in");
      }
    });
    return () => { active = false; unsubscribe(); };
  }, [load, router]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return transactions.filter(item =>
      (statusFilter === "all" || item.status === statusFilter) &&
      (sourceFilter === "all" || item.source === sourceFilter) &&
      (!term || [item.sourceReference, item.providerReference, item.customerName, item.customerEmail, item.provider, item.providerTransactionId]
        .some(value => String(value ?? "").toLowerCase().includes(term)))
    );
  }, [transactions, search, statusFilter, sourceFilter]);

  useEffect(() => { setCurrentPage(1); }, [search, statusFilter, sourceFilter]);\n\n  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));\n  const pageTransactions = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);\n\n  const totals = useMemo(() => ({
    successful: transactions.filter(item => item.status === "successful").length,
    pending: transactions.filter(item => item.status === "pending").length,
    attention: transactions.filter(item => ["failed", "abandoned", "expired", "review_required"].includes(item.status)).length,
  }), [transactions]);

  async function logout() { await logoutAdmin(); router.replace("/admin/sign-in"); }

  if (checkingAuth) return <FeedbackState variant="loading" title="Verifying Admin access" description="Checking your authorised Admin session." />;

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="ADMIN WORKSPACE" navigation={adminWorkspaceNavigation}>
      <PageHeader eyebrow="FINANCE" title="Transaction history" description="Recorded customer payment attempts for shipment bookings and store orders. This workspace is read-only; it does not initiate, reverse or settle payments." />
      <div className="grid gap-3 sm:grid-cols-3">
        <SurfaceCard><p className="text-sm text-slate-500">Successful payments</p><p className="mt-1 text-2xl font-semibold text-slate-900">{totals.successful}</p></SurfaceCard>
        <SurfaceCard><p className="text-sm text-slate-500">Pending attempts</p><p className="mt-1 text-2xl font-semibold text-slate-900">{totals.pending}</p></SurfaceCard>
        <SurfaceCard><p className="text-sm text-slate-500">Failed / requiring attention</p><p className="mt-1 text-2xl font-semibold text-slate-900">{totals.attention}</p></SurfaceCard>
      </div>
      <SurfaceCard>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-56 flex-1 gap-1 text-sm font-medium">Search reference or customer
            <div className="flex items-center gap-2 rounded-lg border border-slate-300 px-3"><Search size={16} className="text-slate-400" /><input className="w-full border-0 py-2 outline-none" value={search} onChange={event => setSearch(event.target.value)} placeholder="Payment reference, name or email" /></div>
          </label>
          <label className="grid gap-1 text-sm font-medium">Payment status
            <select className="rounded-lg border border-slate-300 bg-white px-3 py-2" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option><option value="successful">Successful</option><option value="pending">Pending</option><option value="failed">Failed</option><option value="abandoned">Abandoned</option><option value="expired">Expired</option><option value="review_required">Review required</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Payment type
            <select className="rounded-lg border border-slate-300 bg-white px-3 py-2" value={sourceFilter} onChange={event => setSourceFilter(event.target.value)}>
              <option value="all">All payments</option><option value="shipment">Shipment</option><option value="store_order">Store order</option>
            </select>
          </label>
          <Button variant="secondary" size="md" className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap px-4" leadingIcon={<RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />} loading={refreshing} disabled={loading || !admin} onClick={() => admin && void load(admin, true)}>Refresh</Button>
        </div>
      </SurfaceCard>
      {error && <FeedbackState variant="error" title="Transactions unavailable" description={error} />}
      {loading ? <FeedbackState variant="loading" title="Loading transactions" description="Retrieving recorded Paystack payment attempts." /> :
        filtered.length === 0 ? <FeedbackState variant="empty" title="No transactions found" description="Recorded payment attempts will appear here after a payment reference has been created." /> :
        <SurfaceCard>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-3">Date</th><th className="px-3 py-3">Customer</th><th className="px-3 py-3">Payment for</th><th className="px-3 py-3">Provider reference</th><th className="px-3 py-3">Amount</th><th className="px-3 py-3">Status</th><th className="px-3 py-3">Provider</th>
              </tr></thead>
              <tbody>{pageTransactions.map(item => <tr key={item.id} className="border-b border-slate-100 align-top last:border-0">
                <td className="whitespace-nowrap px-3 py-4 text-slate-600">{formatDate(item.createdAt)}</td>
                <td className="px-3 py-4"><p className="font-medium text-slate-900">{item.customerName || "Customer unavailable"}</p><p className="text-xs text-slate-500">{item.customerEmail || "—"}</p></td>
                <td className="px-3 py-4"><p className="font-medium text-slate-900">{item.source === "shipment" ? "Shipment" : "Store order"}</p><p className="text-xs text-slate-500">{item.sourceReference}</p><Link className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline" href={item.source === "shipment" ? `/admin/shipments/${item.sourceId}` : "/admin/orders"}>Open record <ArrowUpRight size={12} /></Link></td>
                <td className="px-3 py-4 font-mono text-xs text-slate-700">{item.providerReference || "—"}{item.providerTransactionId && <p className="mt-1 font-sans text-slate-500">Provider ID: {item.providerTransactionId}</p>}</td>
                <td className="whitespace-nowrap px-3 py-4 font-semibold text-slate-900">{formatMoney(item.amount, item.currency)}{item.amountMinor !== null && <p className="text-xs font-normal text-slate-500">{item.amountMinor.toLocaleString()} minor units</p>}</td>
                <td className="px-3 py-4"><StatusBadge label={readable(item.status)} tone={tone(item.status)} />{item.providerStatus && <p className="mt-1 text-xs text-slate-500">Provider: {item.providerStatus}</p>}</td>
                <td className="px-3 py-4 uppercase text-slate-600">{item.provider}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">\n            <p className="text-sm text-slate-500">Showing <span className="font-semibold text-slate-800">{(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filtered.length)}</span> of <span className="font-semibold text-slate-800">{filtered.length}</span> matching payments</p>\n            <div className="flex items-center justify-between gap-2 sm:justify-end">\n              <Button variant="outline" size="sm" className="inline-flex items-center gap-2" leadingIcon={<ChevronLeft size={15} />} disabled={currentPage === 1} onClick={() => setCurrentPage(page => Math.max(1, page - 1))}>Previous</Button>\n              <span className="min-w-20 text-center text-sm font-medium text-slate-700">Page {currentPage} of {totalPages}</span>\n              <Button variant="outline" size="sm" className="inline-flex items-center gap-2" trailingIcon={<ChevronRight size={15} />} disabled={currentPage >= totalPages} onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}>Next</Button>\n            </div>\n          </div>
        </SurfaceCard>}
      <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={() => void logout()}>Sign out</Button></div>
    </WorkspaceShell>
  );
}
