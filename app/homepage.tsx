'use client';

import { useState, type FormEvent } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowRight, ArrowUpRight, Package, MapPin, Truck, ShoppingBag,
  ClipboardList, Search, ShieldCheck, Globe2, Menu, X,
  CheckCircle2, Sparkles, Box
} from 'lucide-react';
import NigerianLocationField from './components/nigerian-location-field';
import './homepage.css';

type Journey = 'send' | 'pickup' | 'quote' | 'track' | null;
type TrackingPreview = { shipmentReference: string; latestUpdate: string; lastUpdatedAt: string | null };
type LandingLocation = { city: string; state: string; country: 'Nigeria' };
type LandingEstimate = { distanceKm: number; estimatedTransportNgn: number; currency: 'NGN'; note: string; origin?: { pudo?: { name: string; city: string; state: string } }; destination?: { pudo?: { name: string; city: string; state: string } } };
const SHIPMENT_WORKSPACE = '/account/shipments/new';
const SIGN_IN_TO_SHIPMENT = '/account/sign-in?next=' + encodeURIComponent(SHIPMENT_WORKSPACE);
const REGISTER_TO_SHIPMENT = '/account/register?next=' + encodeURIComponent(SHIPMENT_WORKSPACE);

const journeys = [
  { id: 'send' as const, label: 'Send an item', detail: 'Arrange a delivery', icon: Package, action: 'Start sending' },
  { id: 'quote' as const, label: 'Get a quote', detail: 'See an estimated cost', icon: ClipboardList, action: 'Calculate estimate' },
  { id: 'pickup' as const, label: 'Pick up an item', detail: 'Request a collection', icon: Truck, action: 'Request pickup' },
  { id: 'track' as const, label: 'Track an item', detail: 'Check a tracking reference', icon: Search, action: 'Track item' },
];

const serviceHighlights = [
  { icon: Package, title: 'Send & receive', copy: 'A simpler way to move parcels between people, businesses and places.' },
  { icon: MapPin, title: 'Neighbourhood points', copy: 'Convenient pickup and drop-off through a growing partner network.' },
  { icon: ShoppingBag, title: 'Shop online', copy: 'Discover products in the VeriLyft store and shop in one place.' },
  { icon: Globe2, title: 'Connected logistics', copy: 'A joined-up experience for local movement and wider commerce.' },
];

