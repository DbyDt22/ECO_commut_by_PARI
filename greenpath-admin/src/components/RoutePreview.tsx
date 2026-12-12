// Small live map of the road route between two places, with distance and
// driving time from the backend's own router (the same one trips use).
import { useEffect, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CircleMarker, MapContainer, Polyline, TileLayer, useMap } from 'react-leaflet';
import { api, type GeoPoint } from '../lib/api';
import { formatDistance } from '../lib/format';
import { IconBus } from './icons';

type RouteResponse =
  | { found: true; distanceMeters: number; timeSeconds: number; path: GeoPoint[]; source?: string }
  | { found: false; message?: string };

function Fit({ points }: { points: GeoPoint[] }) {
  const map = useMap();
  const key = points.map((p) => `${p.lat},${p.lng}`).join('|');
  useEffect(() => {
    if (points.length === 0) return;
    map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [24, 24], maxZoom: 15 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

export default function RoutePreview({ origin, destination }: { origin: GeoPoint | null; destination: GeoPoint | null }) {
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!origin || !destination) {
      setRoute(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<RouteResponse>('/api/route', { method: 'POST', body: { origin, destination, weight: 'time' } })
      .then((r) => !cancelled && setRoute(r))
      .catch(() => !cancelled && setRoute({ found: false }))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [origin, destination]);

  if (!origin || !destination) {
    return <div className="route-preview empty-preview">Choose where the shuttle starts and ends to see the route.</div>;
  }

  const path = route?.found ? route.path : [origin, destination];
  const line = path.map((p) => [p.lat, p.lng] as [number, number]);

  return (
    <div className="route-preview">
      <div className="route-map">
        <MapContainer center={[origin.lat, origin.lng]} zoom={13} zoomControl={false} attributionControl={false} style={{ height: '100%', width: '100%' }}>
          <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
          <Fit points={path} />
          <Polyline positions={line} pathOptions={{ color: '#006052', weight: 5, opacity: 0.9, dashArray: route?.found ? undefined : '8 8' }} />
          <CircleMarker center={[origin.lat, origin.lng]} radius={7} pathOptions={{ color: '#006052', weight: 3, fillColor: '#fff', fillOpacity: 1 }} />
          <CircleMarker center={[destination.lat, destination.lng]} radius={7} pathOptions={{ color: '#fff', weight: 3, fillColor: '#006052', fillOpacity: 1 }} />
        </MapContainer>
      </div>
      <div className="route-info">
        <IconBus size={16} />
        <span className="strong">
          {loading
            ? 'Finding the road route…'
            : route?.found
              ? `${formatDistance(route.distanceMeters)} · ~${Math.max(1, Math.round(route.timeSeconds / 60))} min`
              : 'No road route found — check the places'}
        </span>
        <span className="muted small" style={{ marginLeft: 'auto' }}>road route · OpenStreetMap</span>
      </div>
    </div>
  );
}
