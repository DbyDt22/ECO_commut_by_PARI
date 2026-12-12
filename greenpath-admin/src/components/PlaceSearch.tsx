// Place field: type to search (backend geocoder, Sri Lanka), or pick a
// common Colombo landmark when the field is empty.
import { useEffect, useRef, useState } from 'react';
import { api, type GeoPoint } from '../lib/api';
import { LANDMARKS } from '../lib/format';
import { IconMap, IconPin } from './icons';
import MapPicker from './MapPicker';

export type Place = { name: string; address?: string; point: GeoPoint };

type GeocodeResult = { name: string; address: string; lat: number; lng: number };

export default function PlaceSearch({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: Place | null;
  onChange: (place: Place | null) => void;
  placeholder: string;
}) {
  const [text, setText] = useState(value?.name ?? '');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setText(value?.name ?? '');
  }, [value]);

  // Search after the admin stops typing (the geocoder is rate-limited).
  useEffect(() => {
    const query = text.trim();
    if (!open || query.length < 2 || query === value?.name) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const data = await api<{ results: GeocodeResult[] }>(`/api/geocode?q=${encodeURIComponent(query)}`);
        if (!cancelled) {
          setResults(data.results.map((r) => ({ name: r.name, address: r.address, point: { lat: r.lat, lng: r.lng } })));
        }
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text, open, value?.name]);

  // Close the list when clicking elsewhere.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const showLandmarks = text.trim().length < 2;
  const options: Place[] = showLandmarks ? LANDMARKS.map((l) => ({ name: l.name, point: l.point })) : results;

  function choose(place: Place) {
    onChange(place);
    setText(place.name);
    setOpen(false);
  }

  return (
    <div className="field" ref={boxRef}>
      <label className="field-label">{label}</label>
      <div className="place-row">
      <div className="place-input">
        <IconPin size={18} />
        <input
          value={text}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            if (value) onChange(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && options[0]) {
              e.preventDefault();
              choose(options[0]);
            }
            if (e.key === 'Escape') setOpen(false);
          }}
          aria-label={label}
        />
      </div>
        <button
          type="button"
          className="map-btn"
          title="Pick on map"
          aria-label={`Pick ${label.toLowerCase()} on the map`}
          onClick={() => {
            setOpen(false);
            setMapOpen(true);
          }}
        >
          <IconMap size={20} />
        </button>
      </div>
      {mapOpen ? (
        <MapPicker
          title={`${label}: pick on map`}
          initial={value}
          onClose={() => setMapOpen(false)}
          onPick={(place) => {
            setMapOpen(false);
            choose(place);
          }}
        />
      ) : null}
      {open && (options.length > 0 || searching || !showLandmarks) ? (
        <div className="suggestions" role="listbox">
          {showLandmarks ? (
            <div className="suggestions-head">Type any place in Sri Lanka · or pick a common place</div>
          ) : null}
          {searching && options.length === 0 ? <div className="suggestion muted">Searching…</div> : null}
          {!searching && !showLandmarks && options.length === 0 ? (
            <div className="suggestion muted">No places found — try another name.</div>
          ) : null}
          {options.map((place) => (
            <button
              type="button"
              key={`${place.name}-${place.point.lat}-${place.point.lng}`}
              className="suggestion"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(place)}
            >
              <span className="strong">{place.name}</span>
              {place.address ? <span className="muted small">{place.address}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