export default function HomePage() {
  const [journey, setJourney] = useState<Journey>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [result, setResult] = useState(false);
  const [trackingRef, setTrackingRef] = useState('');
  const [itemType, setItemType] = useState('');
  const [originLocation, setOriginLocation] = useState<LandingLocation | null>(null);
  const [destinationLocation, setDestinationLocation] = useState<LandingLocation | null>(null);
  const [weightKg, setWeightKg] = useState('');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [quoteEstimate, setQuoteEstimate] = useState<LandingEstimate | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [trackingPreview, setTrackingPreview] = useState<TrackingPreview | null>(null);
  const [trackingError, setTrackingError] = useState('');
  const [trackingLoading, setTrackingLoading] = useState(false);

  function openJourney(next: Journey) {
    setResult(false);
    setTrackingPreview(null);
    setTrackingError('');
    setItemType('');
    setOriginLocation(null);
    setDestinationLocation(null);
    setWeightKg('');
    setLengthCm('');
    setWidthCm('');
    setHeightCm('');
    setQuoteEstimate(null);
    setQuoteError('');
    setQuoteLoading(false);
    setJourney(next);
    setMobileOpen(false);
  }

  async function submitDemo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (journey === 'track') {
      setTrackingError('');
      setTrackingPreview(null);
      setTrackingLoading(true);
      try {
        const response = await fetch(`/api/public/shipment-tracking?reference=${encodeURIComponent(trackingRef.trim().toUpperCase())}`, { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !data.preview) throw new Error(data.error || 'Unable to retrieve this tracking preview. Please try again.');
        setTrackingPreview(data.preview as TrackingPreview);
        setResult(true);
      } catch (error) {
        setTrackingError(error instanceof Error ? error.message : 'Unable to retrieve this tracking preview. Please try again.');
      } finally {
        setTrackingLoading(false);
      }
      return;
    }
    const form = event.currentTarget;
    const unselected = Array.from(form.querySelectorAll<HTMLInputElement>('[data-location-input]'))
      .find((input) => input.dataset.locationValid !== 'true');
    if (unselected) {
      unselected.setCustomValidity('Choose a city from the suggestions so its state can be confirmed.');
      unselected.reportValidity();
      unselected.focus();
      return;
    }

    if (journey === 'quote' || journey === 'send') {
      const formData = new FormData(form);
      const draft = {
        fullName: String(formData.get('fullName') ?? '').trim(),
        phone: String(formData.get('phone') ?? '').trim(),
        email: String(formData.get('email') ?? '').trim(),
        originCity: originLocation?.city ?? '',
        originState: originLocation?.state ?? '',
        destinationCity: destinationLocation?.city ?? '',
        destinationState: destinationLocation?.state ?? '',
        itemType,
        weightKg,
        lengthCm,
        widthCm,
        heightCm,
      };
      try { window.sessionStorage.setItem('verilyft:landing-send-draft', JSON.stringify(draft)); } catch { /* Continue without local draft carry-over. */ }
    }

    if (journey === 'quote') {
      setQuoteError('');
      setQuoteEstimate(null);
      setQuoteLoading(true);
      try {
        if (!originLocation || !destinationLocation) throw new Error('Select both cities from the suggestions before calculating the route.');
        const packageType = itemType === 'Document' ? 'document' : itemType === 'Parcel' ? 'parcel' : itemType === 'Box or package' ? 'box' : 'other';
        const parcel: Record<string, unknown> = { packageType };
        const measurements = [weightKg, lengthCm, widthCm, heightCm].map(Number);
        if (measurements.some((value) => !Number.isFinite(value) || value <= 0)) {
          throw new Error('Enter the approximate weight and all three dimensions for this item.');
        }
        if (packageType !== 'document') {
          Object.assign(parcel, { weightKg: measurements[0], lengthCm: measurements[1], widthCm: measurements[2], heightCm: measurements[3] });
        }
        const response = await fetch('/api/public/route-estimate', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            origin: { city: originLocation.city, state: originLocation.state },
            destination: { city: destinationLocation.city, state: destinationLocation.state },
            parcel,
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Unable to calculate this route estimate. Please try again.');
        setQuoteEstimate(data as LandingEstimate);
        setResult(true);
      } catch (error) {
        setQuoteError(error instanceof Error ? error.message : 'Unable to calculate this route estimate. Please try again.');
      } finally {
        setQuoteLoading(false);
      }
      return;
    }
    setResult(true);
  }

  const closeJourney = () => { setJourney(null); setResult(false); };

  return (
    <main className="vl-home">
      <header className="vl-nav">
        <Link href="/" className="vl-brand" aria-label="VeriLyft home">
          <Image src="/logo.svg" alt="" width={46} height={38} priority /><span className="vl-brand-name">VERILYFT</span>
        </Link>
        <button className="vl-mobile-toggle" onClick={() => setMobileOpen(!mobileOpen)} aria-label={mobileOpen ? 'Close menu' : 'Open menu'}>
          {mobileOpen ? <X /> : <Menu />}
        </button>
        <nav className={mobileOpen ? 'vl-nav-links is-open' : 'vl-nav-links'}>
          <a href="#services" onClick={() => setMobileOpen(false)}>Our services</a>
          <a href="#how-it-works" onClick={() => setMobileOpen(false)}>How it works</a>
          <Link href="/products" onClick={() => setMobileOpen(false)}>Online store</Link>
          <Link href="/about" onClick={() => setMobileOpen(false)}>About us</Link>
          <Link href="/contact" onClick={() => setMobileOpen(false)}>Contact</Link>
          <Link href="/account/sign-in" className="vl-signin" onClick={() => setMobileOpen(false)}>Sign in</Link>
          <Link href="/products" className="vl-nav-store" onClick={() => setMobileOpen(false)}>Explore the store <ArrowUpRight size={15} /></Link>
          <Link href="/account/register" className="vl-nav-cta" onClick={() => setMobileOpen(false)}>Get started <ArrowUpRight size={16} /></Link>
        </nav>
      </header>

      <section className="vl-hero">
        <div className="vl-hero-image">
          <Image src="/cargox-hero.jpeg" alt="A freight truck travelling along an open highway" fill priority sizes="(max-width: 800px) 100vw, 54vw" />
          <div className="vl-image-shade" />
          <div className="vl-image-caption"><span className="vl-live-dot" /> MOVING WHAT MATTERS</div>
          <div className="vl-image-stamp"><span>VERILYFT</span><strong>Beyond<br />Borders.</strong><small>One connected experience.</small></div>
        </div>
        <div className="vl-hero-copy">
          <span className="vl-eyebrow"><span /> LOGISTICS, MADE MORE HUMAN</span>
          <h1>MOVE ANYTHING<br />FROM YOUR POCKET<span>.</span></h1>
          <p>Send, receive, shop and keep things moving. Start with what you need today.</p>
          <div className="vl-hero-actions">
            <button className="vl-button vl-button-dark" onClick={() => openJourney('send')}>Send an item <ArrowUpRight size={18} /></button>
            <button className="vl-button vl-quote-cta" onClick={() => openJourney('quote')}>Get a quote <ArrowUpRight size={18} /></button>
            <button className="vl-button vl-receive-cta" onClick={() => openJourney('track')}>Receive an item <ArrowRight size={17} /></button>
          </div>
          <form className="vl-track-search" onSubmit={(event) => { event.preventDefault(); openJourney('track'); }}><Search size={19} /><input aria-label="Tracking reference" value={trackingRef} onChange={(event) => setTrackingRef(event.target.value)} placeholder="Enter your tracking number" /><button type="submit">Track item <ArrowRight size={16} /></button></form><div className="vl-hero-trust"><ShieldCheck size={17} /><span>A clearer, more convenient way to move items.</span></div>
        </div>
      </section>

      <section className="vl-choose" id="services">
        <div className="vl-section-top">
          <div><span className="vl-eyebrow">YOUR NEXT STEP STARTS HERE</span><h2>What would you<br className="vl-mobile-break" /> like to do?</h2></div>
          <p>Choose a service to get started. You’re always just a few steps away from where you need to be.</p>
        </div>
        <div className="vl-journey-grid">
          {journeys.map(({ id, label, detail, icon: Icon, action }, index) => (
            <button className={index === 0 ? 'vl-journey-card is-featured' : 'vl-journey-card'} key={id} onClick={() => openJourney(id)}>
              <span className="vl-card-index">0{index + 1}</span>
              <span className="vl-journey-icon"><Icon size={23} strokeWidth={1.7} /></span>
              <span className="vl-journey-title">{label}</span>
              <span className="vl-journey-detail">{detail}</span>
              <span className="vl-journey-action">{action}<ArrowUpRight size={17} /></span>
            </button>
          ))}
          <Link className="vl-journey-card vl-shop-card" href="/products">
            <span className="vl-card-index">05</span><span className="vl-journey-icon"><ShoppingBag size={23} /></span>
            <span className="vl-journey-title">Buy an item</span><span className="vl-journey-detail">Browse the VeriLyft store</span>
            <span className="vl-journey-action">Shop products <ArrowUpRight size={17} /></span>
          </Link>
        </div>
        <div className="vl-demo-note"><Sparkles size={15} /> Service previews on this page are demonstrations and do not create bookings.</div>
      </section>

      <section className="vl-how" id="how-it-works">
        <div className="vl-how-visual">
          <div className="vl-orbit orbit-one" /><div className="vl-orbit orbit-two" />
          <div className="vl-orbit-core"><Globe2 size={54} strokeWidth={1.1} /><span>VERILYFT<br />NETWORK</span></div>
          <div className="vl-orbit-node node-one"><Package size={20} /><small>Send</small></div>
          <div className="vl-orbit-node node-two"><MapPin size={20} /><small>Connect</small></div>
          <div className="vl-orbit-node node-three"><Box size={20} /><small>Receive</small></div>
          <div className="vl-visual-label">A connected journey, from start to finish</div>
        </div>
        <div className="vl-how-copy">
          <span className="vl-eyebrow">SIMPLE BY DESIGN</span>
          <h2>From your hands<br />to the right place.</h2>
          <p>VeriLyft brings useful services together in one experience. Start with a delivery, find a convenient pickup point, or shop for something you need.</p>
          <div className="vl-steps">
            <div><span>01</span><p><strong>Choose what you need</strong><small>Pick a service and tell us a little about it.</small></p></div>
            <div><span>02</span><p><strong>See your next step</strong><small>Get clear information to help you move forward.</small></p></div>
            <div><span>03</span><p><strong>Stay connected</strong><small>Keep your experience simple and in one place.</small></p></div>
          </div>
        </div>
      </section>

      <section className="vl-services">
        <div className="vl-section-top">
          <div><span className="vl-eyebrow">ONE PLATFORM, MORE POSSIBILITIES</span><h2>Everyday movement.<br />Made easier.</h2></div>
          <p>Useful services that bring people, commerce and logistics closer together.</p>
        </div>
        <div className="vl-highlight-grid">
          {serviceHighlights.map(({ icon: Icon, title, copy }, i) => (
            <article className="vl-highlight" key={title}><span className="vl-highlight-no">0{i + 1}</span><Icon size={26} strokeWidth={1.5} /><h3>{title}</h3><p>{copy}</p></article>
          ))}
        </div>
      </section>

      <section className="vl-store">
        <div className="vl-store-copy"><span className="vl-eyebrow">THE VERILYFT STORE</span><h2>Find something<br />worth bringing home.</h2><p>Explore products, discover something useful and shop through our online store.</p><Link href="/products" className="vl-button vl-button-light">Explore the store <ArrowUpRight size={18} /></Link></div>
        <div className="vl-store-art" aria-hidden="true"><div className="vl-store-sun" /><div className="vl-store-box box-a"><Package size={55} /></div><div className="vl-store-box box-b"><ShoppingBag size={39} /></div><div className="vl-store-route"><span /><span /><span /></div><span className="vl-store-art-label">DISCOVER · SHOP · RECEIVE</span></div>
      </section>

      <section className="vl-about">
        <div><span className="vl-eyebrow">BEYOND BORDERS</span><h2>Built around the<br />way life moves.</h2></div>
        <div className="vl-about-copy"><p>VeriLyft is building a connected logistics and commerce experience—bringing everyday services together with a focus on convenience, clarity and trust.</p><Link href="/about" className="vl-text-link">Get to know us <ArrowRight size={17} /></Link></div>
      </section>

      <section className="vl-contact">
        <div><span className="vl-eyebrow">LET’S MOVE FORWARD</span><h2>Have a question?<br /><em>We’re here to help.</em></h2></div>
        <div className="vl-contact-action"><p>Talk to our team about VeriLyft services, partnerships or how we can help.</p><Link href="/contact" className="vl-button vl-button-light">Contact VeriLyft <ArrowUpRight size={18} /></Link></div>
      </section>

      <footer className="vl-footer">
        <div className="vl-footer-main"><Link href="/" className="vl-footer-brand"><span className="vl-footer-brand-lockup"><Image src="/logo.svg" alt="" width={38} height={32} /><strong>VERILYFT</strong></span><span>Beyond Borders.</span></Link><p>Simple. Convenient. Connected.</p><div className="vl-footer-links"><div><strong>Explore</strong><Link href="/products">Online store</Link><Link href="/about">About us</Link><Link href="/contact">Contact</Link></div><div><strong>Get started</strong><button onClick={() => openJourney('send')}>Send an item</button><button onClick={() => openJourney('quote')}>Get a quote</button><Link href="/account/sign-in">Sign in</Link></div><div><strong>Account</strong><Link href="/account/register">Create account</Link><Link href="/cart">Shopping cart</Link><Link href="/pudo-partner/register">Become a PUDO partner</Link></div></div></div>
        <div className="vl-footer-bottom"><span>© {new Date().getFullYear()} VeriLyft. All rights reserved.</span><span>Move what matters.</span></div>
      </footer>

      {journey && <div className="vl-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) closeJourney(); }}>
        <section className="vl-modal" role="dialog" aria-modal="true" aria-labelledby="vl-modal-title">
          <button className="vl-modal-close" onClick={closeJourney} aria-label="Close"><X size={20} /></button>
          <div className="vl-modal-heading"><span className="vl-eyebrow">VERILYFT SERVICE PREVIEW</span><h2 id="vl-modal-title">{journey === 'send' ? 'Send an item' : journey === 'pickup' ? 'Request a pickup' : journey === 'quote' ? 'Get an estimate' : 'Track an item'}</h2><p>{journey === 'track' ? 'See a brief shipment update. Sign in or create an account to follow the full journey.' : 'This is a demonstration only. Nothing will be booked, charged or saved.'}</p></div>
          {result ? <div className="vl-demo-result"><span className="vl-result-icon"><CheckCircle2 size={28} /></span><h3>{journey === 'track' ? 'Your shipment update' : journey === 'quote' ? 'Your route estimate' : journey === 'send' ? 'Continue to send your item' : 'Your details look good'}</h3>
            {journey === 'quote' ? <><div className="vl-quote-estimate-card"><small>ESTIMATED ROAD DISTANCE</small><strong>{quoteEstimate?.distanceKm?.toLocaleString('en-NG', { maximumFractionDigits: 1 })} km</strong><div className="vl-estimate-pudo-pair"><span><small>ORIGIN PUDO</small><strong>{quoteEstimate?.origin?.pudo?.name ?? '—'}</strong><small>{quoteEstimate?.origin?.pudo ? quoteEstimate.origin.pudo.city + ', ' + quoteEstimate.origin.pudo.state : ''}</small></span><span><small>DESTINATION PUDO</small><strong>{quoteEstimate?.destination?.pudo?.name ?? '—'}</strong><small>{quoteEstimate?.destination?.pudo ? quoteEstimate.destination.pudo.city + ', ' + quoteEstimate.destination.pudo.state : ''}</small></span></div><small>INDICATIVE INTERCITY TRANSPORT COMPONENT</small><strong className="vl-estimate">{quoteEstimate ? new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(quoteEstimate.estimatedTransportNgn) : '—'}</strong></div><p className="vl-demo-disclaimer">{quoteEstimate?.note} This is an estimate only, not a payable quotation.</p></> : journey === 'track' ? <><p className="vl-tracking-reference">Tracking reference <strong>{trackingPreview?.shipmentReference}</strong></p><div className="vl-public-tracking-status"><span className="vl-public-tracking-dot" /><div><small>Latest shipment update</small><strong>{trackingPreview?.latestUpdate}</strong><small>{trackingPreview?.lastUpdatedAt ? new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(trackingPreview.lastUpdatedAt)) : 'Update time unavailable'}</small></div></div><p className="vl-demo-disclaimer">This is a brief tracking preview. Sign in or create an account with the recipient email address supplied by the sender to view the full shipment journey.</p><div className="vl-tracking-gate vl-journey-auth-gate"><Link href={`/account/sign-in?next=${encodeURIComponent(`/account/shipment-history?reference=${trackingPreview?.shipmentReference ?? ''}`)}`} className="vl-button vl-button-dark">Sign in to view full tracking <ArrowRight size={17} /></Link><Link href={`/account/register?next=${encodeURIComponent(`/account/shipment-history?reference=${trackingPreview?.shipmentReference ?? ''}`)}`} className="vl-tracking-create">Create an account <ArrowRight size={16} /></Link></div></> : journey === 'send' ? <p>Your details are ready. Sign in or create an account to continue in your shipment workspace. We’ll carry your sender details, selected cities and item measurements into the booking form.</p> : <p>Your information has only been checked in this page preview. No request or booking has been created.</p>}
            {(journey === 'send' || journey === 'quote') && <div className="vl-tracking-gate vl-journey-auth-gate"><Link href={SIGN_IN_TO_SHIPMENT} className="vl-button vl-button-dark">Sign in to continue <ArrowRight size={17} /></Link><Link href={REGISTER_TO_SHIPMENT} className="vl-tracking-create">Create an account <ArrowUpRight size={16} /></Link></div>}
            {journey !== 'send' && journey !== 'quote' && <button className="vl-button vl-button-dark" onClick={closeJourney}>Close preview <ArrowRight size={17} /></button>}
          </div> : <form className="vl-demo-form" onSubmit={submitDemo}>
            {journey === 'track' ? <><label>Tracking reference<input required value={trackingRef} onChange={(e) => setTrackingRef(e.target.value.toUpperCase())} placeholder="e.g. VLY-20261203-ABC234" maxLength={19} autoCapitalize="characters" autoComplete="off" /></label>{trackingError && <p className="vl-tracking-error" role="alert">{trackingError}</p>}</> : <>
              {quoteError && <p className="vl-tracking-error" role="alert">{quoteError}</p>}
              <div className="vl-form-row"><label>{journey === 'pickup' ? 'Your name' : 'Full name'}<input name="fullName" required minLength={2} placeholder="Enter your name" /></label><label>Phone number<input name="phone" required type="tel" minLength={7} placeholder="+234 ..." /></label></div>
              <label>Email address<input name="email" required type="email" placeholder="you@example.com" /></label>
              {journey !== 'pickup' && <div className="vl-form-row vl-location-row"><NigerianLocationField variant="landing" label="From" placeholder="Start typing a Nigerian city" onChange={setOriginLocation} /><NigerianLocationField variant="landing" label="To" placeholder="Start typing a Nigerian city" onChange={setDestinationLocation} /></div>}
              {journey === 'pickup' && <><label>Pickup location<input required placeholder="Enter pickup address or area" /></label><label>Preferred collection date<input required type="date" min={new Date().toISOString().split('T')[0]} /></label></>}
              {(journey === 'send' || journey === 'quote') && <>
                <label>Item type<select required value={itemType} onChange={(event) => setItemType(event.target.value)}><option value="" disabled>Select item</option><option value="Document">Document</option><option value="Parcel">Parcel</option><option value="Box or package">Box or package</option><option value="Other">Other</option></select></label>
                <div className="vl-package-options">
                  <label>Approximate weight (kg)<input required type="number" min="0.1" max="100000" step="0.1" value={weightKg} onChange={(event) => setWeightKg(event.target.value)} placeholder="e.g. 2.5" /></label>
                  <span>Enter approximate dimensions in centimetres. Package estimates use the greater of actual and volumetric weight. Documents use the per-kilometre rate; these measurements are carried into the booking for handling.</span>
                  <div className="vl-form-row vl-custom-dimensions">
                    <label>Length (cm)<input required type="number" min="1" step="0.1" value={lengthCm} onChange={(event) => setLengthCm(event.target.value)} placeholder="Length" /></label>
                    <label>Width (cm)<input required type="number" min="1" step="0.1" value={widthCm} onChange={(event) => setWidthCm(event.target.value)} placeholder="Width" /></label>
                    <label>Height (cm)<input required type="number" min="1" step="0.1" value={heightCm} onChange={(event) => setHeightCm(event.target.value)} placeholder="Height" /></label>
                  </div>
                </div>
              </>}
            </>}
            <button className="vl-button vl-button-dark vl-form-submit" type="submit" disabled={(journey === 'track' && trackingLoading) || (journey === 'quote' && quoteLoading)}>{journey === 'track' ? trackingLoading ? 'Checking reference…' : 'Preview shipment update' : journey === 'quote' ? quoteLoading ? 'Calculating road distance…' : 'Calculate route & estimate' : journey === 'send' ? 'Continue to account access' : 'Preview details'} <ArrowUpRight size={18} /></button>
            <small className="vl-form-footnote"><ShieldCheck size={14} /> {journey === 'track' ? 'Limited public preview · Full tracking requires an account.' : journey === 'quote' ? 'Live road-distance estimate · Not a payable quotation.' : journey === 'send' ? 'Your details are carried into the secure shipment workspace after sign-in.' : 'Demo only · Your entries are not sent to a server or stored.'}</small>
          </form>}
        </section>
      </div>}
    </main>
  );
}
