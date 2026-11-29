"use client";

import { useState } from "react";
import { auth } from "@/lib/firebase";
import { Button } from "@/components/design-system/Button";

type Props = {
  partnerUid: string;
  accountStatus: string;
  reportStatus: string;
  onUpdated: () => void;
};

type HistoryItem = {
  id: string;
  type: string;
  action?: string;
  reason?: string;
  actorUid?: string;
  previousStatus?: string;
  newStatus?: string;
  status?: string;
  createdAt?: { _seconds?: number } | string | Date;
};

const actionLabels: Record<string, string> = {
  approve: "Approve",
  suspend: "Suspend",
  revoke: "Revoke",
  reinstate: "Reinstate",
  report: "Report",
};

export function PudoPartnerAccountActions({ partnerUid, accountStatus, reportStatus, onUpdated }: Props) {
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [error, setError] = useState("");

  const actions = accountStatus === "pending" ? ["approve", "report"]
    : accountStatus === "approved" ? ["suspend", "revoke", "report"]
    : accountStatus === "suspended" ? ["reinstate", "revoke", "report"]
    : accountStatus === "revoked" ? ["report"] : [];

  async function runAction(action: string) {
    const reason = window.prompt(`Enter the reason for ${actionLabels[action].toLowerCase()}ing this partner account:`);
    if (reason === null) return;
    if (!reason.trim()) {
      setError("A reason is required for every Admin action.");
      return;
    }
    if (!window.confirm(`Confirm ${actionLabels[action].toLowerCase()} for this PUDO partner?`)) return;
    setBusy(true);
    setError("");
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Your Admin session has expired. Sign in again.");
      const response = await fetch(`/api/admin/pudo-partners/${encodeURIComponent(partnerUid)}/actions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason: reason.trim() }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to update this partner account.");
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update this partner account.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleHistory() {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (!next || history.length) return;
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Your Admin session has expired. Sign in again.");
      const response = await fetch(`/api/admin/pudo-partners/${encodeURIComponent(partnerUid)}/actions`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to load account history.");
      setHistory(Array.isArray(data?.history) ? data.history : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load account history.");
    }
  }

  return (
    <div style={{ minWidth: 190, display: "grid", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {actions.map((action) => (
          <Button key={action} size="sm" variant={action === "approve" || action === "reinstate" ? "primary" : "secondary"} disabled={busy} onClick={() => void runAction(action)}>
            {actionLabels[action]}
          </Button>
        ))}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleHistory()}>History</Button>
      </div>
      {reportStatus === "flagged" && <small>Reported — Admin attention required</small>}
      {error && <small role="alert" style={{ color: "#b42318" }}>{error}</small>}
      {historyOpen && (
        <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid #ddd", borderRadius: 8, padding: 8 }}>
          {history.length === 0 ? <small>No account history found.</small> : history.map((item) => (
            <div key={item.id} style={{ padding: "7px 0", borderBottom: "1px solid #eee" }}>
              <strong>{(item.action ?? item.type).replace(/_/g, " ")}</strong>
              <small style={{ display: "block" }}>{item.reason || "No reason recorded"}</small>
              <small style={{ display: "block" }}>{item.previousStatus ?? "—"} → {item.newStatus ?? item.status ?? "—"}</small>
              <small style={{ display: "block" }}>Actor: {item.actorUid ?? "—"}</small>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
