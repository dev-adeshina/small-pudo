"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock3, FileText, Package, RefreshCw } from "lucide-react";

import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { PageHeader } from "@/components/design-system/PageHeader";
import { StatusBadge } from "@/components/design-system/StatusBadge";

type RecordValue = Record<string, unknown>;
type ShipmentDetail = RecordValue & {
  shipmentId: string;
  shipmentReference?: string;
  status?: string;
  serviceType?: string;
  submittedAt?: string | null;
  sender?: RecordValue;
  recipient?: RecordValue;
  origin?: RecordValue;
  destination?: RecordValue;
  parcels?: RecordValue[];
  events?: RecordValue[];
  documents?: RecordValue[];
  quote?: RecordValue | null;
  payment?: RecordValue | null;
};

const SERVICE_LABELS: Record<string, string> = {
  pudo_to_pudo: "PUDO to PUDO",
  door_to_pudo: "Door to PUDO",
  pudo_to_door: "PUDO to Door",
  door_to_door: "Door to Door",
};

function formatDate(value: unknown) {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function text(value: unknown, fallback = "—") {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function endpointDescription(value: unknown) {
  if (!value || typeof value !== "object") return "—";
  const endpoint = value as RecordValue;
  if (endpoint.type === "pudo") return `PUDO location · ${text(endpoint.pudoLocationId)}`;
  return [
    text(endpoint.addressDescription, ""),
    text(endpoint.city, ""),
    text(endpoint.state, ""),
    text(endpoint.country, ""),
  ].filter(Boolean).join(", ") || "Address endpoint";
}

function money(amountMinor: unknown, currency: unknown) {
  if (typeof amountMinor !== "number" || !Number.isFinite(amountMinor)) return "—";
  const code = typeof currency === "string" ? currency : "NGN";
  try {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency: code }).format(amountMinor / 100);
  } catch {
    return `${code} ${(amountMinor / 100).toLocaleString("en-NG")}`;
  }
}

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  const value = status.toLowerCase();
  if (["confirmed", "delivered", "completed"].includes(value)) return "success";
  if (["submitted", "under review", "awaiting payment", "quoted"].includes(value)) return "warning";
  if (["rejected", "cancelled", "failed"].includes(value)) return "danger";
  if (["in transit", "received at pudo", "collected", "dispatched"].includes(value)) return "info";
  return "neutral";
}

function readable(value: unknown) {
  return typeof value === "string" ? value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) : "—";
}

