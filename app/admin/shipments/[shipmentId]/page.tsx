"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Circle, Clock3, FileText, RefreshCw } from "lucide-react";

import { auth } from "@/lib/firebase";
import { verifyAdminAccess } from "@/lib/admin-auth";
import { logoutAdmin } from "@/lib/auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { adminWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { PageHeader } from "@/components/design-system/PageHeader";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { CustomerIssuePanel } from "@/components/shipment/CustomerIssuePanel";

type RecordValue = Record<string, unknown>;
type ShipmentDetail = RecordValue & {
  shipmentId: string;
  shipmentReference?: string;
  status?: string;
  serviceType?: string;
  serviceCode?: string;
  serviceOptions?: RecordValue;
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
  paymentAttempts?: RecordValue[];
  customerId?: string;
  customer?: RecordValue;
  reviewFlags?: RecordValue[];
  reviewDecisions?: RecordValue[];
  roadRouteSnapshots?: RecordValue[];
  quotationPreflight?: {
    status: string;
    preparationAllowed: boolean;
    issuanceAllowed: boolean;
    issuanceNotice: string;
    blockers: string[];
    serviceType: string;
    serviceLevel: string | null;
    parcelCount: number;
    openReviewFlagCount: number;
    checks: Record<string, string>;
    pricing?: RecordValue;
    eligibility?: {
      status: string;
      outcome: string;
      reason: string;
      recordId: string | null;
      evidenceReferences: string[];
      conditions: string[];
      request: RecordValue | null;
    };
    explanation: string;
  };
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
  if (endpoint.type === "pudo") return [text(endpoint.locationName, "PUDO location"), text(endpoint.address, ""), text(endpoint.city, ""), text(endpoint.state, "")].filter(Boolean).join(" · ");
  const operational = typeof endpoint.operationalPudoLocationId === "string"
    ? `Collection PUDO: ${endpoint.operationalPudoLocationId}${typeof (endpoint.operationalPudoSelection as RecordValue | undefined)?.roundTripDistanceMeters === "number" ? ` · ${(((endpoint.operationalPudoSelection as RecordValue).roundTripDistanceMeters as number) / 1000).toFixed(2)} km return route` : ""}`
    : "";
  return [
    text(endpoint.addressDescription, ""),
    text(endpoint.city, ""),
    text(endpoint.state, ""),
    text(endpoint.country, ""),
    operational,
  ].filter(Boolean).join(" · ") || "Address endpoint";
}

