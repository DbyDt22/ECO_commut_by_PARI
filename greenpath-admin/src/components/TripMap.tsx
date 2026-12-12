// Real web map (Leaflet + OpenStreetMap tiles) — unlike the mobile app in
// Expo Go, a browser can show proper maps. Draws each trip's planned route,
// its start/end, and the live vehicle position coloured by safety stage.
import { Fragment, useEffect } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CircleMarker, MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap } from 'react-leaflet';
import type { GeoPoint } from '../lib/api';
import type { AlertLevel } from '../lib/types';

export type MapTrip = {
  id: string;
  label: string;
  routePath: GeoPoint[];
  origin: GeoPoint;
  destination: GeoPoint;
  vehicle: GeoPoint | null;
  stage: 'normal' | AlertLevel;
  // Module 4: the path actually driven (admin-only GPS track), drawn dashed.
  track?: GeoPoint[];
};

const STAGE_COLOR: Record<MapTrip['stage'], string> = {
  normal: '#006052',
  warning: '#C98A00',
  admin_alert: '#D9620B',
  sos: '#C62828',
};

const COLOMBO: [number, number] = [6.915, 79.87];

function vehicleIcon(color: string, selected: boolean) {
  return L.divIcon({
    className: '',
    html: `<div class="vehicle-marker" style="background:${color};${selected ? 'transform:scale(1.25);' : ''}">▲</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

// Fits the view to all routes once (and again when the selection changes).
function FitBounds({ trips, selectedId }: { trips: MapTrip[]; selectedId?: string | null }) {
  const map = useMap();
  const key = `${trips.map((t) => t.id).join(',')}|${selectedId ?? ''}`;
  useEffect(() => {
    const focus = selectedId ? trips.filter((t) => t.id === selectedId) : trips;
    const points = focus.flatMap((t) => [
      ...(t.routePath.length ? t.routePath : [t.origin, t.destination]),
      ...(t.vehicle ? [t.vehicle] : []),
    ]);
    if (points.length === 0) return;
    map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [40, 40], maxZoom: 15 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

export default function TripMap({
  trips,
  selectedId,
  onSelect,
}: {
  trips: MapTrip[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  return (
    <MapContainer center={COLOMBO} zoom={13} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitBounds trips={trips} selectedId={selectedId} />
      {trips.map((trip) => {
        const color = STAGE_COLOR[trip.stage];
        const selected = trip.id === selectedId;
        const line = (trip.routePath.length >= 2 ? trip.routePath : [trip.origin, trip.destination]).map(
          (p) => [p.lat, p.lng] as [number, number],
        );
        return (
          <Fragment key={trip.id}>
            <Polyline
              positions={line}
              pathOptions={{ color, weight: selected ? 7 : 5, opacity: selectedId && !selected ? 0.35 : 0.85, dashArray: trip.routePath.length >= 2 ? undefined : '8 8' }}
              eventHandlers={{ click: () => onSelect?.(trip.id) }}
            />
            {trip.track && trip.track.length >= 2 ? (
              <Polyline
                positions={trip.track.map((p) => [p.lat, p.lng] as [number, number])}
                pathOptions={{ color: '#1F2A27', weight: 3, opacity: 0.8, dashArray: '4 6' }}
              />
            ) : null}
            <CircleMarker center={[trip.origin.lat, trip.origin.lng]} radius={6} pathOptions={{ color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 }} />
            <CircleMarker center={[trip.destination.lat, trip.destination.lng]} radius={6} pathOptions={{ color, weight: 3, fillColor: '#fff', fillOpacity: 1 }} />
            {trip.vehicle ? (
              <Marker
                position={[trip.vehicle.lat, trip.vehicle.lng]}
                icon={vehicleIcon(color, selected)}
                eventHandlers={{ click: () => onSelect?.(trip.id) }}
              >
                <Tooltip direction="top" offset={[0, -14]} permanent className="vehicle-label">
                  {trip.label}
                </Tooltip>
              </Marker>
            ) : null}
          </Fragment>
        );
      })}
    </MapContainer>
  );
}
