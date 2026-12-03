"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { ArrowLeft, Check, Circle, Clock3, MapPin, PackageCheck, Search, Truck } from "lucide-react";
import styles from "./tracking.module.css";

type Milestone = {
  id: string;
  title: string;
  description: string;
  status: "completed" | "current" | "upcoming" | "attention";
  occurredAt: string | null;
  location?: string | null;
};
type TrackingResult = {
  shipmentReference: string;
  milestones: Milestone[];
};

function formatDate(value: string | null) {
  if (!value) return "Awaiting update";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Time unavailable"
    : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

export default function PublicShipmentTrackingPage() {
  const [reference, setReference] = useState("");
  const [tracking, setTracking] = useState<TrackingResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("reference");
    if (requested) setReference(requested.trim().toUpperCase());
  }, []);

  async function track(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setTracking(null);
    try {
      const normalized = reference.trim().toUpperCase();
      const response = await fetch(`/api/public/shipment-tracking?reference=${encodeURIComponent(normalized)}`, {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !data.journey) {
        throw new Error(data.error || "We couldn't retrieve this shipment. Check the reference and try again.");
      }
      setTracking(data.journey as TrackingResult);
      window.history.replaceState(null, "", `/track-shipment?reference=${encodeURIComponent(normalized)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Tracking is temporarily unavailable. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const current = tracking?.milestones.find(item => item.status === "current" || item.status === "attention");

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link href="/" className={styles.brand}>VERILYFT <span>BEYOND BORDERS</span></Link>
        <Link href="/" className={styles.homeLink}><ArrowLeft size={16}/> Home</Link>
      </header>
      <div className={styles.content}>
        <section className={styles.lookup}>
          <span className={styles.eyebrow}>RECIPIENT TRACKING</span>
          <h1>Follow your parcel.</h1>
          <p>Enter the tracking reference shared by the sender to see the latest shipment progress. No account or sign-in is required.</p>
          <form onSubmit={track} className={styles.form}>
            <label htmlFor="shipment-reference">Shipment tracking reference</label>
            <div className={styles.inputRow}>
              <input id="shipment-reference" value={reference} onChange={event => setReference(event.target.value.toUpperCase())}
                placeholder="VLY-20261203-ABC234" maxLength={19} autoComplete="off" spellCheck={false} required />
              <button type="submit" disabled={loading || !reference.trim()}><Search size={17}/>{loading ? "Checking…" : "Track parcel"}</button>
            </div>
            {error && <p className={styles.error} role="alert">{error}</p>}
          </form>
          <small className={styles.privacy}>For your privacy, this page only displays shipment milestones, update times and broad location information.</small>
        </section>

        {tracking && (
          <section className={styles.results} aria-live="polite">
            <header className={styles.resultHero}>
              <div><span className={styles.eyebrow}>SHIPMENT REFERENCE</span><h2>{tracking.shipmentReference}</h2></div>
              <PackageCheck size={30}/>
              {current && <div className={styles.current}><small>{current.status === "attention" ? "ATTENTION REQUIRED" : "LATEST STAGE"}</small><strong>{current.title}</strong><span>{current.description}</span></div>}
            </header>
            <section className={styles.timelinePanel}>
              <div className={styles.timelineHeading}><div><span className={styles.eyebrow}>FROM SENDER TO YOU</span><h2>Shipment journey</h2></div><Truck size={24}/></div>
              <p className={styles.note}>Completed stages are based on recorded shipment events. Upcoming stages show what is expected next; they are not confirmation that movement has happened.</p>
              <ol className={styles.timeline}>
                {tracking.milestones.map(milestone => {
                  const done = milestone.status === "completed";
                  const attention = milestone.status === "attention";
                  const active = milestone.status === "current";
                  return <li key={milestone.id} className={`${styles.step} ${done ? styles.done : ""} ${attention ? styles.attention : ""} ${active ? styles.active : ""}`}>
                    <span className={styles.marker}>{done ? <Check size={15}/> : attention ? <Circle size={13}/> : active ? <Clock3 size={15}/> : <Circle size={10}/>}</span>
                    <div className={styles.stepBody}>
                      <div className={styles.stepTitle}><h3>{milestone.title}</h3><span>{done ? "COMPLETED" : attention ? "ATTENTION" : active ? "IN PROGRESS" : "UPCOMING"}</span></div>
                      <p>{milestone.description}</p>
                      {milestone.location && <small className={styles.location}><MapPin size={12}/>{milestone.location}</small>}
                      <small className={styles.time}>{formatDate(milestone.occurredAt)}</small>
                    </div>
                  </li>;
                })}
              </ol>
            </section>
          </section>
        )}
        <footer className={styles.footer}>Need help with a shipment? <Link href="/contact">Contact VeriLyft</Link></footer>
      </div>
    </main>
  );
}
