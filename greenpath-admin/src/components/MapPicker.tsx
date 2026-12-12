// "Pick on map" for a place field — the web version of the mobile app's map
// picker. Click anywhere in Sri Lanka to drop the pin; its address comes
// from the backend's reverse geocoder (the same one the app uses).
import { useEffect, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { api, type GeoPoint } from '../lib/api';
import type { Place } from './PlaceSearch';
import { IconClose } from './icons';

const SRI_LANKA_CENTER: [number, number] = [7.87, 80.77];
// Keeps panning roughly within Sri Lanka and its coast.
const SRI_LANKA_BOUNDS = L.latLngBounds([5.7, 79.3], [10.0, 82.1]);

type GeocodeResult = { name: string; address: string; lat: number; lng: number };

function ClickToPick({ onPick }: { onPick: (point: GeoPoint) => void }) {
  useMapEvents({ click: (e) => onPick({ lat: e.latlng.lat, lng: e.latlng.lng }) });
  return null;
}

function FlyTo({ point }: { point: GeoPoint | null }) {
  const map = useMap();
  useEffect(() => {
    if (point) map.setView([point.lat, point.lng], Math.max(map.getZoom(), 14));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [point?.lat, point?.lng, map]);
  return null;
}

export default function MapPicker({
  title,
  initial,
  onClose,
  onPick,
}: {
  title: string;
  initial: Place | null;
  onClose: () => void;
  onPick: (place: Place) => void;
}) {
  const [point, setPoint] = useState<GeoPoint | null>(initial?.point ?? null);
  const [place, setPlace] = useState<Place | null>(initial);
  const [looking, setLooking] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function pick(next: GeoPoint) {
    setPoint(next);
    setPlace(null);
    setLooking(true);
    try {
      const data = await api<{ results: GeocodeResult[] }>(
        `/api/reverse-geocode?lat=${next.lat.toFixed(6)}&lng=${next.lng.toFixed(6)}`,
      );
      const top = data.results[0];
      setPlace({ name: top?.name || 'Dropped pin', address: top?.address, point: next });
    } catch {
      setPlace({ name: `${next.lat.toFixed(5)}, ${next.lng.toFixed(5)}`, point: next });
    } finally {
      setLooking(false);
    }
  }

  return (
    <div className="map-picker-layer" role="dialog" aria-modal="true" aria-label={title}>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="map-picker">
        <div className="map-picker-head">
          <div>
            <div className="card-title">{title}</div>
            <div className="muted small">Click anywhere on the map to drop the pin.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose size={18} />
          </button>
        </div>
        <div className="map-picker-map">
          <MapContainer
            center={initial ? [initial.point.lat, initial.point.lng] : SRI_LANKA_CENTER}
            zoom={initial ? 14 : 8}
            minZoom={7}
            maxBounds={SRI_LANKA_BOUNDS}
            maxBoundsViscosity={0.8}
            style={{ height: '100%', width: '100%', cursor: 'crosshair' }}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            <ClickToPick onPick={pick} />
            <FlyTo point={point} />
            {point ? (
              <CircleMarker center={[point.lat, point.lng]} radius={9} pathOptions={{ color: '#fff', weight: 3, fillColor: '#006052', fillOpacity: 1 }} />
            ) : null}
          </MapContainer>
        </div>
        <div className="map-picker-foot">
          <div className="picker-text">
            {looking ? (
              <span className="muted">Finding the address…</span>
            ) : place ? (
              <>
                <div className="strong">{place.name}</div>
                {place.address ? <div className="muted small">{place.address}</div> : null}
              </>
            ) : (
              <span className="muted">No place chosen yet.</span>
            )}
          </div>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!place || looking} onClick={() => place && onPick(place)}>
            Use this place
          </button>
        </div>
      </div>
    </div>
  );
}