export default function AdminShipmentDetailPage() {
  const params = useParams<{ shipmentId: string }>();
  const shipmentId = Array.isArray(params.shipmentId) ? params.shipmentId[0] : params.shipmentId;
  const router = useRouter();
  const [admin, setAdmin] = useState<User | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [shipment, setShipment] = useState<ShipmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [startingReview, setStartingReview] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const loadShipment = useCallback(async (user: User, quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to load shipment.");
      setShipment(data.shipment as ShipmentDetail);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load shipment.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [shipmentId]);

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
        void loadShipment(user);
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
  }, [loadShipment, router]);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logoutAdmin();
      router.replace("/admin/sign-in");
    } finally {
      setSigningOut(false);
    }
  }

  async function startReview() {
    if (!admin || !shipment || shipment.status !== "Submitted") return;
    setStartingReview(true);
    setActionError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `admin-review-${shipmentId}`,
        },
        body: JSON.stringify({ action: "start_review" }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to start shipment review.");
      setShipment((current) => current ? { ...current, status: data.status } : current);
      await loadShipment(admin, true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to start shipment review.");
    } finally {
      setStartingReview(false);
    }
  }

  if (checkingAuth) {
    return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Verifying administrator access" description="Confirming your Admin session and permissions." /></div></main>;
  }

  return (
    <WorkspaceShell
      workspaceName="VeriLyft"
      workspaceLabel="Admin workspace"
      navigation={adminWorkspaceNavigation}
      breadcrumbs={[{ label: "Home", href: "/" }, { label: "Admin", href: "/admin" }, { label: "Shipments", href: "/admin/shipments" }, { label: shipment?.shipmentReference ?? "Shipment details" }]}
      topbarContent={<div className="vl-workspace__account-actions"><span>{adminEmail}</span><Button variant="ghost" size="sm" onClick={handleLogout} loading={signingOut}>Sign out</Button></div>}
    >
      <div className="vl-admin-shipment-detail-page">
        <div className="vl-admin-shipment-detail-back"><Link href="/admin/shipments"><ArrowLeft size={16} /> Back to shipments</Link><Button variant="secondary" size="sm" leadingIcon={<RefreshCw size={15} />} onClick={() => admin && void loadShipment(admin, true)} loading={refreshing}>Refresh</Button></div>

        {error ? (
          <FeedbackState variant="error" title="Shipment could not be loaded" description={error} action={<Button variant="secondary" onClick={() => admin && void loadShipment(admin)}>Try again</Button>} />
        ) : loading || !shipment ? (
          <FeedbackState variant="loading" title="Loading shipment details" description="Retrieving shipment, parcel and event records." />
        ) : (
          <>
            <PageHeader
              eyebrow="SHIPMENT REVIEW"
              title={text(shipment.shipmentReference, shipment.shipmentId)}
              description={`${SERVICE_LABELS[String(shipment.serviceType)] ?? readable(shipment.serviceType)} · Submitted ${formatDate(shipment.submittedAt)}`}
              actions={<StatusBadge label={readable(shipment.status)} tone={statusTone(String(shipment.status ?? ""))} />}
            />

            {actionError && <div className="vl-admin-shipment-alert" role="alert">{actionError}</div>}

            <section className="vl-admin-shipment-action-bar">
              <div><strong>Review status</strong><p>{shipment.status === "Submitted" ? "This shipment is awaiting its initial Admin review." : shipment.status === "Under Review" ? "Review has started. The shipment is ready for the quotation workflow milestone." : "Review actions are controlled by the current shipment lifecycle state."}</p></div>
              {shipment.status === "Submitted" && <Button onClick={() => void startReview()} loading={startingReview}>Start shipment review</Button>}
              {shipment.status === "Under Review" && <StatusBadge label="In review" tone="warning" />}
            </section>

            <div className="vl-admin-shipment-detail-grid">
              <section className="vl-admin-shipment-card">
                <h2>Shipment endpoints</h2>
                <div className="vl-admin-shipment-two-col"><div><span>ORIGIN</span><strong>{endpointDescription(shipment.origin)}</strong></div><div><span>DESTINATION</span><strong>{endpointDescription(shipment.destination)}</strong></div></div>
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Sender and recipient</h2>
                <div className="vl-admin-shipment-two-col">
                  <div><span>SENDER</span><strong>{text(shipment.sender?.fullName)}</strong><p>{text(shipment.sender?.phone)}</p><p>{text(shipment.sender?.email)}</p></div>
                  <div><span>RECIPIENT</span><strong>{text(shipment.recipient?.fullName)}</strong><p>{text(shipment.recipient?.phone)}</p><p>{text(shipment.recipient?.email)}</p></div>
                </div>
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Parcel information</h2>
                {shipment.parcels?.length ? shipment.parcels.map((parcel, index) => {
                  const dimensions = parcel.dimensions && typeof parcel.dimensions === "object" ? parcel.dimensions as RecordValue : {};
                  return <article className="vl-admin-shipment-parcel" key={String(parcel.parcelId ?? index)}>
                    <strong>{text(parcel.description, `Parcel ${index + 1}`)}</strong>
                    <p>Quantity: {text(parcel.quantity, "1")} · Weight: {text(parcel.declaredWeight)} {text(parcel.weightUnit, "kg")}</p>
                    <p>Dimensions: {text(dimensions.length)} × {text(dimensions.width)} × {text(dimensions.height)} {text(dimensions.unit, "cm")}</p>
                    <p>Declared value: {money(parcel.declaredValueMinor, parcel.currency)}</p>
                    <p>Measurement review: {readable((parcel.measurementReview as RecordValue | undefined)?.status)}</p>
                  </article>;
                }) : <p className="vl-admin-shipment-muted">No parcel records were found.</p>}
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Quotation</h2>
                {shipment.quote ? <>
                  <div className="vl-admin-shipment-highlight">{money(shipment.quote.totalMinor, shipment.quote.currency)}</div>
                  <p>Revision {text(shipment.quote.revisionNumber)} · {text(shipment.quote.pricingVersion, "Pricing version unavailable")}</p>
                  <p>Valid until: {formatDate(shipment.quote.validUntil)}</p>
                  <p>Current revision: {text(shipment.quote.revisionId)}</p>
                  <p>Customer accepted: {shipment.acceptedQuoteRevisionId === shipment.quote.revisionId ? "Yes" : "No"}</p>
                </> : <p className="vl-admin-shipment-muted">No quotation has been issued for this shipment.</p>}
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Payment</h2>
                {shipment.payment ? <>
                  <StatusBadge label={readable(shipment.payment.status)} tone={statusTone(String(shipment.payment.status ?? ""))} />
                  <p>Provider: {text(shipment.payment.provider)}</p>
                  <p>Reference: {text(shipment.payment.providerReference)}</p>
                  <p>Amount: {money(shipment.payment.amountMinor, shipment.payment.currency)}</p>
                  <p>Verified: {formatDate(shipment.payment.verifiedAt)}</p>
                </> : <p className="vl-admin-shipment-muted">No payment attempt is linked to this shipment.</p>}
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Shipment documents</h2>
                {shipment.documents?.length ? shipment.documents.map((document, index) => <article className="vl-admin-shipment-document" key={String(document.documentId ?? index)}><FileText size={17} /><div><strong>{text(document.fileName, text(document.documentType, "Shipment document"))}</strong><p>{text(document.documentType)} · {formatDate(document.generatedAt)}</p><small>Access: {Array.isArray(document.access) ? document.access.join(", ") : "Restricted"}</small></div></article>) : <p className="vl-admin-shipment-muted">No shipment documents have been recorded.</p>}
              </section>
            </div>

            <section className="vl-admin-shipment-card vl-admin-shipment-timeline">
              <h2><Clock3 size={18} /> Shipment activity</h2>
              {shipment.events?.length ? <ol>{shipment.events.map((event, index) => <li key={String(event.eventId ?? index)}><span className="vl-admin-shipment-event-dot"><CheckCircle2 size={14} /></span><div><strong>{readable(event.eventType)}</strong><p>{text(event.summary)}</p><small>{formatDate(event.occurredAt)} · {text((event.actor as RecordValue | undefined)?.type)}: {text((event.actor as RecordValue | undefined)?.id)}</small></div></li>)}</ol> : <p className="vl-admin-shipment-muted">No shipment events have been recorded.</p>}
            </section>
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