function money(amountMinor: unknown, currency: unknown, decimalPlaces: unknown) {
  if (typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor)) return "—";
  const code = typeof currency === "string" ? currency : "Unknown currency";
  if (typeof decimalPlaces !== "number" || !Number.isSafeInteger(decimalPlaces) ||
      decimalPlaces < 0 || decimalPlaces > 100) {
    return `${code} ${amountMinor} minor units`;
  }
  try {
    return new Intl.NumberFormat("en-NG", {
      style: "currency", currency: code,
      minimumFractionDigits: decimalPlaces,
      maximumFractionDigits: decimalPlaces,
    }).format(amountMinor / (10 ** decimalPlaces));
  } catch {
    return `${code} ${amountMinor} minor units`;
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

function routeProviderLabel(value: unknown) {
  if (value === "openrouteservice_directions") return "OpenRouteService";
  if (value === "google_maps_routes_v2") return "Google Maps Routes";
  return "Road routing provider";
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
  const [savingReviewAction, setSavingReviewAction] = useState(false);
  const [flagCategory, setFlagCategory] = useState("missing_information");
  const [flagReason, setFlagReason] = useState("");
  const [reviewDecision, setReviewDecision] = useState("review_completed");
  const [reviewDecisionReason, setReviewDecisionReason] = useState("");
  const [flagResolution, setFlagResolution] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [calculatingRoadRoute, setCalculatingRoadRoute] = useState(false);
  const [roadRouteCalculation, setRoadRouteCalculation] = useState<RecordValue | null>(null);
  const [roadRouteError, setRoadRouteError] = useState("");
  const [preparingQuotation, setPreparingQuotation] = useState(false);
  const [quotationPreparationError, setQuotationPreparationError] = useState("");
  const [quotationPreparations, setQuotationPreparations] = useState<RecordValue[]>([]);
  const [issuingPreparationId, setIssuingPreparationId] = useState("");
  const [quoteIssuanceError, setQuoteIssuanceError] = useState("");
  const [savingMeasurementParcelId, setSavingMeasurementParcelId] = useState("");
  const [selectedPreparationStep, setSelectedPreparationStep] = useState<number | null>(null);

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
      setSelectedPreparationStep(null);
      const preparationResponse = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}/quotation-preparations`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const preparationData = await preparationResponse.json().catch(() => null);
      if (preparationResponse.ok && Array.isArray(preparationData?.preparations)) {
        setQuotationPreparations(preparationData.preparations as RecordValue[]);
      }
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

  async function calculateRoadRoute(pricingBasis: "estimate" | "final" = "estimate") {
    if (!admin) return;
    setCalculatingRoadRoute(true);
    setRoadRouteError("");
    setRoadRouteCalculation(null);
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}/road-route`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ pricingBasis }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to calculate the road route.");
      setRoadRouteCalculation(data as RecordValue);
      await loadShipment(admin, true);
    } catch (cause) {
      setRoadRouteError(cause instanceof Error ? cause.message : "Unable to calculate the road route.");
    } finally {
      setCalculatingRoadRoute(false);
    }
  }

  async function lockParcelMeasurements(parcelId: string, inspectionEventId: string) {
    if (!admin || !parcelId || !inspectionEventId) return;
    setSavingMeasurementParcelId(parcelId);
    setActionError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `lock-${parcelId}-${inspectionEventId}` },
        body: JSON.stringify({ action: "lock_parcel_measurements", parcelId, inspectionEventId }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to lock inspected measurements.");
      await loadShipment(admin, true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to lock inspected measurements.");
    } finally {
      setSavingMeasurementParcelId("");
    }
  }
  async function prepareQuotation() {
    if (!admin || !shipment || preparingQuotation) return;
    setPreparingQuotation(true);
    setQuotationPreparationError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}/quotation-preparations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to prepare this quotation.");
      await loadShipment(admin, true);
    } catch (cause) {
      setQuotationPreparationError(cause instanceof Error ? cause.message : "Unable to prepare this quotation.");
    } finally {
      setPreparingQuotation(false);
    }
  }

  async function issueCustomerQuote(preparationId: string) {
    if (!admin || !shipment || issuingPreparationId) return;
    setIssuingPreparationId(preparationId);
    setQuoteIssuanceError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}/quotes`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `issue-${preparationId}-${shipment.quote?.revisionId ?? "initial"}`,
        },
        body: JSON.stringify({ preparationId }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success) throw new Error(typeof data?.error === "string" ? data.error : "Unable to issue the customer quotation.");
      await loadShipment(admin, true);
    } catch (cause) {
      setQuoteIssuanceError(cause instanceof Error ? cause.message : "Unable to issue the customer quotation.");
    } finally {
      setIssuingPreparationId("");
    }
  }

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

  async function submitReviewAction(payload: Record<string, string>, keyPrefix: string) {
    if (!admin) return;
    setSavingReviewAction(true);
    setActionError("");
    try {
      const token = await admin.getIdToken();
      const response = await fetch(`/api/admin/shipments/${encodeURIComponent(shipmentId)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `${keyPrefix}-${shipmentId}-${crypto.randomUUID()}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Unable to save the review action.");
      await loadShipment(admin, true);
      return true;
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to save the review action.");
      return false;
    } finally {
      setSavingReviewAction(false);
    }
  }

  async function flagShipment() {
    if (flagReason.trim().length < 10) {
      setActionError("Please provide at least 10 characters explaining the issue.");
      return;
    }
    const saved = await submitReviewAction({ action: "flag_shipment", category: flagCategory, reason: flagReason.trim() }, "shipment-flag");
    if (saved) setFlagReason("");
  }

  async function recordReviewDecision() {
    if (reviewDecisionReason.trim().length < 10) {
      setActionError("Please provide at least 10 characters explaining the review decision.");
      return;
    }
    const saved = await submitReviewAction({ action: "record_review_decision", decision: reviewDecision, reason: reviewDecisionReason.trim() }, "shipment-review-decision");
    if (saved) setReviewDecisionReason("");
  }

  async function resolveFlag(flagId: string) {
    if (flagResolution.trim().length < 10) {
      setActionError("Please explain how the issue was resolved (at least 10 characters).");
      return;
    }
    const saved = await submitReviewAction({ action: "resolve_flag", flagId, resolution: flagResolution.trim() }, "shipment-flag-resolution");
    if (saved) setFlagResolution("");
  }

  if (checkingAuth) {
    return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Verifying administrator access" description="Confirming your Admin session and permissions." /></div></main>;
  }

  const allParcelsMeasured = Boolean(shipment?.parcels?.length) && shipment!.parcels!.every((parcel) => {
    const review = parcel.measurementReview && typeof parcel.measurementReview === "object" ? parcel.measurementReview as RecordValue : {};
    return review.status === "closed" && Boolean(review.lockedAt) && Boolean(parcel.intakeMeasurements);
  });
  const reviewComplete = shipment?.quotationPreflight?.checks.review === "passed";
  const eligibilityComplete = shipment?.quotationPreflight?.checks.eligibility === "passed";
  const latestRouteSnapshot = shipment?.roadRouteSnapshots?.[0];
  const latestRoutePricing = latestRouteSnapshot?.pricing && typeof latestRouteSnapshot.pricing === "object" ? latestRouteSnapshot.pricing as RecordValue : {};
  const routeComplete = latestRoutePricing.pricingBasis === "final";
  const preparationComplete = quotationPreparations.some((preparation) => {
    const moneyRecord = preparation.money && typeof preparation.money === "object" ? preparation.money as RecordValue : {};
    return preparation.status === "prepared_non_payable" && moneyRecord.conversionStatus === "ready_for_quote_issuance";
  });
  const quoteComplete = Boolean(shipment?.quote);
  const workflowSteps = [
    { id: 1, title: "Shipment overview", short: "Overview", description: "Confirm the customer request, endpoints and parcel details.", complete: true, detail: "Shipment information is available for review." },
    { id: 2, title: "Admin review", short: "Review", description: "Check the submission, record your decision and resolve any flags.", complete: Boolean(reviewComplete), detail: shipment?.status === "Submitted" ? "Start the review before proceeding." : "Resolve open review flags and record a completed review decision." },
    { id: 3, title: "Parcel measurements", short: "Measurements", description: "Compare declared details with the worker's inspection and lock actual measurements.", complete: allParcelsMeasured, detail: "Every parcel needs a passed pre-payment inspection with photo evidence and Admin-locked measurements." },
    { id: 4, title: "Operational eligibility", short: "Eligibility", description: "Check the DEC-047 result for this exact service and endpoint combination.", complete: Boolean(eligibilityComplete), detail: shipment?.quotationPreflight?.eligibility?.reason ?? "The current DEC-047 eligibility result is not available or has not passed." },
    { id: 5, title: "Route and pricing", short: "Route & pricing", description: "Calculate the provider-generated road route and customer charge.", complete: routeComplete, detail: "Save a final route/pricing snapshot using the locked parcel measurements. The latest saved snapshot must be final." },
    { id: 6, title: "Quotation preparation", short: "Preparation", description: "Create the immutable Admin-only, non-payable preparation record.", complete: preparationComplete, detail: "Prepare only after review, eligibility and final route/pricing prerequisites pass." },
    { id: 7, title: "Issue customer quotation", short: "Issue quote", description: "Review the payable amount and issue the 30-minute customer quotation.", complete: quoteComplete, detail: "A customer quotation has not yet been issued." },
  ];
  const firstIncompleteStep = workflowSteps.find((step) => !step.complete)?.id ?? 7;
  const activePreparationStep = selectedPreparationStep ?? firstIncompleteStep;
  const activeStepInfo = workflowSteps.find((step) => step.id === activePreparationStep) ?? workflowSteps[0];
  const completedStepCount = workflowSteps.filter((step) => step.complete).length;
  const goToPreparationStep = (step: number) => setSelectedPreparationStep(Math.min(7, Math.max(1, step)));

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

            <section className="vl-admin-preparation-wizard" aria-label="Shipment preparation progress">
              <div className="vl-admin-preparation-wizard-heading">
                <div><span className="vl-admin-section-label">ADMIN WORKSPACE</span><h2>Prepare this shipment</h2><p>Work through each stage. Progress is calculated from the shipment's saved records.</p></div>
                <div className="vl-admin-preparation-progress-count"><strong>{completedStepCount}/7</strong><span>steps complete</span></div>
              </div>
              <div className="vl-admin-preparation-progress-track" role="progressbar" aria-label="Preparation progress" aria-valuemin={0} aria-valuemax={7} aria-valuenow={completedStepCount}><span style={{ width: `${(completedStepCount / 7) * 100}%` }} /></div>
              <nav className="vl-admin-preparation-stepper" aria-label="Preparation steps">
                {workflowSteps.map((step) => <button key={step.id} type="button" className={`vl-admin-preparation-stepper-item ${activePreparationStep === step.id ? "is-active" : ""} ${step.complete ? "is-complete" : ""}`} onClick={() => goToPreparationStep(step.id)} aria-current={activePreparationStep === step.id ? "step" : undefined}>
                  <span className="vl-admin-preparation-stepper-icon">{step.complete ? <CheckCircle2 size={17} /> : <Circle size={17} />}</span><span className="vl-admin-preparation-stepper-copy"><strong>{step.short}</strong><small>{step.complete ? "Completed" : `Step ${step.id}`}</small></span>
                </button>)}
              </nav>
              <div className="vl-admin-preparation-active-heading"><div><span>STEP {activeStepInfo.id} OF 7</span><h3>{activeStepInfo.title}</h3><p>{activeStepInfo.description}</p></div><StatusBadge label={activeStepInfo.complete ? "Completed" : "In progress"} tone={activeStepInfo.complete ? "success" : "warning"} /></div>
              <div className="vl-admin-preparation-step-content">
                {activePreparationStep === 1 && <section className="vl-admin-shipment-card">
                  <h2>Shipment at a glance</h2>
                  <div className="vl-admin-shipment-two-col">
                    <div><span>CUSTOMER</span><strong>{text(shipment.customer?.displayName, "Customer profile unavailable")}</strong><p>{text(shipment.customer?.email)}</p></div>
                    <div><span>SERVICE</span><strong>{SERVICE_LABELS[String(shipment.serviceType)] ?? readable(shipment.serviceType)}</strong><p>{readable(shipment.serviceCode)}</p></div>
                    <div><span>ORIGIN</span><strong>{endpointDescription(shipment.origin)}</strong></div>
                    <div><span>DESTINATION</span><strong>{endpointDescription(shipment.destination)}</strong></div>
                    <div><span>SENDER</span><strong>{text(shipment.sender?.fullName)}</strong><p>{text(shipment.sender?.phone)} · {text(shipment.sender?.email)}</p></div>
                    <div><span>RECIPIENT</span><strong>{text(shipment.recipient?.fullName)}</strong><p>{text(shipment.recipient?.phone)} · {text(shipment.recipient?.email)}</p></div>
                    <div><span>PARCELS</span><strong>{shipment.parcels?.length ?? 0} parcel(s)</strong><p>{(shipment.parcels ?? []).map((parcel) => text(parcel.description, "Parcel")).join(", ")}</p></div>
                    <div><span>SUBMITTED</span><strong>{formatDate(shipment.submittedAt)}</strong></div>
                  </div>
                </section>}
                {activePreparationStep === 2 && <>
            <section className="vl-admin-shipment-action-bar">
              <div><strong>Review status</strong><p>{shipment.status === "Submitted" ? "This shipment is awaiting its initial Admin review." : shipment.status === "Under Review" ? "Review is in progress. Completing review does not establish service eligibility; separate DEC-047 eligibility and staging transport-pricing checks must pass before a quotation can be issued." : "Review actions are controlled by the current shipment lifecycle state."}</p></div>
              {shipment.status === "Submitted" && <Button onClick={() => void startReview()} loading={startingReview}>Start shipment review</Button>}
              {shipment.status === "Under Review" && <StatusBadge label="In review" tone="warning" />}
            </section>

            {shipment.status === "Under Review" && <section className="vl-admin-shipment-card">
              <h2>Record review activity</h2>
              <div className="vl-admin-review-forms">
                <form onSubmit={(event) => { event.preventDefault(); void flagShipment(); }}>
                  <h3>Flag an issue</h3>
                  <label>Issue category<select value={flagCategory} onChange={(event) => setFlagCategory(event.target.value)}><option value="missing_information">Missing information</option><option value="inconsistent_information">Inconsistent information</option><option value="document_problem">Document problem</option><option value="operational_concern">Operational concern</option><option value="other">Other</option></select></label>
                  <label>Reason<textarea value={flagReason} onChange={(event) => setFlagReason(event.target.value)} minLength={10} maxLength={1000} required placeholder="Describe the specific issue and what needs attention." /></label>
                  <Button type="submit" loading={savingReviewAction}>Record issue flag</Button>
                </form>
                <form onSubmit={(event) => { event.preventDefault(); void recordReviewDecision(); }}>
                  <h3>Record review decision</h3>
                  <label>Decision<select value={reviewDecision} onChange={(event) => setReviewDecision(event.target.value)}><option value="review_completed">Review completed</option><option value="information_requested">Further information required</option></select></label>
                  <label>Rationale<textarea value={reviewDecisionReason} onChange={(event) => setReviewDecisionReason(event.target.value)} minLength={10} maxLength={1000} required placeholder="Record what was checked and why this decision was made." /></label>
                  <Button type="submit" loading={savingReviewAction}>Save review decision</Button>
                </form>
              </div>
              <p className="vl-admin-shipment-muted">These records document the Admin review only. They do not approve transportation, establish service eligibility, issue a quotation or record physical custody.</p>
            </section>}

            {admin && shipment.status === "Under Review" && <CustomerIssuePanel shipmentId={shipmentId} user={admin} mode="admin" />}

            <section className="vl-admin-shipment-card">
              <h2>Review flags</h2>
              {shipment.reviewFlags?.length ? shipment.reviewFlags.map((flag) => <article className="vl-admin-shipment-parcel" key={String(flag.flagId)}>
                <strong>{readable(flag.category)} · {flag.resolution ? "Resolved" : "Open"}</strong>
                <p>{text(flag.reason)}</p>
                <p>Raised by {text((flag.createdBy as RecordValue | undefined)?.id)} · {formatDate(flag.createdAt)}</p>
                {flag.resolution ? <p>Resolution: {text((flag.resolution as RecordValue).resolution)} · {formatDate((flag.resolution as RecordValue).createdAt)}</p> : shipment.status === "Under Review" ? <form onSubmit={(event) => { event.preventDefault(); void resolveFlag(String(flag.flagId)); }}>
                  <label>Resolution<textarea value={flagResolution} onChange={(event) => setFlagResolution(event.target.value)} minLength={10} maxLength={1000} required placeholder="Explain how this issue was addressed." /></label>
                  <Button type="submit" variant="secondary" size="sm" loading={savingReviewAction}>Resolve flag</Button>
                </form> : null}
              </article>) : <p className="vl-admin-shipment-muted">No review issues have been flagged.</p>}
            </section>

            <section className="vl-admin-shipment-card">
              <h2>Review decisions</h2>
              {shipment.reviewDecisions?.length ? shipment.reviewDecisions.map((decision) => <article className="vl-admin-shipment-parcel" key={String(decision.decisionId)}>
                <strong>{readable(decision.decision)}</strong><p>{text(decision.reason)}</p><small>{text((decision.createdBy as RecordValue | undefined)?.id)} · {formatDate(decision.createdAt)}</small>
              </article>) : <p className="vl-admin-shipment-muted">No review decisions have been recorded.</p>}
            </section>
                </>}
                {activePreparationStep === 3 && <section className="vl-admin-shipment-card">
                <h2>Parcel information</h2>
                {shipment.parcels?.length ? shipment.parcels.map((parcel, index) => {
                  const dimensions = parcel.dimensions && typeof parcel.dimensions === "object" ? parcel.dimensions as RecordValue : {};
                  const review = parcel.measurementReview && typeof parcel.measurementReview === "object" ? parcel.measurementReview as RecordValue : {};
                  const inspection = (shipment.events ?? []).filter((event) => event.eventType === "inspection_recorded" && event.inspectionPhase !== "physical_intake" && event.parcelId === parcel.parcelId).sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")))[0];
                  const inspectionMeasurements = inspection?.measurements && typeof inspection.measurements === "object" ? inspection.measurements as RecordValue : {};
                  const inspectionPhotos = Array.isArray(inspection?.photoEvidenceIds) ? inspection.photoEvidenceIds as string[] : [];
                  const intakeInspection = (shipment.events ?? []).filter((event) => event.eventType === "inspection_recorded" && event.inspectionPhase === "physical_intake" && event.parcelId === parcel.parcelId).sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")))[0];
                  const intakeMeasurements = intakeInspection?.measurements && typeof intakeInspection.measurements === "object" ? intakeInspection.measurements as RecordValue : {};
                  const intakePhotos = Array.isArray(intakeInspection?.photoEvidenceIds) ? intakeInspection.photoEvidenceIds as string[] : [];
                  const intakeDecision = (shipment.events ?? []).filter((event) => ["intake_accepted", "intake_held", "intake_refused", "intake_resolution_recorded"].includes(String(event.eventType)) && event.parcelId === parcel.parcelId).sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")))[0];
                  const destinationInspection = (shipment.events ?? []).filter((event) => event.eventType === "destination_inspection_recorded" && event.parcelId === parcel.parcelId).sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")))[0];
                  const destinationMeasurements = destinationInspection?.measurements && typeof destinationInspection.measurements === "object" ? destinationInspection.measurements as RecordValue : {};
                  const destinationPhotos = Array.isArray(destinationInspection?.photoEvidenceIds) ? destinationInspection.photoEvidenceIds as string[] : [];
                  const isLocked = review.status === "closed" && Boolean(review.lockedAt);
                  return <article className="vl-admin-shipment-parcel" key={String(parcel.parcelId ?? index)}>
                    <strong>{text(parcel.description, `Parcel ${index + 1}`)}</strong>
                    <p>Quantity: {text(parcel.quantity, "1")} · Declared weight: {text(parcel.declaredWeight)} {text(parcel.weightUnit, "kg")}</p>
                    <p>Declared dimensions: {text(dimensions.length)} × {text(dimensions.width)} × {text(dimensions.height)} {text(dimensions.unit, "cm")}</p>
                    <p>Declared value: {money(parcel.declaredValueMinor, parcel.currency, null)}</p>
                    <p>Measurement review: {isLocked ? "Locked by Admin" : "Awaiting Admin review"}</p>
                    {inspection ? <>
                      <strong>Pre-payment measurement inspection</strong>
                      <p>Inspected: {formatDate(inspection.occurredAt)} · Worker: {text(inspection.performedByWorkerName)} · Result: {readable(inspection.inspectionResult)}</p>
                      <p>Actual weight: {text(inspectionMeasurements.weight)} {text(inspectionMeasurements.weightUnit, "kg")} · Actual dimensions: {text(inspectionMeasurements.length)} × {text(inspectionMeasurements.width)} × {text(inspectionMeasurements.height)} {text(inspectionMeasurements.dimensionUnit, "cm")}</p>
                      <p>Physical condition: {readable(inspection.condition)} · Packaging: {readable(inspection.packagingCondition)}</p>
                      <p>Photographic evidence: {inspectionPhotos.length} attached {inspectionPhotos.length ? `(${inspectionPhotos.join(", ")})` : ""}</p>
                      {!isLocked ? <Button type="button" size="sm" onClick={() => void lockParcelMeasurements(String(parcel.parcelId ?? ""), String(inspection.eventId ?? ""))} loading={savingMeasurementParcelId === String(parcel.parcelId ?? "")} disabled={savingMeasurementParcelId !== "" || inspection.inspectionResult !== "passed" || !inspection.eventId || inspectionPhotos.length === 0}>Review and lock inspected measurements</Button> : <p>Locked: {formatDate(String(review.lockedAt))}</p>}
                    </> : <p className="vl-admin-shipment-muted">No pre-payment measurement inspection has been recorded for this parcel yet.</p>}
                    {intakeInspection ? <div className="mt-3 border-t pt-3"><strong>Physical intake inspection</strong><p>Inspected: {formatDate(intakeInspection.occurredAt)} · Worker: {text(intakeInspection.performedByWorkerName)} · Result: {readable(intakeInspection.inspectionResult)}</p><p>Actual weight: {text(intakeMeasurements.weight)} {text(intakeMeasurements.weightUnit, "kg")} · Dimensions: {text(intakeMeasurements.length)} × {text(intakeMeasurements.width)} × {text(intakeMeasurements.height)} {text(intakeMeasurements.dimensionUnit, "cm")}</p><p>Physical condition: {readable(intakeInspection.condition)} · Packaging: {readable(intakeInspection.packagingCondition)}</p><p>Contents match: {intakeInspection.contentsMatch === true ? "Yes" : "No"} · Visible damage: {intakeInspection.visibleDamage === true ? "Yes" : "No"}</p>{typeof intakeInspection.discrepancy === "string" && intakeInspection.discrepancy.trim() ? <p>Discrepancy: {text(intakeInspection.discrepancy)}</p> : null}<p>Photographs: {intakePhotos.length} attached {intakePhotos.length ? `(${intakePhotos.join(", ")})` : ""}</p></div> : <p className="vl-admin-shipment-muted">No post-payment physical intake inspection has been recorded.</p>}
                    {intakeDecision && <p className="mt-2">Latest intake decision: <strong>{readable(intakeDecision.intakeOutcome)}</strong> · {formatDate(intakeDecision.occurredAt)} · {text(intakeDecision.performedByWorkerName)}{intakeDecision.reason ? ` · ${text(intakeDecision.reason)}` : ""}</p>}
                    {destinationInspection ? <div className="mt-3 border-t pt-3"><strong>Destination PUDO inspection</strong><p>Inspected: {formatDate(destinationInspection.occurredAt)} · Worker: {text(destinationInspection.performedByWorkerName)} · Result: {readable(destinationInspection.inspectionResult)}</p><p>Actual weight: {text(destinationMeasurements.weight)} {text(destinationMeasurements.weightUnit, "kg")} · Dimensions: {text(destinationMeasurements.length)} × {text(destinationMeasurements.width)} × {text(destinationMeasurements.height)} {text(destinationMeasurements.dimensionUnit, "cm")}</p><p>Condition: {readable(destinationInspection.condition)} · Packaging: {readable(destinationInspection.packagingCondition)}</p><p>Contents match: {destinationInspection.contentsMatch === true ? "Yes" : "No"} · Visible damage: {destinationInspection.visibleDamage === true ? "Yes" : "No"}</p>{typeof destinationInspection.discrepancy === "string" && destinationInspection.discrepancy.trim() ? <p>Discrepancy: {text(destinationInspection.discrepancy)}</p> : null}<p>Photographs: {destinationPhotos.length} attached {destinationPhotos.length ? `(${destinationPhotos.join(", ")})` : ""}</p></div> : null}
                  </article>;
                }) : <p className="vl-admin-shipment-muted">No parcel records were found.</p>}
              </section>}

            {activePreparationStep >= 4 && <section className="vl-admin-shipment-card">
              <h2>Quotation readiness</h2>
              <StatusBadge
                label={shipment.quotationPreflight?.preparationAllowed ? "Non-payable preparation ready" : "Preparation blocked"}
                tone={shipment.quotationPreflight?.preparationAllowed ? "success" : "warning"}
              />
              <p className="vl-admin-shipment-muted">
                {shipment.quotationPreflight?.explanation ?? "The read-only quotation preflight is unavailable."}
              </p>
              {shipment.quotationPreflight?.issuanceNotice ? <p className="vl-admin-shipment-muted">{shipment.quotationPreflight.issuanceNotice}</p> : null}
              <div className="vl-admin-shipment-two-col">
                <div><span>SHIPMENT SERVICE</span><strong>{readable(shipment.quotationPreflight?.serviceType ?? shipment.serviceType)}</strong></div>
                <div><span>REQUESTED SERVICE LEVEL</span><strong>{readable(shipment.serviceCode ?? shipment.quotationPreflight?.serviceLevel ?? "not recorded")}</strong></div>
                <div><span>PARCEL COUNT</span><strong>{text(shipment.quotationPreflight?.parcelCount, "—")}</strong></div>
                <div><span>OPEN REVIEW FLAGS</span><strong>{text(shipment.quotationPreflight?.openReviewFlagCount, "—")}</strong></div>
                <div><span>DEC-047 ELIGIBILITY</span><strong>{readable(shipment.quotationPreflight?.eligibility?.outcome ?? "not evaluated")}</strong></div>
              </div>
              {activePreparationStep === 5 && <div className="vl-admin-shipment-parcel">
                <strong>Road distance and transport charge</strong>
                <p>Uses confirmed endpoint coordinates and provider-generated driving routes. Address endpoints are mapped to operational PUDOs; optional local collection and delivery legs are recorded separately from the intercity PUDO-to-PUDO road distance.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => void calculateRoadRoute("estimate")} loading={calculatingRoadRoute} disabled={!((shipment.origin?.type === "pudo" || shipment.origin?.operationalPudoLocationId) && (shipment.destination?.type === "pudo" || shipment.destination?.operationalPudoLocationId))}>Calculate estimate</Button>
                  <Button type="button" size="sm" onClick={() => void calculateRoadRoute("final")} loading={calculatingRoadRoute} disabled={!shipment.parcels?.length || !shipment.parcels.every(parcel => (parcel.measurementReview as RecordValue | undefined)?.status === "closed" && Boolean(parcel.intakeMeasurements)) || !((shipment.origin?.type === "pudo" || shipment.origin?.operationalPudoLocationId) && (shipment.destination?.type === "pudo" || shipment.destination?.operationalPudoLocationId))}>Calculate final charge from inspected measurements</Button>
                </div>
                {roadRouteError ? <p role="alert">{roadRouteError}</p> : null}
                {roadRouteCalculation?.charge && typeof roadRouteCalculation.charge === "object" ? <>
                  <p>{routeProviderLabel(((roadRouteCalculation.snapshot as RecordValue | undefined)?.route as RecordValue | undefined)?.provider)} full operational route distance: {text((roadRouteCalculation.charge as RecordValue).roadDistanceKm)} km</p>
                  <p>Inter-PUDO transport distance charged by VeriLyft: {text((roadRouteCalculation.charge as RecordValue).transportDistanceKm)} km</p>
                  <p className="vl-admin-shipment-muted">Base origin and destination fees and all selected local PUDO services are partner-managed. Address collection/delivery fees follow the endpoint service. Provider handover options were selected by the customer before quotation; only the selected dispatch or station-collection fees are included. The intercity transport tariff is separate.</p>
                  <p>Intercity transport: ₦{text((roadRouteCalculation.charge as RecordValue).centralTransportTotal)} · Base origin PUDO fee: ₦{text((roadRouteCalculation.charge as RecordValue).originCollectionFee)} · Base destination PUDO fee: ₦{text((roadRouteCalculation.charge as RecordValue).destinationReceivingFee)}</p>
                  <p>Selected origin address collection: ₦{text((roadRouteCalculation.charge as RecordValue).originAddressCollectionFee)} · Selected origin PUDO dispatch: ₦{text((roadRouteCalculation.charge as RecordValue).originDispatchFee)}</p>
                  <p>Selected destination provider-station collection: ₦{text((roadRouteCalculation.charge as RecordValue).destinationProviderCollectionFee)} · Selected destination address delivery: ₦{text((roadRouteCalculation.charge as RecordValue).destinationAddressDeliveryFee)}</p>
                  <p>Customer-selected provider handling: {text(shipment.serviceOptions?.originProviderHandover, "provider_pickup")} at origin · {text(shipment.serviceOptions?.destinationProviderHandover, "provider_delivery")} at destination.</p>
                  <p>Subtotal: ₦{text((roadRouteCalculation.charge as RecordValue).subtotal)} · 10% uplift: ₦{text((roadRouteCalculation.charge as RecordValue).upliftAmount)}</p>
                  <p>Pricing basis: {readable((roadRouteCalculation.charge as RecordValue).pricingBasis)}</p>
                  <p>Default rate: ₦{text((roadRouteCalculation.charge as RecordValue).baseRatePerKm)} per km</p>
                  {Array.isArray((roadRouteCalculation.charge as RecordValue).parcelCharges) && ((roadRouteCalculation.charge as RecordValue).parcelCharges as RecordValue[]).map((parcelCharge, index) => <p key={String(parcelCharge.parcelId ?? index)}>
                    Parcel {index + 1} · {readable(parcelCharge.packageType)} · Rate: ₦{text(parcelCharge.ratePerKm, text(parcelCharge.ratePerKgPerKm))} · Chargeable weight: {text(parcelCharge.chargeableWeightKg, "not applicable")} kg · Amount: ₦{text(parcelCharge.amount)} · {readable(parcelCharge.measurementBasis)}
                  </p>)}
                  <strong>Calculated customer transport total: ₦{text((roadRouteCalculation.charge as RecordValue).total)}</strong>
                  <small>Route snapshot: {text(roadRouteCalculation.snapshotId)} · Pricing version: {text(((roadRouteCalculation.snapshot as RecordValue | undefined)?.pricing as RecordValue | undefined)?.configurationVersionId)}</small>
                  <p className="vl-admin-shipment-muted">{text(roadRouteCalculation.note)}</p>
                </> : null}
                {shipment.roadRouteSnapshots?.length ? <div className="mt-3">
                  <strong>Saved route calculations</strong>
                  {shipment.roadRouteSnapshots.map((snapshot, index) => {
                    const route = snapshot.route && typeof snapshot.route === "object" ? snapshot.route as RecordValue : {};
                    const pricing = snapshot.pricing && typeof snapshot.pricing === "object" ? snapshot.pricing as RecordValue : {};
                    return <p key={String(snapshot.snapshotId ?? index)}>
                      {routeProviderLabel(route.provider)} · Full route: {typeof route.distanceMeters === "number" ? `${(route.distanceMeters / 1000).toFixed(2)} km` : "Distance unavailable"} · Inter-PUDO charged: {text(pricing.transportDistanceKm)} km · Charge preview: {text(pricing.total)} · {formatDate(String(snapshot.recordedAt ?? ""))}
                      <small>Immutable GeoMap pricing snapshot: roadRouteSnapshots/{text(snapshot.snapshotId)}. This is pricing provenance only, not DEC-047 approval.</small>
                    </p>;
                  })}
                </div> : null}
              </div>}
              {activePreparationStep === 4 && (shipment.quotationPreflight?.eligibility ? <div className="vl-admin-shipment-parcel">
                <strong>Eligibility assessment</strong>
                {shipment.quotationPreflight.eligibility.request ? <p>
                  Checked combination: {readable(text(shipment.quotationPreflight.eligibility.request.serviceCode))} ·
                  Origin: {readable(text(shipment.quotationPreflight.eligibility.request.originType))}
                  {typeof shipment.quotationPreflight.eligibility.request.originPudoLocationId === "string" ? ` (${shipment.quotationPreflight.eligibility.request.originPudoLocationId})` : ""} ·
                  Destination: {readable(text(shipment.quotationPreflight.eligibility.request.destinationType))}
                  {typeof shipment.quotationPreflight.eligibility.request.destinationPudoLocationId === "string" ? ` (${shipment.quotationPreflight.eligibility.request.destinationPudoLocationId})` : ""}
                </p> : null}
                <p>{text(shipment.quotationPreflight.eligibility.reason)}</p>
                {shipment.quotationPreflight.eligibility.recordId ? <small>Decision record: {shipment.quotationPreflight.eligibility.recordId}</small> : null}
                {shipment.quotationPreflight.eligibility.evidenceReferences.length ? <p>Decision evidence: {shipment.quotationPreflight.eligibility.evidenceReferences.join(", ")}</p> : <p>No current decision evidence references were returned.</p>}
                {shipment.quotationPreflight.eligibility.conditions.length ? <p>Outstanding conditions: {shipment.quotationPreflight.eligibility.conditions.join(", ")}</p> : null}
              </div> : <div className="vl-admin-shipment-parcel"><strong>Eligibility assessment</strong><p>The current DEC-047 assessment is not available yet. Review the shipment and refresh this page to retrieve the latest eligibility result.</p></div>)}
              {activePreparationStep === 6 && <div className="vl-admin-shipment-parcel">
                <strong>Quotation preparation</strong>
                <p>This creates an immutable Admin-only preparation record from the current DEC-047 decision, completed shipment review, exact provider-generated road-route snapshot and published transport-pricing version. It is not a customer quote and cannot be accepted or paid.</p>
                <Button type="button" size="sm" onClick={() => void prepareQuotation()} loading={preparingQuotation}
                  disabled={!["Under Review", "Quoted"].includes(String(shipment.status)) || shipment.quotationPreflight?.checks.review !== "passed" || shipment.quotationPreflight?.checks.eligibility !== "passed" || latestRoutePricing.pricingBasis !== "final"}>
                  Prepare non-payable quotation
                </Button>
                {quotationPreparationError ? <p role="alert">{quotationPreparationError}</p> : null}
                {quoteIssuanceError ? <p role="alert">{quoteIssuanceError}</p> : null}
                {quotationPreparations.map((preparation, index) => {
                  const transport = preparation.transport && typeof preparation.transport === "object" ? preparation.transport as RecordValue : {};
                  const moneyRecord = preparation.money && typeof preparation.money === "object" ? preparation.money as RecordValue : {};
                  return <article className="mt-3 rounded-lg border p-3" key={String(preparation.preparationId ?? index)}>
                    <strong>{readable(preparation.status)} · {formatDate(preparation.createdAt)}</strong>
                    <p>Routing provider: <strong>{routeProviderLabel(transport.routeProvider)}</strong></p>
                    <p>Road distance: {text(transport.routeDistanceKm)} km</p>
                    <p>Transport charge calculation: {text(transport.total)}</p>
                    <p>Pricing profile: {text(transport.pricingProfileName)} · Version: {text(transport.pricingConfigurationVersionId)}</p>
                    <p>Payable calculation: {money(moneyRecord.totalMinor, moneyRecord.currency, moneyRecord.decimalPlaces)} · {readable(moneyRecord.conversionStatus)}</p>
                    {Array.isArray(preparation.blockers) && preparation.blockers.length > 0 ? <><strong>Preparation notes</strong><ul>{(preparation.blockers as string[]).map((blocker, blockerIndex) => <li key={blockerIndex}>{blocker}</li>)}</ul></> : null}
                    <small>Preparation ID: {text(preparation.preparationId)}</small>

                  </article>;
                })}
              </div>}
              {activePreparationStep === 7 && <div className="vl-admin-shipment-parcel">
                <strong>Issue customer quotation</strong>
                <p>Review the immutable preparation snapshot and issue the payable customer quotation. Once issued, the customer has 30 minutes to accept and pay.</p>
                {!quotationPreparations.length && !shipment.quote ? <p className="vl-admin-shipment-muted">No quotation preparation is available yet. Complete the previous step first.</p> : null}
                {quotationPreparations.map((preparation, index) => {
                  const moneyRecord = preparation.money && typeof preparation.money === "object" ? preparation.money as RecordValue : {};
                  const readyToIssue = moneyRecord.conversionStatus === "ready_for_quote_issuance";
                  return <article className="mt-3 rounded-lg border p-3" key={String(preparation.preparationId ?? index)}>
                    <strong>{readable(preparation.status)} · {formatDate(preparation.createdAt)}</strong>
                    <p>Payable amount: <strong>{money(moneyRecord.totalMinor, moneyRecord.currency, moneyRecord.decimalPlaces)}</strong></p>
                    <p>Preparation ID: {text(preparation.preparationId)}</p>
                    {readyToIssue ? <Button type="button" size="sm" onClick={() => void issueCustomerQuote(String(preparation.preparationId))} loading={issuingPreparationId === String(preparation.preparationId)} disabled={!preparation.preparationId || shipment.status === "Awaiting Payment" || shipment.status === "Confirmed" || shipment.quotationPreflight?.checks?.eligibility !== "passed" || shipment.quotationPreflight?.checks?.review !== "passed"}>Issue customer quotation · 30 minutes</Button> : <p className="vl-admin-shipment-muted">This preparation uses estimate pricing. Complete and lock final parcel measurements, then prepare the quotation again before issuing.</p>}
                  </article>;
                })}
                {quoteIssuanceError ? <p role="alert">{quoteIssuanceError}</p> : null}
                {shipment.quote ? <p className="vl-admin-shipment-highlight">{money(shipment.quote.totalMinor, shipment.quote.currency, ((shipment.quote.authoritySnapshot as RecordValue | undefined)?.money as RecordValue | undefined)?.decimalPlaces)}</p> : null}
              </div>}
              {activePreparationStep === 7 && <div className="vl-admin-shipment-parcel">
                <strong>Payable quotation status</strong>
                <p>The customer total is (central parcel transport + origin PUDO collection fee + destination PUDO receiving fee) × 1.10. Central transport uses the active named Admin pricing profile and the exact provider-generated inter-PUDO road leg. Each PUDO partner owns its separately versioned service fees; route snapshots preserve the exact fee versions and amounts used.</p>
                <p>Staging money policy: NGN, 2 decimal places, half-up on the final combined customer total, then 100 kobo per naira. Customer quotations are valid for 30 minutes. If the customer negotiates via chat, Admin must issue a new revision after agreement; chat alone does not change the payable amount or extend the current revision. No legacy DEC-048 allocation or separate Finance approval is used here.</p>
              </div>
              {shipment.quotationPreflight?.blockers?.length ? <>
                <h3>Outstanding prerequisites</h3>
                <ul>{shipment.quotationPreflight.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul>
              </> : <p className="vl-admin-shipment-muted">No preflight blockers were reported.</p>}
              <p className="vl-admin-shipment-muted">The service level above is the customer’s request only. DEC-047 is read against this exact service and endpoint combination; this page does not create or approve an eligibility decision. Pricing approval and quote authorisation remain separate.</p>
              </div>}
              </section>}
              <div className="vl-admin-preparation-wizard-footer">
                <Button type="button" variant="secondary" leadingIcon={<ChevronLeft size={16} />} onClick={() => goToPreparationStep(activePreparationStep - 1)} disabled={activePreparationStep === 1}>Previous step</Button>
                <span>{activeStepInfo.complete ? "This step is complete." : activeStepInfo.detail}</span>
                <Button type="button" trailingIcon={<ChevronRight size={16} />} onClick={() => goToPreparationStep(activePreparationStep + 1)} disabled={activePreparationStep === 7}>Next step</Button>
              </div>
              </div>
            </section>

            <div className="vl-admin-shipment-detail-grid">
              <section className="vl-admin-shipment-card">
                <h2>Customer information</h2>
                <strong>{text(shipment.customer?.displayName, "Customer profile unavailable")}</strong>
                <p>Email: {text(shipment.customer?.email)}</p>
                <p>Phone: {text(shipment.customer?.phone)}</p>
                <p>Customer account ID: {text(shipment.customerId)}</p>
                <p>Submission channel: {readable(shipment.createdVia)}</p>
              </section>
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
                <h2>Quotation</h2>
                {shipment.quote ? <>
                  <div className="vl-admin-shipment-highlight">{money(shipment.quote.totalMinor, shipment.quote.currency, ((shipment.quote.authoritySnapshot as RecordValue | undefined)?.money as RecordValue | undefined)?.decimalPlaces)}</div>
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
                  <p>Provider status: {text(shipment.payment.providerStatus)}</p>
                  <p>Reference: {text(shipment.payment.providerReference)}</p>
                  <p>Paystack transaction ID: {text(shipment.payment.providerTransactionId)}</p>
                  <p>Amount: {money(shipment.payment.amountMinor, shipment.payment.currency, ((shipment.quote?.authoritySnapshot as RecordValue | undefined)?.money as RecordValue | undefined)?.decimalPlaces)}</p>
                  <p>Attempt created: {formatDate(shipment.payment.createdAt)}</p>
                  <p>Verified: {formatDate(shipment.payment.verifiedAt)}</p>
                  {shipment.payment.failedAt && <p>Failed: {formatDate(shipment.payment.failedAt)}</p>}
                  {shipment.payment.abandonedAt && <p>Abandoned: {formatDate(shipment.payment.abandonedAt)}</p>}
                  {shipment.payment.expiredAt && <p>Expired: {formatDate(shipment.payment.expiredAt)}</p>}
                </> : <p className="vl-admin-shipment-muted">No payment attempt is linked to this shipment.</p>}
                {(shipment.paymentAttempts ?? []).filter(attempt => attempt.paymentId !== shipment.payment?.paymentId).length > 0 && <div className="mt-4 border-t pt-4">
                  <h3 className="mb-2 font-semibold">Previous payment attempts</h3>
                  {(shipment.paymentAttempts ?? []).filter(attempt => attempt.paymentId !== shipment.payment?.paymentId).map(attempt => <article className="mb-3 rounded-lg border p-3" key={String(attempt.paymentId)}>
                    <StatusBadge label={readable(attempt.status)} tone={statusTone(String(attempt.status ?? ""))} />
                    <p>Reference: {text(attempt.providerReference)}</p>
                    <p>Provider transaction ID: {text(attempt.providerTransactionId)}</p>
                    <p>Amount: {money(attempt.amountMinor, attempt.currency, ((shipment.quote?.authoritySnapshot as RecordValue | undefined)?.money as RecordValue | undefined)?.decimalPlaces)}</p>
                    <p>Created: {formatDate(attempt.createdAt)} · Verified: {formatDate(attempt.verifiedAt)}</p>
                    {typeof attempt.failedAt === "string" && <p>Failed: {formatDate(attempt.failedAt)}</p>}
                    {typeof attempt.abandonedAt === "string" && <p>Abandoned: {formatDate(attempt.abandonedAt)}</p>}
                    {typeof attempt.expiredAt === "string" && <p>Expired: {formatDate(attempt.expiredAt)}</p>}
                  </article>)}
                </div>}
              </section>

              <section className="vl-admin-shipment-card">
                <h2>Shipment documents</h2>
                {shipment.documents?.length ? shipment.documents.map((document, index) => {
                  const candidateUrl = text(document.downloadUrl, text(document.accessUrl, text(document.url, "")));
                  let accessUrl = "";
                  try { const parsed = new URL(candidateUrl); if (parsed.protocol === "https:") accessUrl = parsed.toString(); } catch { /* metadata-only document */ }
                  return <article className="vl-admin-shipment-document" key={String(document.documentId ?? index)}><FileText size={17} /><div><strong>{text(document.fileName, text(document.documentType, "Shipment document"))}</strong><p>{text(document.documentType)} · {formatDate(document.generatedAt)}</p><small>Access: {Array.isArray(document.access) ? document.access.join(", ") : "Restricted"}</small>{accessUrl ? <p><a href={accessUrl} target="_blank" rel="noopener noreferrer">Open document</a></p> : <small>Document reference only; no approved access link is recorded.</small>}</div></article>;
                }) : <p className="vl-admin-shipment-muted">No shipment documents have been recorded.</p>}
              </section>
            </div>

            <section className="vl-admin-shipment-card vl-admin-shipment-timeline">
              <h2><Clock3 size={18} /> Shipment activity</h2>
              {shipment.events?.length ? <ol>{shipment.events.map((event, index) => <li key={String(event.eventId ?? index)}><span className="vl-admin-shipment-event-dot"><CheckCircle2 size={14} /></span><div><strong>{readable(event.eventType)}</strong>{["accepted", "held", "refused", "resolved"].includes(String(event.intakeOutcome)) && <StatusBadge label={["held", "refused"].includes(String(event.intakeOutcome)) ? "Admin attention" : "Intake decision"} tone={["held", "refused"].includes(String(event.intakeOutcome)) ? "warning" : "info"} />}{event.eventType === "destination_inspection_recorded" && event.inspectionResult !== "passed" && <StatusBadge label="Admin attention" tone="warning" />}{typeof event.handoverType === "string" && <StatusBadge label={readable(event.handoverType)} tone="info" />}<p>{text(event.summary)}</p>{event.fromCustody || event.toCustody ? <p>Custody: {readable(event.fromCustody)} → {readable(event.toCustody)}</p> : null}{typeof event.transportMode === "string" && <p>Local transport: {readable(event.transportMode)}</p>}{typeof event.providerName === "string" && <p>Intercity provider: {text(event.providerName)} · Representative: {text(event.providerRepresentativeName)}</p>}{typeof event.receivedByWorkerName === "string" && <p>Receiving PUDO worker: {text(event.receivedByWorkerName)}</p>}{typeof event.recipientName === "string" && <p>Recipient: {text(event.recipientName)} · {text(event.recipientPhone)}</p>}{typeof event.reason === "string" && event.reason.trim() ? <p>Reason: {text(event.reason)}</p> : null}<small>{formatDate(event.occurredAt)} · {text((event.actor as RecordValue | undefined)?.type)}: {text((event.actor as RecordValue | undefined)?.id)} · Recorded by: {text(event.performedByWorkerName)}</small>{Array.isArray(event.photoEvidenceIds) && event.photoEvidenceIds.length > 0 && <small>Parcel photographs: {event.photoEvidenceIds.join(", ")}</small>}{Array.isArray(event.evidenceRefs) && event.evidenceRefs.length > 0 && <small>Evidence references: {event.evidenceRefs.map((ref) => typeof ref === "string" ? ref : JSON.stringify(ref)).join(", ")}</small>}</div></li>)}</ol> : <p className="vl-admin-shipment-muted">No shipment events have been recorded.</p>}
            </section>
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
