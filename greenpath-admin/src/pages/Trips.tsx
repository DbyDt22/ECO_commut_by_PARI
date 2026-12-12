import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../lib/hooks';
import { formatDateTime, formatDistance, placeName } from '../lib/format';
import type { AdminTrip, TripStatus } from '../lib/types';
import { Empty, ErrorBox, Loading, PageHead, SeatMeter, StatusPill, Toast } from '../components/ui';
import NewShuttleDrawer from '../components/NewShuttleDrawer';
import { IconPlus } from '../components/icons';

type Range = 'today' | 'week' | 'upcoming' | 'all';

function rangeQuery(range: Range): string {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const iso = (d: Date) => encodeURIComponent(d.toISOString());
  if (range === 'today') {
    const end = new Date(startOfDay);
    end.setDate(end.getDate() + 1);
    return `&from=${iso(startOfDay)}&to=${iso(end)}`;
  }
  if (range === 'week') {
    const start = new Date(startOfDay);
    start.setDate(start.getDate() - 6);
    const end = new Date(startOfDay);
    end.setDate(end.getDate() + 1);
    return `&from=${iso(start)}&to=${iso(end)}`;
  }
  if (range === 'upcoming') return `&from=${iso(now)}`;
  return '';
}

export default function Trips() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<TripStatus | ''>('');
  const [range, setRange] = useState<Range>('week');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState('');

  // Search after the admin stops typing for a moment.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const path = `/api/admin/trips?${status ? `status=${status}` : ''}${rangeQuery(range)}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  const { data, error, loading, reload } = useApi<{ trips: AdminTrip[] }>(path);
  const trips = data?.trips ?? [];

  return (
    <>
      <PageHead
        title="Trips"
        sub="Every carpool and shuttle trip. Click a row for passengers, route and alerts."
        right={
          <button className="btn primary" onClick={() => setCreating(true)}>
            <IconPlus size={16} /> New shuttle trip
          </button>
        }
      />
      {creating ? (
        <NewShuttleDrawer
          onClose={() => setCreating(false)}
          onCreated={(message) => {
            setCreating(false);
            setToast(message);
            setRange('upcoming');
            reload();
          }}
        />
      ) : null}
      {toast ? <Toast message={toast} onDone={() => setToast('')} /> : null}
      <div className="toolbar">
        <div className="segmented">
          {(['today', 'week', 'upcoming', 'all'] as Range[]).map((r) => (
            <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>
              {{ today: 'Today', week: 'Last 7 days', upcoming: 'Upcoming', all: 'All' }[r]}
            </button>
          ))}
        </div>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value as TripStatus | '')}>
          <option value="">Any status</option>
          <option value="scheduled">Scheduled</option>
          <option value="in_progress">Live</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <input
          className="input"
          placeholder="Search driver or plate…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          style={{ minWidth: 240 }}
        />
      </div>
      <ErrorBox message={error} />

      <div className="card" style={{ padding: 0 }}>
        {loading && !data ? (
          <Loading />
        ) : trips.length === 0 ? (
          <Empty>No trips match these filters.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Departure</th>
                  <th>Route</th>
                  <th>Vehicle</th>
                  <th>Driver</th>
                  <th>Seats</th>
                  <th>Waiting</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {trips.map((t) => (
                  <tr key={t.id} className="clickable" onClick={() => navigate(`/trips/${t.id}`)}>
                    <td className="mono strong">{formatDateTime(t.departureTime)}</td>
                    <td>
                      <div className="strong">
                        {placeName(t.origin)} → {placeName(t.destination)}
                      </div>
                      <div className="muted small">
                        {formatDistance(t.routeDistanceMeters)}
                        {t.womenOnly ? <span className="pill women" style={{ marginLeft: 8 }}>Women only</span> : null}
                      </div>
                    </td>
                    <td>
                      <div className="strong">{t.vehiclePlate}</div>
                      <div className="muted small">{t.vehicleModel}</div>
                    </td>
                    <td>{t.driverName}</td>
                    <td><SeatMeter booked={t.seatsBooked} capacity={t.seatCapacity} /></td>
                    <td className="mono">{t.waitlisted || '—'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <StatusPill status={t.status} />
                        {t.openAlerts ? <span className="pill open">{t.openAlerts} alert{t.openAlerts > 1 ? 's' : ''}</span> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {trips.length === 300 ? <p className="muted small">Showing the first 300 — narrow the filters to see more.</p> : null}
    </>
  );
}
