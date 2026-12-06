"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import type { User } from "firebase/auth";
import { ArrowLeft, CheckCircle2, Package, UserRound, MapPinned } from "lucide-react";

import { auth } from "@/lib/firebase";
import { signOutCustomer } from "@/lib/customer-auth";
import { WorkspaceShell } from "@/components/design-system/WorkspaceShell";
import { customerWorkspaceNavigation } from "@/components/design-system/workspace-navigation";
import { Button } from "@/components/design-system/Button";
import { FeedbackState } from "@/components/design-system/FeedbackState";
import { NIGERIAN_STATES } from "@/lib/geo/nigeria-location";

type ServiceType = "pudo_to_pudo" | "door_to_pudo" | "pudo_to_door" | "door_to_door";
type ServiceCode = "standard" | "express" | "scheduled";
const SERVICE_LEVELS: Array<{ value: ServiceCode; label: string; description: string }> = [
  { value: "standard", label: "Standard", description: "Regular delivery with a journey-specific estimated timeframe. The estimate is not a guarantee." },
  { value: "express", label: "Express", description: "Priority delivery, with a shorter estimated timeframe than Standard for a comparable eligible journey." },
  { value: "scheduled", label: "Scheduled", description: "Request delivery for an available date and time window. Options and the commitment require confirmation." },
];
type Address = {
  addressId: string; label: string; fullName: string; phone: string; email?: string;
  country: string; state: string; city: string; addressDescription: string;
  geo?: { latitude: number; longitude: number; provider: string; candidateId: string; formattedAddress: string };
};
type Pudo = { locationId: string; name: string; address: string; state: string; city: string; partnerBusinessName?: string };
type CollectionPudo = { locationId: string; name: string; address: string; city: string; state: string; roundTripRoadDistanceKm: number; outboundDistanceMeters: number; returnDistanceMeters: number };

const SERVICES: Array<{ value: ServiceType; label: string; description: string; origin: string; destination: string; available: boolean }> = [
  { value: "pudo_to_pudo", label: "PUDO to PUDO", description: "Drop off and collect at convenient VeriLyft partner points.", origin: "PUDO drop-off", destination: "PUDO collection", available: true },
  { value: "door_to_pudo", label: "Address to PUDO", description: "A partner worker collects from the sender's address and returns the parcel to the assigned collection PUDO before onward transport.", origin: "Sender's address", destination: "PUDO collection", available: true },
  { value: "pudo_to_door", label: "PUDO to Door", description: "Drop off at the origin PUDO; the destination PUDO receives the parcel and arranges local delivery to the recipient.", origin: "PUDO drop-off", destination: "Recipient's address", available: true },
  { value: "door_to_door", label: "Door to Door", description: "The origin PUDO collects from the sender and the destination PUDO arranges local delivery to the recipient.", origin: "Sender's address", destination: "Recipient's address", available: true },
];
const WEIGHT_BANDS = ["Under 1 kg", "1–5 kg", "5–10 kg", "10–20 kg", "Above 20 kg"];

function endpointKinds(service: ServiceType) {
  return {
    origin: service === "pudo_to_pudo" || service === "pudo_to_door" ? "pudo" : "address",
    destination: service === "pudo_to_pudo" || service === "door_to_pudo" ? "pudo" : "address",
  } as const;
}

