import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApi, usePolling } from '../lib/hooks';
import { useConnected, useRealtimeMessages } from '../lib/realtime';
import { formatDay, formatTime, placeName } from '../lib/format';
import type { AdminTrip, Overview as OverviewData, SafetyAlert } from '../lib/types';
import AlertCard from '../components/AlertCard';
import { Connection, Empty, ErrorBox, Loading, PageHead, StatusPill } from '../components/ui';
import { IconAlert, IconBus, IconClock, IconMap, IconSeat, IconTicket, IconUsers } from '../components/icons';

export default function Overview() {
  const navigate = useNavigate();
  const connected = useConnected();
  const overview = useApi<{ overview: OverviewData }>('/api/admin/overview');
  const alerts = useApi<{ alerts: SafetyAlert[] }>('/api/admin/alerts?status=open');
  const today = new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
  const to = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
  const trips = useApi<{ trips: AdminTrip[] }>(`/api/admin/trips?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);

  const reloadAll = () => {
    overview.reload();
    alerts.reload();
    trips.reload();
  };
  usePolling(reloadAll, 30_000);
  useRealtimeMessages((m) => {
    if (m.type === 'safety_alert' || m.type === 'alert_updated') {
      alerts.reload();
      overview.reload();
    }
  });

  if (overview.loading && !overview.data) return <Loading />;
  const o = overview.data?.overview;

  return (
    <>
      <PageHead
        title="Overview"
        sub={today.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}
        right={<Connection connected={connected} />}
      />
      <ErrorBox message={overview.error} />

      {o ? (
        <>
          <div className="grid kpis">
            <div className="card kpi dark">
              <div className="kpi-label">
                <span className="kpi-icon"><IconSeat size={16} /></span>Seats filled today
              </div>
              <div className="kpi-value">{o.today.fillPercent == null ? '—' : `${o.today.fillPercent}%`}</div>
              <div className="kpi-note">
                {o.today.seatsBooked} of {o.today.seatCapacity} seats · {o.today.trips - o.today.cancelled} trips
              </div>
              <div className="meter"><span style={{ width: `${o.today.fillPercent ?? 0}%` }} /></div>
            </div>
            <Kpi icon={<IconMap size={16} />} label="Live now" value={o.liveTrips} note="trips on the road" onClick={() => navigate('/live')} />
            <Kpi
              icon={<IconAlert size={16} />}
              label="Open alerts"
              value={o.openAlerts.total}
              note={`${o.openAlerts.sos} SOS · ${o.openAlerts.admin_alert} admin · ${o.openAlerts.warning} off-route`}
              alert={o.openAlerts.sos > 0}
              onClick={() => navigate('/alerts')}
            />
            <Kpi icon={<IconTicket size={16} />} label="Bookings today" value={o.bookingsToday} note={`${o.waitlisted} waiting for a seat`} />
            <Kpi icon={<IconBus size={16} />} label="Active vehicles" value={o.activeVehicles} note="cars, vans & shuttles" onClick={() => navigate('/fleet')} />
            <Kpi icon={<IconUsers size={16} />} label="Employees" value={o.employees} note={`${o.admins} admin${o.admins === 1 ? '' : 's'}`} onClick={() => navigate('/employees')} />
          </div>

          <div className="grid two-col" style={{ marginBottom: 16 }}>
            <div className="card">
              <div className="card-head">
                <div>
                  <div className="card-title">Last 7 days</div>
                  <div className="card-sub">Seats booked against seats offered, per day</div>
                </div>
                <div className="legend">
                  <span><i style={{ background: 'linear-gradient(180deg,#8CF000,#006052)' }} />Booked</span>
                  <span><i style={{ background: 'var(--mint)' }} />Offered</span>
                </div>
              </div>
              <WeekChart days={o.last7Days} />
            </div>

            <div className="card">
              <div className="card-head">
                <div className="card-title">Today's trips</div>
                <div className="card-sub mono">
                  {o.today.scheduled} scheduled · {o.today.inProgress} live · {o.today.completed} done
                </div>
              </div>
              {trips.data?.trips.length ? (
                <div className="list">
                  {trips.data.trips.slice(0, 6).map((t) => (
                    <Link key={t.id} to={`/trips/${t.id}`} className="list-item" style={{ color: 'inherit', textDecoration: 'none' }}>
                      <div style={{ width: 62 }} className="mono strong">{formatTime(t.departureTime)}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="strong" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {placeName(t.origin)} → {placeName(t.destination)}
                        </div>
                        <div className="muted small">{t.vehiclePlate} · {t.driverName}</div>
                      </div>
                      <StatusPill status={t.status} />
                    </Link>
                  ))}
                  {trips.data.trips.length > 6 ? (
                    <Link to="/trips" className="small" style={{ paddingTop: 10 }}>All {trips.data.trips.length} trips today →</Link>
                  ) : null}
                </div>
              ) : (
                <Empty>No trips scheduled today.</Empty>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div className="card-title">Open safety alerts</div>
              <Link to="/alerts" className="small">Alert inbox →</Link>
            </div>
            {alerts.data?.alerts.length ? (
              <div className="stack">
                {alerts.data.alerts.slice(0, 4).map((a) => (
                  <AlertCard key={a.id} alert={a} onChange={() => { alerts.reload(); overview.reload(); }} />
                ))}
              </div>
            ) : (
              <Empty>No open alerts. All trips are on route.</Empty>
            )}
          </div>

          <p className="muted small" style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
            <IconClock size={14} /> Updated {formatTime(o.generatedAt)} · refreshes every 30 s and instantly on new alerts.
          </p>
        </>
      ) : null}
    </>
  );
}

function Kpi({
  icon,
  label,
  value,
  note,
  alert,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  note: string;
  alert?: boolean;
  onClick?: () => void;
}) {
  return (
    <div className={`card kpi ${alert ? 'alert' : ''}`} onClick={onClick} style={{ cursor: onClick ? 'pointer' : 'default' }}>
      <div className="kpi-label">
        <span className="kpi-icon">{icon}</span>
        {label}
      </div>
      <div className="kpi-value mono">{value}</div>
      <div className="kpi-note">{note}</div>
    </div>
  );
}

function WeekChart({ days }: { days: OverviewData['last7Days'] }) {
  const max = Math.max(1, ...days.map((d) => d.seatCapacity));
  return (
    <div className="bars">
      {days.map((d) => {
        const offered = (d.seatCapacity / max) * 100;
        const booked = (d.seatsBooked / max) * 100;
        const pct = d.seatCapacity ? Math.round((d.seatsBooked / d.seatCapacity) * 100) : null;
        return (
          <div className="bar-col" key={d.day} title={`${d.trips} trips · ${d.seatsBooked}/${d.seatCapacity} seats`}>
            <div className="bar-value">{pct == null ? '' : `${pct}%`}</div>
            <div className="bar-stack" style={{ height: `${Math.max(offered, 2)}%` }}>
              <div className="bar-fill" style={{ height: d.seatCapacity ? `${(booked / offered) * 100}%` : 0 }} />
            </div>
            <div className="bar-label">{formatDay(d.day)}</div>
          </div>
        );
      })}
    </div>
  );
}
