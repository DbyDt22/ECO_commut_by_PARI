import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type GeoPoint } from '../lib/api';
import { useApi, useNow } from '../lib/hooks';
import { useRealtimeMessages, useWatchTrips } from '../lib/realtime';
import { formatDateTime, formatDistance, formatTime, placeName, timeAgo } from '../lib/format';
import type { AdminTrip, AlertLevel, Passenger, SafetyAlert, TripTrack } from '../lib/types';
import AlertCard from '../components/AlertCard';
import FareSplit from '../components/FareSplit';
import TripMap from '../components/TripMap';
import { Avatar, Empty, ErrorBox, Loading, PageHead, SeatMeter, StatusPill } from '../components/ui';
import { IconChevronLeft } from '../components/icons';

type Detail = {
  trip: AdminTrip & { routePath: GeoPoint[]; stops: GeoPoint[] };
  passengers: Passenger[];
  alerts: SafetyAlert[];
  lastLocation: { lat: number; lng: number; recordedAt: string } | null;
};

export default function TripDetail() {
  const { id = '' } = useParams();
  const now = useNow();
  const { data, error, loading, reload } = useApi<Detail>(`/api/admin/trips/${id}`);
  const [position, setPosition] = useState<{ point: GeoPoint; recordedAt: string; stage: 'normal' | AlertLevel } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  // Module 4: the driven GPS track (admin-only endpoint) + live points since load.
  const started = Boolean(data?.trip.startedAt);
  const track = useApi<TripTrack>(started ? `/api/admin/trips/${id}/track` : null);
  const [liveTrail, setLiveTrail] = useState<GeoPoint[]>([]);

  const live = data?.trip.status === 'in_progress';
  useWatchTrips(live ? [id] : []);
  useRealtimeMessages((m) => {
    if (m.type === 'location' && m.tripId === id) {
      setPosition({ point: { lat: m.lat, lng: m.lng }, recordedAt: m.recordedAt, stage: m.stage });
      setLiveTrail((t) => [...t.slice(-499), { lat: m.lat, lng: m.lng }]);
    } else if (
      (m.type === 'trip_status' && m.tripId === id) ||
      ((m.type === 'safety_alert' || m.type === 'alert_updated') && m.alert.tripId === id)
    ) {
      reload();
    }
  });

  async function cancelTrip() {
    if (!data) return;
    const people = data.passengers.length;
    if (!window.confirm(`Cancel this trip?${people ? ` ${people} booking${people > 1 ? 's' : ''} will be cancelled too.` : ''}`)) return;
    setBusy(true);
    setActionError('');
    try {
      await api(`/api/admin/trips/${id}/cancel`, { method: 'POST' });
      await reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not cancel.');
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox message={error || 'Trip not found.'} />;

  const { trip, passengers, alerts } = data;
  const vehicle = position?.point ?? (data.lastLocation ? { lat: data.lastLocation.lat, lng: data.lastLocation.lng } : null);
  const lastSeen = position?.recordedAt ?? data.lastLocation?.recordedAt ?? null;
  const openLevel = alerts.find((a) => a.status !== 'resolved')?.level ?? null;
  const seated = passengers.filter((p) => p.status === 'confirmed');
  const waiting = passengers.filter((p) => p.status === 'waitlisted');

  return (
    <>
      <Link to="/trips" className="back"><IconChevronLeft size={16} /> All trips</Link>
      <PageHead
        title={`${trip.vehiclePlate} · ${placeName(trip.origin)} → ${placeName(trip.destination)}`}
        sub={
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            <StatusPill status={trip.status} /> Departs {formatDateTime(trip.departureTime)}
          </span>
        }
        right={
          trip.status === 'scheduled' ? (
            <button className="btn danger" disabled={busy} onClick={cancelTrip}>
              {busy ? 'Cancelling…' : 'Cancel trip'}
            </button>
          ) : undefined
        }
      />
      <ErrorBox message={actionError || error} />

      <div className="grid two-col" style={{ marginBottom: 16 }}>
        <div className="map" style={{ height: 380 }}>
          <TripMap
            trips={[
              {
                id: trip.id,
                label: trip.vehiclePlate,
                routePath: trip.routePath,
                origin: trip.origin,
                destination: trip.destination,
                vehicle,
                stage: position ? position.stage : openLevel ?? 'normal',
                track: [...(track.data?.points ?? []), ...liveTrail],
              },
            ]}
          />
        </div>
        <div className="card">
          <div className="detail-grid">
            <div><div className="k">Driver</div><div className="v">{trip.driverName}</div></div>
            <div><div className="k">Vehicle</div><div className="v">{trip.vehiclePlate} · {trip.vehicleModel || '—'}</div></div>
            <div><div className="k">Route length</div><div className="v">{formatDistance(trip.routeDistanceMeters)}</div></div>
            <div><div className="k">Women only</div><div className="v">{trip.womenOnly ? 'Yes' : 'No'}</div></div>
            <div><div className="k">Started</div><div className="v">{trip.startedAt ? formatTime(trip.startedAt) : '—'}</div></div>
            <div><div className="k">Completed</div><div className="v">{trip.completedAt ? formatTime(trip.completedAt) : '—'}{trip.autoCompleted ? ' (auto)' : ''}</div></div>
            <div><div className="k">Reached destination</div><div className="v">{trip.arrivedAt ? formatTime(trip.arrivedAt) : '—'}</div></div>
            <div><div className="k">GPS points</div><div className="v">{started ? (track.data ? track.data.total : '…') : '—'}</div></div>
          </div>
          <div style={{ marginTop: 18 }}>
            <div className="k muted small" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Seats</div>
            <SeatMeter booked={trip.seatsBooked} capacity={trip.seatCapacity} />
          </div>
          <p className="muted small" style={{ marginTop: 16 }}>
            {live
              ? lastSeen
                ? `Last GPS ${timeAgo(lastSeen, now)} — the marker moves live.`
                : 'Live, waiting for the first GPS fix from the driver.'
              : trip.routePath.length >= 2
                ? 'Planned route shown (built when the trip started).'
                : 'Dashed line: straight start → end. The planned road route is built when the driver starts the trip.'}
            {started ? ' Thin dashed line: the path actually driven (admin-only GPS track' : ''}
            {started && track.data ? `, kept ${track.data.retentionDays} days after the trip).` : started ? ').' : ''}
            {trip.autoCompleted ? ' The driver reached the destination but did not press Complete, so the server completed the trip.' : ''}
          </p>
        </div>
      </div>

      <div className="grid two-col">
        <div className="card">
          <div className="card-head">
            <div className="card-title">Passengers</div>
            <div className="card-sub">{seated.length} seated · {waiting.length} waiting</div>
          </div>
          {passengers.length === 0 ? (
            <Empty>No bookings yet.</Empty>
          ) : (
            <div className="list">
              {[...seated, ...waiting].map((p) => (
                <div className="list-item" key={p.bookingId}>
                  <Avatar name={p.riderName} />
                  <div style={{ flex: 1 }}>
                    <div className="strong">{p.riderName}</div>
                    <div className="muted small">
                      Booked {formatDateTime(p.bookedAt)}
                      {p.hasCustomStop ? ' · own pickup point' : ''}
                    </div>
                  </div>
                  {p.status === 'confirmed' ? (
                    <span className="pill scheduled">Seat {p.seatNumber ?? '–'}</span>
                  ) : (
                    <span className="pill acknowledged">Waiting #{p.waitlistPosition}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-head">
            <div className="card-title">Safety alerts on this trip</div>
          </div>
          {alerts.length === 0 ? (
            <Empty>No alerts.</Empty>
          ) : (
            <div className="stack">
              {alerts.map((a) => (
                <AlertCard key={a.id} alert={a} onChange={() => reload()} compact />
              ))}
            </div>
          )}
        </div>
      </div>

      {trip.status !== 'cancelled' ? <FareSplit tripId={trip.id} completed={trip.status === 'completed'} /> : null}
    </>
  );
}