export default function NewShipmentPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [pudos, setPudos] = useState<Pudo[]>([]);
  const [loadingReferences, setLoadingReferences] = useState(true);
  const [serviceType, setServiceType] = useState<ServiceType>("pudo_to_pudo");
  const [serviceCode, setServiceCode] = useState<ServiceCode | "">("");
  const [originProviderHandover, setOriginProviderHandover] = useState<"provider_pickup" | "pudo_dispatch">("provider_pickup");
  const [destinationProviderHandover, setDestinationProviderHandover] = useState<"provider_delivery" | "pudo_collection">("provider_delivery");
  const [senderAddressId, setSenderAddressId] = useState("");
  const [recipientAddressId, setRecipientAddressId] = useState("");
  const [originPudoId, setOriginPudoId] = useState("");
  const [destinationPudoId, setDestinationPudoId] = useState("");
  const [collectionPudos, setCollectionPudos] = useState<CollectionPudo[]>([]);
  const [collectionPudosLoading, setCollectionPudosLoading] = useState(false);
  const [originOperationalPudoId, setOriginOperationalPudoId] = useState("");
  const [destinationOperationalPudos, setDestinationOperationalPudos] = useState<CollectionPudo[]>([]);
  const [destinationOperationalPudosLoading, setDestinationOperationalPudosLoading] = useState(false);
  const [destinationOperationalPudoId, setDestinationOperationalPudoId] = useState("");
  const [originState, setOriginState] = useState("");
  const [originCity, setOriginCity] = useState("");
  const [destinationState, setDestinationState] = useState("");
  const [destinationCity, setDestinationCity] = useState("");
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [itemType, setItemType] = useState("");
  const [weightBand, setWeightBand] = useState("");
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [weight, setWeight] = useState("");
  const [weightUnit, setWeightUnit] = useState("kg");
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [dimensionUnit, setDimensionUnit] = useState("cm");
  const [declaredValue, setDeclaredValue] = useState("0");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState<{ shipmentId: string; shipmentReference: string; status: string } | null>(null);
  const submissionKey = useRef<string | null>(null);

  const kinds = useMemo(() => endpointKinds(serviceType), [serviceType]);
  const originCities = useMemo(() => [...new Set(pudos.filter(p => p.state === originState).map(p => p.city))].sort((a, b) => a.localeCompare(b)), [pudos, originState]);
  const destinationCities = useMemo(() => [...new Set(pudos.filter(p => p.state === destinationState).map(p => p.city))].sort((a, b) => a.localeCompare(b)), [pudos, destinationState]);
  const originPudos = useMemo(() => pudos.filter(p => p.state === originState && p.city === originCity && p.locationId !== destinationPudoId && p.locationId !== destinationOperationalPudoId), [pudos, originState, originCity, destinationPudoId, destinationOperationalPudoId]);
  const destinationPudos = useMemo(() => pudos.filter(p => p.state === destinationState && p.city === destinationCity && p.locationId !== originPudoId && p.locationId !== originOperationalPudoId), [pudos, destinationState, destinationCity, originPudoId, originOperationalPudoId]);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("verilyft:landing-send-draft");
      if (!raw) return;
      const draft = JSON.parse(raw) as Record<string, unknown>;
      const text = (key: string) => typeof draft[key] === "string" ? String(draft[key]) : "";
      const originStateValue = text("originState");
      const destinationStateValue = text("destinationState");
      const matchedOriginState = NIGERIAN_STATES.find(state => state === originStateValue);
      if (matchedOriginState) setOriginState(matchedOriginState);
      const matchedDestinationState = NIGERIAN_STATES.find(state => state === destinationStateValue);
      if (matchedDestinationState) setDestinationState(matchedDestinationState);
      setOriginCity(text("originCity"));
      setDestinationCity(text("destinationCity"));
      const selectedItem = text("itemType");
      if (["Document", "Parcel", "Box or package", "Other"].includes(selectedItem)) setItemType(selectedItem);
      const weightValue = text("weightKg");
      if (weightValue) {
        const parsedWeight = Number(weightValue);
        if (Number.isFinite(parsedWeight) && parsedWeight > 0) {
          setWeight(weightValue);
          setWeightBand(parsedWeight < 1 ? "Under 1 kg" : parsedWeight <= 5 ? "1–5 kg" : parsedWeight <= 10 ? "5–10 kg" : parsedWeight <= 20 ? "10–20 kg" : "Above 20 kg");
        }
      }
      setLength(text("lengthCm"));
      setWidth(text("widthCm"));
      setHeight(text("heightCm"));
      setDescription("Details started on the VeriLyft landing page.");
    } catch {
      // An incomplete browser draft must never block shipment booking.
    } finally {
      try { window.sessionStorage.removeItem("verilyft:landing-send-draft"); } catch { /* Storage may be disabled by the browser. */ }
    }
  }, []);

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(async currentUser => {
      if (!currentUser) { router.replace("/account/sign-in?next=" + encodeURIComponent("/account/shipments/new")); return; }
      if (!currentUser.emailVerified) {
        try { await signOutCustomer(); } finally { router.replace("/account/sign-in?next=" + encodeURIComponent("/account/shipments/new")); }
        return;
      }
      setUser(currentUser);
      setChecking(false);
      setLoadingReferences(true);
      try {
        const token = await currentUser.getIdToken();
        const headers = { Authorization: `Bearer ${token}` };
        const referenceErrors: string[] = [];
        const [profileResult, addressResult, pudoResult] = await Promise.allSettled([
          fetch("/api/account/profile", { headers, cache: "no-store" }),
          fetch("/api/account/addresses", { headers, cache: "no-store" }),
          fetch("/api/account/available-pudo-locations", { headers, cache: "no-store" }),
        ]);
        if (profileResult.status === "fulfilled") {
          const response = profileResult.value;
          const data = await response.json().catch(() => null);
          if (response.ok) {
            const profile = data?.profile ?? data;
            setSenderName(typeof profile?.displayName === "string" && profile.displayName.trim() ? profile.displayName : currentUser.displayName ?? "");
            setSenderPhone(typeof profile?.phone === "string" ? profile.phone : "");
            setSenderEmail(typeof profile?.email === "string" ? profile.email : currentUser.email ?? "");
          } else {
            referenceErrors.push(data?.error ?? "Your sender profile could not be loaded.");
          }
        } else {
          referenceErrors.push("Your sender profile could not be loaded.");
        }
        if (addressResult.status === "fulfilled") {
          const response = addressResult.value;
          const data = await response.json().catch(() => null);
          if (response.ok && data?.success) setAddresses(Array.isArray(data.addresses) ? data.addresses : []);
          else referenceErrors.push(data?.error ?? "Saved addresses could not be loaded.");
        } else referenceErrors.push("Saved addresses could not be loaded.");
        if (pudoResult.status === "fulfilled") {
          const response = pudoResult.value;
          const data = await response.json().catch(() => null);
          if (response.ok && data?.success) setPudos(Array.isArray(data.locations) ? data.locations : []);
          else referenceErrors.push(data?.error ?? "Active PUDO locations could not be loaded.");
        } else referenceErrors.push("Active PUDO locations could not be loaded.");
        if (referenceErrors.length) setError(referenceErrors.join(" "));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Unable to load shipment locations.");
      } finally { setLoadingReferences(false); }
    });
    return () => unsubscribe();
  }, [router]);

  useEffect(() => {
    if (!user || !["door_to_pudo", "door_to_door"].includes(serviceType) || !senderAddressId) return;
    const address = addresses.find((item) => item.addressId === senderAddressId);
    if (!address?.geo) return;
    let active = true;
    void (async () => {
      try {
        const token = await user.getIdToken();
        if (!active) return;
        setError("");
        setCollectionPudosLoading(true);
        setCollectionPudos([]);
        setOriginOperationalPudoId("");
        const response = await fetch(`/api/account/addresses/${encodeURIComponent(senderAddressId)}/nearest-pudos`, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error ?? "Unable to find collection PUDOs for this address.");
        if (!active) return;
        const otherPudoId = kinds.destination === "pudo" ? destinationPudoId : "";
        const locations = (Array.isArray(data.locations) ? data.locations as CollectionPudo[] : []).filter(item => !otherPudoId || item.locationId !== otherPudoId);
        setCollectionPudos(locations);
        setOriginOperationalPudoId(locations[0]?.locationId ?? "");
        if (locations.length === 0) setError("No eligible collection PUDO with a valid road route is currently available for this address.");
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to find collection PUDOs for this address.");
      } finally {
        if (active) setCollectionPudosLoading(false);
      }
    })();
    return () => { active = false; };
  }, [user, serviceType, senderAddressId, addresses, kinds.destination, destinationPudoId]);

  useEffect(() => {
    if (!user || !["pudo_to_door", "door_to_door"].includes(serviceType) || !recipientAddressId) return;
    const address = addresses.find(item => item.addressId === recipientAddressId);
    if (!address?.geo) return;
    let active = true;
    void (async () => {
      try {
        const token = await user.getIdToken();
        if (!active) return;
        setError("");
        setDestinationOperationalPudosLoading(true);
        setDestinationOperationalPudos([]);
        setDestinationOperationalPudoId("");
        const response = await fetch(`/api/account/addresses/${encodeURIComponent(recipientAddressId)}/nearest-pudos`, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error ?? "Unable to find destination PUDOs for this address.");
        if (!active) return;
        const otherPudoId = kinds.origin === "pudo" ? originPudoId : "";
        const locations = (Array.isArray(data.locations) ? data.locations as CollectionPudo[] : []).filter(item => !otherPudoId || item.locationId !== otherPudoId);
        setDestinationOperationalPudos(locations);
        setDestinationOperationalPudoId(locations[0]?.locationId ?? "");
        if (locations.length === 0) setError("No eligible destination PUDO with a valid road route is currently available for this address.");
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to find destination PUDOs for this address.");
      } finally {
        if (active) setDestinationOperationalPudosLoading(false);
      }
    })();
    return () => { active = false; };
  }, [user, serviceType, recipientAddressId, addresses, kinds.origin, originPudoId]);

  function prefillSender(id: string) {
    setSenderAddressId(id);
    setCollectionPudosLoading(false);
    setCollectionPudos([]);
    setOriginOperationalPudoId("");
    const address = addresses.find(item => item.addressId === id);

  }
  function prefillRecipient(id: string) {
    setRecipientAddressId(id);
    setDestinationOperationalPudos([]);
    setDestinationOperationalPudoId("");
    const address = addresses.find(item => item.addressId === id);
    if (address) { setRecipientName(address.fullName); setRecipientPhone(address.phone); setRecipientEmail(address.email ?? ""); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || submitting) return;
    setSubmitting(true); setError("");
    try {
      const senderAddress = addresses.find(item => item.addressId === senderAddressId);
      const recipientAddress = addresses.find(item => item.addressId === recipientAddressId);
      const origin = kinds.origin === "pudo"
        ? { type: "pudo", pudoLocationId: originPudoId }
        : senderAddress ? {
            type: "address", addressId: senderAddress.addressId,
            ...(["door_to_pudo", "door_to_door"].includes(serviceType) ? { operationalPudoLocationId: originOperationalPudoId } : {}),
            country: senderAddress.country, state: senderAddress.state, city: senderAddress.city,
            addressDescription: senderAddress.addressDescription,
          } : null;
      const destination = kinds.destination === "pudo"
        ? { type: "pudo", pudoLocationId: destinationPudoId }
        : recipientAddress ? {
            type: "address", addressId: recipientAddress.addressId,
            ...(["pudo_to_door", "door_to_door"].includes(serviceType) ? { operationalPudoLocationId: destinationOperationalPudoId } : {}),
            country: recipientAddress.country, state: recipientAddress.state, city: recipientAddress.city,
            addressDescription: recipientAddress.addressDescription,
          } : null;
      if (!origin || !destination) throw new Error("Choose a saved address or a PUDO location for both shipment endpoints.");
      const originRecord = origin as { type: string; pudoLocationId?: string; operationalPudoLocationId?: string };
      const destinationRecord = destination as { type: string; pudoLocationId?: string; operationalPudoLocationId?: string };
      const resolvedOriginPudo = originRecord.type === "pudo" ? originRecord.pudoLocationId : originRecord.operationalPudoLocationId;
      const resolvedDestinationPudo = destinationRecord.type === "pudo" ? destinationRecord.pudoLocationId : destinationRecord.operationalPudoLocationId;
      if (resolvedOriginPudo && resolvedDestinationPudo && resolvedOriginPudo === resolvedDestinationPudo) throw new Error("Choose different operational PUDO locations for the origin and destination.");
      if (!serviceCode) throw new Error("Choose Standard, Express or Scheduled as your requested service level.");
      if (!itemType || !weightBand) throw new Error("Choose the item type and approximate weight range.");
      const token = await user.getIdToken();
      const response = await fetch("/api/account/shipments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": submissionKey.current ?? (submissionKey.current = crypto.randomUUID()),
        },
        body: JSON.stringify({
          serviceType,
          serviceCode,
          recipient: { fullName: recipientName, phone: recipientPhone, email: recipientEmail || null },
          origin,
          destination,
          serviceOptions: { originProviderHandover, destinationProviderHandover },
          parcels: [{
            packageType: itemType === "Document" ? "document" : itemType === "Parcel" ? "parcel" : itemType === "Box or package" ? "box" : "other",
            description: `Item type: ${itemType}. Approximate weight range: ${weightBand}. ${description}`,
            quantity: Number(quantity), declaredWeight: Number(weight), weightUnit,
            measurements: { length: Number(length), width: Number(width), height: Number(height) },
            measurementUnit: dimensionUnit,
            declaredValueMinor: Math.round(Number(declaredValue) * 100),
          }],
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error ?? "Unable to submit your shipment.");
      setSubmitted(data.shipment);
      submissionKey.current = null;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit your shipment.");
    } finally { setSubmitting(false); }
  }

  async function signOut() { await signOutCustomer(); router.replace("/account/sign-in"); }
  const addressOptions = (selectedId: string, onSelect: (id: string) => void, label: string, required = false) => (
    <label className="shipment-field">
      <span>{label}</span>
      <select required={required} value={selectedId} onChange={event => onSelect(event.target.value)}>
        <option value="">Choose saved address</option>
        {addresses.map(a => <option key={a.addressId} value={a.addressId} disabled={required && !a.geo}>{a.label} — {a.city}, {a.state}{a.geo ? "" : " · map location not confirmed"}</option>)}
      </select>
    </label>
  );

  if (checking || !user) return <main className="vl-workspace"><div className="vl-workspace__content"><FeedbackState variant="loading" title="Checking your customer account" description="Verifying your sign-in before opening shipment booking." /></div></main>;

  return (
    <WorkspaceShell workspaceName="VeriLyft" workspaceLabel="Customer" navigation={customerWorkspaceNavigation}
      breadcrumbs={[{ label: "Customer", href: "/account" }, { label: "Shipments", href: "/account/shipments" }, { label: "New shipment" }]}
      topbarContent={<div className="vl-workspace__account-actions"><span>{user.email}</span><Button variant="outline" size="sm" onClick={signOut}>Sign out</Button></div>}>
      <div className="customer-page"><div className="customer-shell shipment-shell shipment-booking-shell">
        <div className="shipment-heading"><span className="eyebrow">VERILYFT / SHIPMENT BOOKING</span><h1>Send an <em>item.</em></h1><p>Choose a service, enter the sender and recipient details, and tell us about your parcel. Submitting creates a shipment for Admin review and quotation.</p></div>
        {error && <p className="customer-error" role="alert">{error}</p>}
        {submitted ? <section className="customer-panel shipment-confirmation">
          <div className="customer-panel-heading"><div><span className="section-label">SHIPMENT SUBMITTED</span><h2>Your shipment has been registered.</h2></div><CheckCircle2 size={24}/></div>
          <p><strong>Shipment reference: {submitted.shipmentReference}</strong></p><p>Status: {submitted.status}</p><p><strong>Requested service level:</strong> {SERVICE_LEVELS.find(level => level.value === serviceCode)?.label ?? "Not recorded"}</p>
          <p>Your shipment is now available for Admin review. Your requested service level will be checked for availability; it is not yet confirmed. Payment is not yet due.</p>
          <div className="shipment-form-actions"><Link href="/account" className="customer-secondary-action">Return to dashboard</Link><Link href="/account/shipments" className="customer-secondary-action">Shipment workspace</Link></div>
        </section> : <form className="customer-panel shipment-form-panel shipment-booking-form" onSubmit={submit} aria-busy={submitting}>
          <section className="shipment-section shipment-service-section">
            <div className="shipment-section-heading"><div><span className="section-label">01 / SERVICE</span><h2>Choose how your item moves</h2><p>Choose the endpoint arrangement, then request a delivery service level. Availability is checked separately.</p></div><Package size={23}/></div>
            <div className="shipment-service-grid" role="group" aria-label="Shipment service">
              {SERVICES.map((service, index) => (
                <button type="button" key={service.value} disabled={!service.available} className={`shipment-service-card${serviceType === service.value ? " is-selected" : ""}`}
                  aria-pressed={serviceType === service.value} aria-disabled={!service.available}
                  onClick={() => { if (!service.available) return; setServiceType(service.value); setOriginPudoId(""); setDestinationPudoId(""); setSenderAddressId(""); setRecipientAddressId(""); setCollectionPudosLoading(false); setCollectionPudos([]); setOriginOperationalPudoId(""); setDestinationOperationalPudosLoading(false); setDestinationOperationalPudos([]); setDestinationOperationalPudoId(""); }}>
                  <span className="shipment-service-index">0{index + 1}</span>
                  <strong>{service.label}</strong><span>{service.description}</span>
                  <small><b>FROM</b> {service.origin} <b>TO</b> {service.destination}</small>
                  <i aria-hidden="true">{serviceType === service.value ? "Selected" : service.available ? "Choose service" : "Coming in a later phase"}</i>
                </button>
              ))}
            </div>
            <div className="shipment-section-heading" style={{ marginTop: "1.5rem" }}>
              <div><span className="section-label">REQUESTED SERVICE LEVEL</span><h3>How quickly should we aim to deliver?</h3>
                <p>This is your requested service, not a booking confirmation. We will verify availability and confirm the service and any applicable quotation separately.</p></div>
            </div>
            <div className="shipment-service-grid" role="group" aria-label="Requested service level">
              {SERVICE_LEVELS.map((level) => (
                <button type="button" key={level.value}
                  className={`shipment-service-card${serviceCode === level.value ? " is-selected" : ""}`}
                  aria-pressed={serviceCode === level.value}
                  onClick={() => setServiceCode(level.value)}>
                  <strong>{level.label}</strong><span>{level.description}</span>
                  <i aria-hidden="true">{serviceCode === level.value ? "Requested" : "Request service"}</i>
                </button>
              ))}
            </div>
            {!serviceCode && <p className="shipment-inline-note">Select a requested service level to continue.</p>}
          </section>

          <section className="shipment-section">
            <div className="shipment-section-heading"><div><span className="section-label">02 / PEOPLE</span><h2>Sender and recipient</h2><p>Who is sending the item and who should receive it?</p></div><UserRound size={22}/></div>
            <div className="shipment-people-grid">
              <div className="shipment-person-card">
                <div className="shipment-person-heading"><span className="shipment-person-icon"><UserRound size={17}/></span><div><strong>Sender</strong><small>Person handing over the item</small></div></div>
                <label className="shipment-field"><span>Full name</span><input value={senderName} readOnly disabled placeholder="Loading your profile name"/></label>
                <label className="shipment-field"><span>Phone number</span><input value={senderPhone} readOnly disabled placeholder="Add a phone number to your account profile"/></label>
                <label className="shipment-field"><span>Account email</span><input type="email" value={senderEmail} readOnly disabled/></label>
                <p className="text-xs text-slate-500">These details are loaded from your signed-in account and locked for this shipment. <Link href="/account/profile" className="font-semibold text-emerald-700 underline">Update your profile</Link> if anything needs correcting.</p>
              </div>
              <div className="shipment-person-card">
                <div className="shipment-person-heading"><span className="shipment-person-icon"><UserRound size={17}/></span><div><strong>Recipient</strong><small>Person receiving the item</small></div></div>
                <label className="shipment-field"><span>Full name</span><input required maxLength={160} value={recipientName} onChange={e => setRecipientName(e.target.value)} placeholder="Recipient's full name"/></label>
                <label className="shipment-field"><span>Phone number</span><input required maxLength={40} value={recipientPhone} onChange={e => setRecipientPhone(e.target.value)} placeholder="+234"/></label>
                <label className="shipment-field"><span>Email address <small>(optional)</small></span><input type="email" value={recipientEmail} onChange={e => setRecipientEmail(e.target.value)} placeholder="recipient@example.com"/></label>
                {addressOptions(recipientAddressId, prefillRecipient, "Use saved recipient details")}
              </div>
            </div>
          </section>

          <section className="shipment-section">
            <div className="shipment-section-heading"><div><span className="section-label">03 / ROUTE</span><h2>Collection and destination</h2><p>{SERVICES.find(s => s.value === serviceType)?.description}</p></div><MapPinned size={22}/></div>
            <div className="shipment-endpoint-grid">
              <div className="shipment-endpoint-card">
                <div className="shipment-endpoint-heading"><span>ORIGIN</span><strong>{kinds.origin === "pudo" ? "Choose a drop-off PUDO" : "Sender's collection address"}</strong></div>
                {kinds.origin === "pudo" ? <>
                  <label className="shipment-field"><span>State</span><select required value={originState} onChange={e => { setOriginState(e.target.value); setOriginCity(""); setOriginPudoId(""); }} disabled={loadingReferences || pudos.length === 0}>
                    <option value="">Select origin state</option>{NIGERIAN_STATES.map(state => <option key={state} value={state}>{state}</option>)}
                  </select></label>
                  <label className="shipment-field"><span>City / area</span><select required value={originCity} onChange={e => { setOriginCity(e.target.value); setOriginPudoId(""); }} disabled={!originState || originCities.length === 0}>
                    <option value="">{!originState ? "Select a state first" : originCities.length ? "Choose city or area" : "No PUDO locations in this state yet"}</option>
                    {originCities.map(city => <option key={city} value={city}>{city}</option>)}
                  </select></label>
                  <label className="shipment-field"><span>PUDO location</span><select required value={originPudoId} onChange={e => setOriginPudoId(e.target.value)} disabled={!originCity || originPudos.length === 0}>
                    <option value="">{originPudos.length ? "Choose an origin PUDO" : "No PUDOs in this area"}</option>
                    {originPudos.map(p => <option key={p.locationId} value={p.locationId}>{p.name}{p.partnerBusinessName ? " · " + p.partnerBusinessName : ""} — {p.address || "Address not recorded"}</option>)}
                  </select></label>
                </> : <>
                  {addressOptions(senderAddressId, prefillSender, "Sender address", true)}
                  {["door_to_pudo", "door_to_door"].includes(serviceType) && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <label className="shipment-field"><span>Collection PUDO — nearest by road distance</span>
                      <select required value={originOperationalPudoId} onChange={event => setOriginOperationalPudoId(event.target.value)} disabled={collectionPudosLoading || collectionPudos.length === 0}>
                        <option value="">{collectionPudosLoading ? "Finding eligible nearby PUDOs…" : collectionPudos.length ? "Choose collection PUDO" : "No eligible collection PUDO found"}</option>
                        {collectionPudos.map(location => <option key={location.locationId} value={location.locationId}>{location.name} — {location.address} · {location.city}, {location.state} · {location.roundTripRoadDistanceKm.toFixed(2)} km return</option>)}
                      </select>
                    </label>
                    <p className="mt-2 text-xs text-slate-600">The selected PUDO partner&apos;s worker/driver collects the parcel from the sender&apos;s address and returns it to this same PUDO before onward transport. Distances are calculated over the road network in both directions.</p>
                  </div>}
                </>}
              </div>
              <div className="shipment-endpoint-card">
                <div className="shipment-endpoint-heading"><span>DESTINATION</span><strong>{kinds.destination === "pudo" ? "Choose a collection PUDO" : "Recipient's delivery address"}</strong></div>
                {kinds.destination === "pudo" ? <>
                  <label className="shipment-field"><span>State</span><select required value={destinationState} onChange={e => { setDestinationState(e.target.value); setDestinationCity(""); setDestinationPudoId(""); }} disabled={loadingReferences || pudos.length === 0}>
                    <option value="">Select destination state</option>{NIGERIAN_STATES.map(state => <option key={state} value={state}>{state}</option>)}
                  </select></label>
                  <label className="shipment-field"><span>City / area</span><select required value={destinationCity} onChange={e => { setDestinationCity(e.target.value); setDestinationPudoId(""); }} disabled={!destinationState || destinationCities.length === 0}>
                    <option value="">{!destinationState ? "Select a state first" : destinationCities.length ? "Choose city or area" : "No PUDO locations in this state yet"}</option>
                    {destinationCities.map(city => <option key={city} value={city}>{city}</option>)}
                  </select></label>
                  <label className="shipment-field"><span>PUDO location</span><select required value={destinationPudoId} onChange={e => setDestinationPudoId(e.target.value)} disabled={!destinationCity || destinationPudos.length === 0}>
                    <option value="">{destinationPudos.length ? "Choose a destination PUDO" : "No PUDOs in this area"}</option>
                    {destinationPudos.map(p => <option key={p.locationId} value={p.locationId}>{p.name}{p.partnerBusinessName ? " · " + p.partnerBusinessName : ""} — {p.address || "Address not recorded"}</option>)}
                  </select></label>
                </> : <>
                  {addressOptions(recipientAddressId, prefillRecipient, "Recipient address", true)}
                  {["pudo_to_door", "door_to_door"].includes(serviceType) && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <label className="shipment-field"><span>Destination PUDO — nearest by road distance</span>
                      <select required value={destinationOperationalPudoId} onChange={event => setDestinationOperationalPudoId(event.target.value)} disabled={destinationOperationalPudosLoading || destinationOperationalPudos.length === 0}>
                        <option value="">{destinationOperationalPudosLoading ? "Finding eligible destination PUDOs…" : destinationOperationalPudos.length ? "Choose destination PUDO" : "No eligible destination PUDO found"}</option>
                        {destinationOperationalPudos.map(location => <option key={location.locationId} value={location.locationId}>{location.name} — {location.address} · {location.city}, {location.state} · {location.roundTripRoadDistanceKm.toFixed(2)} km return</option>)}
                      </select>
                    </label>
                    <p className="mt-2 text-xs text-slate-600">The selected destination PUDO receives and inspects the intercity parcel, then its partner arranges the optional local delivery to this address.</p>
                  </div>}
                </>}
              </div>
            </div>
            {(kinds.origin === "address" && kinds.destination === "address" && originOperationalPudoId && destinationOperationalPudoId && originOperationalPudoId === destinationOperationalPudoId) && <p className="shipment-inline-note">The sender and recipient addresses currently resolve to the same PUDO. Choose a different destination PUDO before continuing.</p>}
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <fieldset className="rounded-xl border border-slate-200 p-4">
                <legend className="px-1 font-semibold">How should the origin PUDO hand over to the intercity provider?</legend>
                <label className="mt-2 flex items-start gap-2"><input type="radio" name="originProviderHandover" value="provider_pickup" checked={originProviderHandover === "provider_pickup"} onChange={() => setOriginProviderHandover("provider_pickup")} /><span><strong>Provider collects at the PUDO</strong><small className="block text-slate-600">No PUDO dispatch fee.</small></span></label>
                <label className="mt-3 flex items-start gap-2"><input type="radio" name="originProviderHandover" value="pudo_dispatch" checked={originProviderHandover === "pudo_dispatch"} onChange={() => setOriginProviderHandover("pudo_dispatch")} /><span><strong>PUDO sends parcel to provider station</strong><small className="block text-slate-600">The origin PUDO&apos;s configured dispatch fee is included in the quotation.</small></span></label>
              </fieldset>
              <fieldset className="rounded-xl border border-slate-200 p-4">
                <legend className="px-1 font-semibold">How should the parcel reach the destination PUDO?</legend>
                <label className="mt-2 flex items-start gap-2"><input type="radio" name="destinationProviderHandover" value="provider_delivery" checked={destinationProviderHandover === "provider_delivery"} onChange={() => setDestinationProviderHandover("provider_delivery")} /><span><strong>Provider delivers to destination PUDO</strong><small className="block text-slate-600">No PUDO station collection fee.</small></span></label>
                <label className="mt-3 flex items-start gap-2"><input type="radio" name="destinationProviderHandover" value="pudo_collection" checked={destinationProviderHandover === "pudo_collection"} onChange={() => setDestinationProviderHandover("pudo_collection")} /><span><strong>Destination PUDO collects from provider station</strong><small className="block text-slate-600">The destination PUDO&apos;s configured collection fee is included in the quotation.</small></span></label>
              </fieldset>
            </div>
            <p className="shipment-inline-note">These choices are priced before payment. Address collection and final address delivery are included automatically when those endpoint services are selected.</p>
            {loadingReferences && <p className="shipment-loading-note">Loading saved addresses and active PUDO locations…</p>}
            {!loadingReferences && addresses.length === 0 && (kinds.origin === "address" || kinds.destination === "address") && <p className="shipment-inline-note">You need a saved address for an address-based endpoint. <Link href="/account/addresses">Add an address</Link>.</p>}
            {!loadingReferences && (kinds.origin === "address" || kinds.destination === "address") && addresses.some(address => !address.geo) && <p className="shipment-inline-note">Some saved addresses need an exact confirmed map location. Edit them in your <Link href="/account/addresses">address book</Link> before using them for collection or delivery.</p>}
            {!loadingReferences && pudos.length === 0 && (kinds.origin === "pudo" || kinds.destination === "pudo") && <p className="shipment-inline-note">No Admin-approved active PUDO locations with an approved partner account and the required endpoint capabilities are currently available. You can still use a door-based service.</p>}
          </section>

          <section className="shipment-section">
            <div className="shipment-section-heading"><div><span className="section-label">04 / PARCEL</span><h2>Parcel information and measurements</h2><p>Tell us what you are sending so the Admin team can prepare an accurate quotation.</p></div><Package size={22}/></div>
            <div className="shipment-parcel-grid">
              <label className="shipment-field"><span>Item type</span><select required value={itemType} onChange={e => setItemType(e.target.value)}><option value="">Select item</option><option value="Document">Document</option><option value="Parcel">Parcel</option><option value="Box or package">Box or package</option><option value="Other">Other</option></select></label>
              <label className="shipment-field"><span>Approx. weight</span><select required value={weightBand} onChange={e => setWeightBand(e.target.value)}><option value="">Select weight</option>{WEIGHT_BANDS.map(band => <option key={band}>{band}</option>)}</select></label>
              <label className="shipment-field"><span>Quantity</span><input required type="number" min="1" max="1000" step="1" value={quantity} onChange={e => setQuantity(e.target.value)}/></label>
              <label className="shipment-field"><span>Declared weight (exact)</span><div className="shipment-input-unit"><input required type="number" min="0.01" step="0.01" value={weight} onChange={e => setWeight(e.target.value)} placeholder="Enter weight"/><select aria-label="Weight unit" value={weightUnit} onChange={e => setWeightUnit(e.target.value)}><option value="kg">kg</option><option value="g">g</option></select></div><small>Enter the best available measured weight for quotation.</small></label>
            </div>
            <label className="shipment-field shipment-field-full"><span>Item description</span><textarea required maxLength={400} rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="Briefly describe the contents of the parcel."/></label>
            <div className="shipment-measurements-heading"><strong>Parcel dimensions</strong><span>Enter the length, width and height.</span></div>
            <div className="shipment-parcel-grid shipment-dimensions-grid">
              <label className="shipment-field"><span>Length</span><input required type="number" min="0.01" step="0.01" value={length} onChange={e => setLength(e.target.value)} placeholder="Length"/></label>
              <label className="shipment-field"><span>Width</span><input required type="number" min="0.01" step="0.01" value={width} onChange={e => setWidth(e.target.value)} placeholder="Width"/></label>
              <label className="shipment-field"><span>Height</span><input required type="number" min="0.01" step="0.01" value={height} onChange={e => setHeight(e.target.value)} placeholder="Height"/></label>
              <label className="shipment-field"><span>Dimension unit</span><select value={dimensionUnit} onChange={e => setDimensionUnit(e.target.value)}><option value="cm">Centimetres (cm)</option><option value="in">Inches (in)</option></select></label>
              <label className="shipment-field"><span>Declared value (NGN)</span><input required type="number" min="0" step="0.01" value={declaredValue} onChange={e => setDeclaredValue(e.target.value)}/></label>
            </div>
          </section>
          <div className="shipment-form-actions shipment-submit-row"><Button type="submit" loading={submitting}>Submit shipment</Button><Link href="/account/addresses" className="customer-secondary-action">Manage address book</Link></div>
        </form>}
        <p><Link href="/account" className="customer-secondary-action"><ArrowLeft size={15}/> Back to customer dashboard</Link></p>
      </div></div>
    </WorkspaceShell>
  );
}
