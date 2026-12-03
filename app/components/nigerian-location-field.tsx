'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { MapPin, LoaderCircle, ChevronDown } from 'lucide-react';
import { NIGERIAN_STATES } from '@/lib/geo/nigeria-location';

type NigerianLocation = { city: string; state: string; country: 'Nigeria' };

export default function NigerianLocationField({
  label,
  placeholder,
  initialValue,
  onChange,
  variant = 'workspace',
}: {
  label: string;
  placeholder: string;
  initialValue?: NigerianLocation | null;
  onChange?: (location: NigerianLocation) => void;
  variant?: 'workspace' | 'landing';
}) {
  const [locations, setLocations] = useState<NigerianLocation[]>([]);
  const [query, setQuery] = useState(initialValue?.city ?? '');
  const [selected, setSelected] = useState<NigerianLocation | null>(initialValue ?? null);
  const [selectedState, setSelectedState] = useState(initialValue?.state?.replace(/\s+state$/i, '') ?? '');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  useEffect(() => {
    let active = true;
    fetch('/api/locations/nigeria')
      .then((response) => {
        if (!response.ok) throw new Error('Location lookup unavailable');
        return response.json();
      })
      .then((data: { locations?: NigerianLocation[] }) => {
        if (active) setLocations(data.locations ?? []);
      })
      .catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    function closeOnOutside(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, []);

  const suggestions = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (term.length < 2) return [];
    return locations
      .filter((item) => {
        const itemState = item.state.replace(/\s+state$/i, '').toLocaleLowerCase();
        if (variant === 'landing') {
          return itemState === selectedState.toLocaleLowerCase() && item.city.toLocaleLowerCase().includes(term);
        }
        return item.city.toLocaleLowerCase().includes(term) || item.state.toLocaleLowerCase().includes(term);
      })
      .sort((a, b) => a.city.localeCompare(b.city))
      .slice(0, 8);
  }, [locations, query, variant, selectedState]);

  function choose(location: NigerianLocation) {
    const chosen = variant === 'landing' ? { ...location, state: selectedState } : location;
    setSelected(chosen);
    setQuery(location.city);
    setOpen(false);
    setActiveIndex(0);
    onChange?.(chosen);
    if (inputRef.current) {
      inputRef.current.dataset.locationValid = 'true';
      inputRef.current.setCustomValidity('');
    }
  }

  function edit(value: string) {
    setQuery(value);
    setSelected(null);
    setOpen(true);
    setActiveIndex(0);
    onChange?.({ city: '', state: variant === 'landing' ? selectedState : '', country: 'Nigeria' });
    if (inputRef.current) {
      inputRef.current.dataset.locationValid = 'false';
      inputRef.current.setCustomValidity('');
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && suggestions.length) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex(index => (index + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp' && suggestions.length) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex(index => (index - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter' && open && suggestions.length) {
      event.preventDefault();
      choose(suggestions[activeIndex] ?? suggestions[0]);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div className={`vl-location-field${variant === 'landing' ? ' vl-location-field--landing' : ''}`} ref={rootRef}>
      {variant === 'landing' ? (
        <>
          <div className="vl-location-meta vl-location-meta--landing-select">
            <label>State
              <select value={selectedState} onChange={(event) => {
                const nextState = event.target.value;
                setSelectedState(nextState);
                setSelected(null);
                setQuery('');
                setOpen(false);
                onChange?.({ city: '', state: nextState, country: 'Nigeria' });
              }} required>
                <option value="">Select state</option>
                {NIGERIAN_STATES.map((state) => <option key={state} value={state}>{state}</option>)}
              </select>
            </label>
            <label className="vl-location-city-label">
              {label} · City
              <span className="vl-location-input-wrap">
                <MapPin size={15} aria-hidden="true" />
                <input ref={inputRef} data-location-input="true" data-location-valid={selected ? 'true' : 'false'}
                  required autoComplete="off" value={query} placeholder={selectedState ? placeholder : 'Select a state first'}
                  disabled={!selectedState}
                  onFocus={() => setOpen(true)} onChange={(event) => edit(event.target.value)} onKeyDown={handleKeyDown}
                  onBlur={() => { if (!selected && query.trim()) inputRef.current?.setCustomValidity('Select a city from the suggestions.'); }}
                  role="combobox" aria-expanded={open && suggestions.length > 0} aria-controls={listboxId} aria-autocomplete="list" />
                {loading && <LoaderCircle className="vl-location-spinner" size={15} aria-label="Loading locations" />}
              </span>
            </label>
          </div>
          {open && selectedState && query.trim().length >= 2 && (
            <div id={listboxId} className="vl-location-suggestions" role="listbox" aria-label={`${label} city suggestions`}>
              {suggestions.length ? suggestions.map((item) => (
                <button type="button" role="option" aria-selected={selected?.city === item.city && selected?.state === selectedState}
                  key={`${item.city}-${item.state}`} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item)}>
                  <strong>{item.city}</strong><span>{selectedState}</span>
                </button>
              )) : <p>{loading ? 'Loading Nigerian cities…' : loadError ? 'Location list is temporarily unavailable. Please try again shortly.' : 'No matching city found in this state. Try another spelling.'}</p>}
            </div>
          )}
          {selected && <span className="vl-location-confirmed">Location selected · {selected.city}, {selected.state}</span>}
        </>      ) : (
        <>
          <div className="vl-location-grid">
            <label className="vl-location-city-label">
              <span>{label} · City</span>
              <span className="vl-location-input-wrap">
                <MapPin size={15} aria-hidden="true" />
                <input ref={inputRef} data-location-input="true" data-location-valid={selected ? 'true' : 'false'}
                  required autoComplete="off" value={query} placeholder={placeholder}
                  onFocus={() => setOpen(true)} onChange={(event) => edit(event.target.value)} onKeyDown={handleKeyDown}
                  onBlur={() => { if (!selected && query.trim()) inputRef.current?.setCustomValidity('Select a city from the suggestions.'); }}
                  role="combobox" aria-expanded={open && suggestions.length > 0} aria-controls={listboxId} aria-autocomplete="list" />
                {loading ? <LoaderCircle className="vl-location-spinner" size={15} aria-label="Loading locations" /> : <ChevronDown size={15} aria-hidden="true" />}
              </span>
            </label>
            <label className="vl-location-readonly"><span>State</span><input readOnly value={selected?.state ?? ''} placeholder="Auto-filled" aria-label="State (automatically filled)" /></label>
            <label className="vl-location-readonly"><span>Country</span><input readOnly value={selected?.country ?? ''} placeholder="Nigeria" aria-label="Country (automatically filled)" /></label>
          </div>
          {open && query.trim().length >= 2 && (
            <div id={listboxId} className="vl-location-suggestions" role="listbox" aria-label={`${label} city suggestions`}>
              {suggestions.length ? suggestions.map((item, index) => (
                <button type="button" role="option" aria-selected={activeIndex === index}
                  className={activeIndex === index ? 'is-active' : ''} key={`${item.city}-${item.state}`}
                  onMouseEnter={() => setActiveIndex(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item)}>
                  <span><strong>{item.city}</strong><small>{item.state}, Nigeria</small></span><MapPin size={15} aria-hidden="true" />
                </button>
              )) : <p>{loading ? 'Loading Nigerian cities…' : loadError ? 'Location suggestions are temporarily unavailable. Please try again shortly.' : 'No matching city found. Try another spelling.'}</p>}
            </div>
          )}
          {selected && <span className="vl-location-confirmed">Location selected · {selected.state}, Nigeria</span>}
        </>
      )}
    </div>
  );
}
