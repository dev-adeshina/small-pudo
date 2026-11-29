"use client";

import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { Button } from "@/components/design-system/Button";

type Issue = {
  issueId: string; category: string; title: string; message: string; instructions?: string;
  publishedAt: string | null; status: string;
  responses?: Array<{ responseId: string; message: string; submittedAt: string | null }>;
  resolution?: { resolution: string; resolvedAt: string | null } | null;
};
type Props = { shipmentId: string; user: User; mode: "admin" | "customer" };

function date(value?: string | null) {
  if (!value) return "Date unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

export function CustomerIssuePanel({ shipmentId, user, mode }: Props) {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [category, setCategory] = useState("missing_information");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [instructions, setInstructions] = useState("");
  const [responses, setResponses] = useState<Record<string, string>>({});
  const [resolutions, setResolutions] = useState<Record<string, string>>({});

  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    let active = true;

    async function fetchIssues() {
      try {
        const token = await user.getIdToken();
        const url = mode === "admin"
          ? `/api/admin/shipments/${encodeURIComponent(shipmentId)}/customer-issues`
          : `/api/account/shipments/${encodeURIComponent(shipmentId)}/customer-issues`;
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load shipment information requests.");
        if (active) {
          setIssues(Array.isArray(data.issues) ? data.issues : []);
          setError("");
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load shipment information requests.");
      } finally {
        if (active) setLoading(false);
      }
    }

    void fetchIssues();
    return () => { active = false; };
  }, [mode, reloadVersion, shipmentId, user]);

  async function submit(payload: Record<string, string>, action: "publish" | "resolve" | "respond", issueId?: string) {
    setBusy(true); setError("");
    try {
      const token = await user.getIdToken();
      const url = mode === "admin"
        ? `/api/admin/shipments/${encodeURIComponent(shipmentId)}/customer-issues`
        : `/api/account/shipments/${encodeURIComponent(shipmentId)}/customer-issues`;
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `${action}-${shipmentId}-${issueId ?? crypto.randomUUID()}` },
        body: JSON.stringify(mode === "customer" ? payload : { action, ...payload }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to save the information request.");
      if (action === "publish") { setTitle(""); setMessage(""); setInstructions(""); }
      if (action === "respond" && issueId) setResponses(current => ({ ...current, [issueId]: "" }));
      if (action === "resolve" && issueId) setResolutions(current => ({ ...current, [issueId]: "" }));
      setLoading(true);
      setReloadVersion(current => current + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to save the information request."); }
    finally { setBusy(false); }
  }

  return (
    <section className="customer-panel vl-customer-issue-panel">
      <div className="customer-panel-heading"><div><span className="section-label">{mode === "admin" ? "CUSTOMER COMMUNICATION" : "ACTION REQUIRED"}</span><h2>{mode === "admin" ? "Customer information requests" : "Information requested for this shipment"}</h2></div></div>
      {error && <p className="customer-error" role="alert">{error}</p>}
      {loading ? <p>Loading information requests...</p> : issues.length === 0 ? <p>{mode === "admin" ? "No customer-facing information requests have been published. Internal review flags remain private." : "There are no outstanding information requests for this shipment."}</p> :
        <div className="shipment-draft-list">{issues.map(issue => (
          <article className="shipment-draft-row" key={issue.issueId}>
            <div className="vl-customer-issue-content">
              <span className="shipment-draft-status">{issue.status.replace(/_/g, " ").toUpperCase()} · {date(issue.publishedAt)}</span>
              <strong>{issue.title}</strong><p>{issue.message}</p>
              {issue.instructions && <p><strong>What to provide:</strong> {issue.instructions}</p>}
              {mode === "customer" && issue.status !== "resolved" && issue.status !== "customer_responded" &&
                <form className="vl-customer-issue-form" onSubmit={event => { event.preventDefault(); void submit({ issueId: issue.issueId, message: responses[issue.issueId] ?? "" }, "respond", issue.issueId); }}>
                  <label>Your response<textarea required minLength={3} maxLength={2000} value={responses[issue.issueId] ?? ""} onChange={event => setResponses(current => ({ ...current, [issue.issueId]: event.target.value }))} placeholder="Provide the requested information..." /></label>
                  <Button type="submit" loading={busy} disabled={(responses[issue.issueId] ?? "").trim().length < 3}>Submit information</Button>
                </form>}
              {mode === "customer" && issue.status === "customer_responded" && <p>Your response has been submitted. The Admin team will review it.</p>}
              {mode === "admin" && issue.responses?.map(response => <div className="vl-customer-issue-response" key={response.responseId}><strong>Customer response · {date(response.submittedAt)}</strong><p>{response.message}</p></div>)}
              {mode === "admin" && issue.status !== "resolved" &&
                <form className="vl-customer-issue-form" onSubmit={event => { event.preventDefault(); void submit({ issueId: issue.issueId, resolution: resolutions[issue.issueId] ?? "" }, "resolve", issue.issueId); }}>
                  <label>Resolution note<textarea required minLength={10} maxLength={1200} value={resolutions[issue.issueId] ?? ""} onChange={event => setResolutions(current => ({ ...current, [issue.issueId]: event.target.value }))} placeholder="Record how this request was resolved..." /></label>
                  <Button type="submit" variant="secondary" loading={busy} disabled={(resolutions[issue.issueId] ?? "").trim().length < 10}>Resolve request</Button>
                </form>}
              {mode === "admin" && issue.resolution && <p><strong>Resolved:</strong> {issue.resolution.resolution} · {date(issue.resolution.resolvedAt)}</p>}
            </div>
          </article>
        ))}</div>}
      {mode === "admin" && <form className="vl-customer-issue-form vl-customer-issue-publish" onSubmit={event => { event.preventDefault(); void submit({ category, title, message, instructions }, "publish"); }}>
        <h3>Publish a customer-facing request</h3>
        <p>Only this message is shown to the customer. Internal review flags and notes remain private.</p>
        <label>Category<select value={category} onChange={event => setCategory(event.target.value)}><option value="missing_information">Missing information</option><option value="contact_details">Contact details</option><option value="address_details">Address details</option><option value="parcel_details">Parcel details</option><option value="supporting_information">Supporting information</option><option value="other">Other</option></select></label>
        <label>Customer-facing title<input required minLength={4} maxLength={120} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label>Message<textarea required minLength={10} maxLength={1200} value={message} onChange={event => setMessage(event.target.value)} /></label>
        <label>What should the customer provide? (optional)<textarea maxLength={1200} value={instructions} onChange={event => setInstructions(event.target.value)} /></label>
        <Button type="submit" loading={busy} disabled={title.trim().length < 4 || message.trim().length < 10}>Publish request to customer</Button>
      </form>}
    </section>
  );
}
