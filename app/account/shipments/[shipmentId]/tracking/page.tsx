"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import type { User } from "firebase/auth";
import { ArrowLeft, Check, Circle, Clock3, MapPin, PackageCheck, Truck } from "lucide-react";

import { auth } from "@/lib/firebase";
import { signOutCustomer } from "@/lib/customer-auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { customerWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { StatusBadge } from "@/components/design-system/StatusBadge";
import { projectShipmentMilestones } from "@/lib/shipment/shipment-milestones.mjs";
import styles from "./tracking.module.css";

type TrackingEvent = {
  eventId: string;
  eventType: string;
  handoverType?: string | null;
  summary: string;
  occurredAt: string;
};
type Shipment = {
  shipmentId: string;
  shipmentReference: string;
  serviceType: string;
  serviceOptions?: { originProviderHandover?: string; destinationProviderHandover?: string };
  status: string;
  submittedAt: string;
  createdAt: string;
  origin: { type: string; locationName?: string; city?: string; state?: string };
  destination: { type: string; locationName?: string; city?: string; state?: string };
  events: TrackingEvent[];
};

function pretty(value: string) { return value.replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase()); }
function date(value: string | null) {
  if (!value) return "Awaiting update";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Time unavailable" : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}
function place(endpoint: Shipment["origin"]) {
  return [endpoint.locationName, endpoint.city, endpoint.state].filter(Boolean).join(", ") || (endpoint.type === "address" ? "Address collection/delivery" : "PUDO location");
}

export default function ShipmentTrackingPage() {
  const router = useRouter();
  const params = useParams<{ shipmentId: string }>();
  const shipmentId = params.shipmentId;
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (currentUser: User) => {
    setLoading(true);
    setError("");
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch(`/api/account/shipments/${encodeURIComponent(shipmentId)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error ?? "Unable to load shipment tracking.");
      setShipment(data.shipment);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load shipment tracking.");
    } finally {
      setLoading(false);
    }
  }, [shipmentId]);

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(currentUser => {
      if (!currentUser) { router.replace(`/account/sign-in?next=${encodeURIComponent(`/account/shipments/${shipmentId}/tracking`)}`); return; }
      if (!currentUser.emailVerified) { void signOutCustomer().finally(() => router.replace("/account/sign-in")); return; }
      setUser(currentUser);
      setChecking(false);
      void load(currentUser);
    });
    return () => unsubscribe();
  }, [load, router, shipmentId]);

  async function signOut() { await signOutCustomer(); router.replace("/account/sign-in"); }

  if (checking || !user) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Checking your customer account" description="Verifying your account before opening shipment tracking." /></div></main>;

  const milestones = shipment ? projectShipmentMilestones({ shipment, events: shipment.events ?? [] }) : [];
  const current = milestones.find(item => item.status === "current" || item.status === "attention");

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="Customer" navigation={customerWorkspaceNavigation}
      breadcrumbs={[{ label: "Customer", href: "/account" }, { label: "Shipment history", href: "/account/shipment-history" }, { label: shipment?.shipmentReference ?? "Shipment tracking" }]}
      topbarContent={<div className="vl-workspace__account-actions"><span>{user.email}</span><Button variant="outline" size="sm" onClick={signOut}>Sign out</Button></div>}>
      <div className={styles.page}>
        <Link href={`/account/shipments/${encodeURIComponent(shipmentId)}`} className={styles.back}><ArrowLeft size={16}/> Shipment details</Link>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {loading ? <section className={styles.panel}><p>Loading your shipment journey…</p></section> : shipment ? <>
          <header className={styles.hero}>
            <span className={styles.eyebrow}>VERILYFT · SHIPMENT TRACKING</span>
            <h1>{shipment.shipmentReference}</h1>
            <p>{pretty(shipment.serviceType)} · Submitted {date(shipment.submittedAt || shipment.createdAt)}</p>
            <StatusBadge label={shipment.status} tone={shipment.status === "Delivered" ? "success" : "neutral"}/>
            <div className={styles.route}>
              <div><span>FROM</span><strong>{place(shipment.origin)}</strong></div>
              <div className={styles.routeLine}><span/><Truck size={19}/><span/></div>
              <div><span>TO</span><strong>{place(shipment.destination)}</strong></div>
            </div>
            {current && <div className={current.status === "attention" ? styles.attentionBanner : styles.currentBanner}>
              <span>{current.status === "attention" ? "NEEDS ATTENTION" : "CURRENT MILESTONE"}</span>
              <strong>{current.title}</strong>
              <small>{current.description}</small>
            </div>}
          </header>

          <section className={styles.panel}>
            <div className={styles.sectionHead}>
              <div><span className={styles.eyebrow}>YOUR PARCEL'S JOURNEY</span><h2>Shipment timeline</h2></div>
              <PackageCheck size={25}/>
            </div>
            <p className={styles.intro}>Follow each confirmed stage from booking to collection or delivery. Upcoming steps are estimates of what happens next, not proof that a movement has occurred.</p>
            <ol className={styles.timeline}>
              {milestones.map((milestone, index) => {
                const completed = milestone.status === "completed";
                const attention = milestone.status === "attention";
                const currentStep = milestone.status === "current";
                return <li key={milestone.id} className={`${styles.step} ${completed ? styles.completed : ""} ${currentStep ? styles.current : ""} ${attention ? styles.attention : ""}`}>
                  <div className={styles.marker}>
                    {completed ? <Check size={16}/> : attention ? <Circle size={13}/> : currentStep ? <Clock3 size={16}/> : <Circle size={11}/>}
                  </div>
                  <div className={styles.stepBody}>
                    <div className={styles.stepTitleRow}>
                      <h3>{milestone.title}</h3>
                      <span className={styles.stepState}>{completed ? "COMPLETED" : attention ? "ATTENTION" : currentStep ? "IN PROGRESS" : "UPCOMING"}</span>
                    </div>
                    <p>{milestone.description}</p>
                    {milestone.location && <small className={styles.location}><MapPin size={12}/> {milestone.location}</small>}
                    <small>{date(milestone.occurredAt)}</small>
                  </div>
                </li>;
              })}
            </ol>
            <div className={styles.legend}><span><i className={styles.legendDone}/>Completed</span><span><i className={styles.legendCurrent}/>In progress</span><span><i className={styles.legendNext}/>Upcoming</span></div>
          </section>
          <div className={styles.footerActions}>
            <Link href="/account/shipment-history">Back to shipment history</Link>
            <Link href={`/account/shipments/${encodeURIComponent(shipmentId)}`}>View shipment details</Link>
          </div>
        </> : <section className={styles.panel}><h2>Shipment not found</h2><p>This shipment is unavailable or your account is not authorized to track it.</p></section>}
      </div>
    </WorkspaceShell>
  );
}
