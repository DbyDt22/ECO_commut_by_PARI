import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useNow, usePolling } from '../lib/hooks';
import { useConnected, useRealtimeMessages, useWatchTrips } from '../lib/realtime';
import { formatDistance, placeName, timeAgo } from '../lib/format';
import type { AlertLevel, LiveTrip } from '../lib/types';
import TripMap, { type MapTrip } from '../components/TripMap';
import { Connection, Empty, ErrorBox, LevelPill, Loading, PageHead, SeatMeter } from '../components/ui';

type LivePosition = { lat: number; lng: number; deviationMeters: number | null; recordedAt: string; stage: 'normal' | AlertLevel };

export default function LiveMap() {
  const connected = useConnected();
  const now = useNow();
  const live = useApi<{ trips: LiveTrip[] }>('/api/admin/live');
  const [positions, setPositions] = useState<Record<string, LivePosition>>({});
  const [selected, setSelected] = useState<string | null>(null);
  usePolling(live.reload, 20_000); // picks up trips that start or finish

  const trips = useMemo(() => live.data?.trips ?? [], [live.data]);
  useWatchTrips(trips.map((t) => t.id));

  useRealtimeMessages((m) => {
    if (m.type === 'location') {
      setPositions((p) => ({ ...p, [m.tripId]: { lat: m.lat, lng: m.lng, deviationMeters: m.deviationMeters, recordedAt: m.recordedAt, stage: m.stage } }));
    } else if (m.type === 'trip_status' || m.type === 'safety_alert' || m.type === 'alert_updated' || m.type === 'back_on_route') {
      if (m.type === 'back_on_route') {
        setPositions((p) => (p[m.tripId] ? { ...p, [m.tripId]: { ...p[m.tripId], stage: 'normal' } } : p));
      }
      live.reload();
    }
  });

  const mapTrips: MapTrip[] = useMemo(
    () =>
      trips.map((t) => {
        const pos = positions[t.id];
        const vehicle = pos ?? t.lastLocation;
        return {
          id: t.id,
          label: t.vehiclePlate,
          routePath: t.routePath,
          origin: t.origin,
          destination: t.destination,
          vehicle: vehicle ? { lat: vehicle.lat, lng: vehicle.lng } : null,
          // "Now" comes from the live GPS stream; before the first live
          // ping, fall back to the most serious alert still open.
          stage: pos ? pos.stage : t.highestOpenAlert ?? 'normal',
        };
      }),
    [trips, positions],
  );

  if (live.loading && !live.data) return <Loading />;

  return (
    <>
      <PageHead
        title="Live map"
        sub={`${trips.length} trip${trips.length === 1 ? '' : 's'} on the road · positions stream in as drivers share GPS`}
        right={<Connection connected={connected} />}
      />
      <ErrorBox message={live.error} />
      <div className="map-layout">
        <div className="map">
          <TripMap trips={mapTrips} selectedId={selected} onSelect={setSelected} />
        </div>
        <div className="side-list stack">
          {trips.length === 0 ? (
            <div className="card">
              <Empty>No trips are running right now. When a driver taps “Start trip”, it appears here.</Empty>
            </div>
          ) : (
            trips.map((t) => {
              const pos = positions[t.id] ?? t.lastLocation;
              const stage = mapTrips.find((m) => m.id === t.id)?.stage ?? 'normal';
              return (
                <div
                  key={t.id}
                  className={`trip-tile ${selected === t.id ? 'selected' : ''}`}
                  onClick={() => setSelected(selected === t.id ? null : t.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                    <span className="strong">{t.vehiclePlate}</span>
                    <span style={{ display: 'flex', gap: 6 }}>
                      {t.openAlerts ? <span className="pill open">{t.openAlerts} open alert{t.openAlerts > 1 ? 's' : ''}</span> : null}
                      {stage === 'normal' ? <span className="pill resolved">On route</span> : <LevelPill level={stage} />}
                    </span>
                  </div>
                  <div className="muted small" style={{ margin: '4px 0 8px' }}>
                    {placeName(t.origin)} → {placeName(t.destination)} · {t.driverName}
                  </div>
                  <SeatMeter booked={t.seatsBooked} capacity={t.seatCapacity} />
                  <div className="muted small" style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between' }}>
                    <span>
                      {pos ? `GPS ${timeAgo(pos.recordedAt, now)}` : 'Waiting for first GPS fix'}
                      {pos?.deviationMeters != null ? ` · ${formatDistance(pos.deviationMeters)} from route` : ''}
                    </span>
                    <Link to={`/trips/${t.id}`} onClick={(e) => e.stopPropagation()}>Details</Link>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
