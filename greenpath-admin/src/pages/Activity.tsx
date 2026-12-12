// Activity: who did what, when (GET /api/admin/activity), with charts of
// sign-ins, bookings, completed trips and safety alerts per hour or day
// (GET /api/admin/activity/stats). New entries arrive live over the
// WebSocket. Edits made in the Database browser show their before/after
// values here.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi, useNow } from '../lib/hooks';
import { formatDateTime, formatNumber, timeAgo } from '../lib/format';
import { useConnected, useRealtimeMessages } from '../lib/realtime';
import type { ActivityEntry, ActivityStats } from '../lib/types';
import { Avatar, Connection, Empty, ErrorBox, Loading, PageHead } from '../components/ui';
import { ChartCard, ColumnChart } from '../components/charts';
import { entityLink } from '../lib/db-format';

const GROUPS: { value: string; label: string }[] = [
  { value: '', label: 'All activity' },
  { value: 'auth.', label: 'Sign-in & accounts' },
  { value: 'profile.', label: 'Profile changes' },
  { value: 'vehicle.', label: 'Vehicles' },
  { value: 'trip.', label: 'Trips' },
  { value: 'booking.', label: 'Bookings' },
  { value: 'sos.', label: 'SOS' },
  { value: 'alert.', label: 'Detector alerts' },
  { value: 'safety.', label: 'Safety settings' },
  { value: 'contact.', label: 'Emergency contacts' },
  { value: 'wallet.', label: 'Wallet' },
  { value: 'admin.', label: 'All admin actions' },
  { value: 'admin.db.', label: 'Database edits' },
  { value: 'system.', label: 'System' },
];

type Range = '24h' | '7d' | '30d';

function matches(entry: ActivityEntry, filters: { group: string; outcome: string }): boolean {
  if (filters.group && !entry.action.startsWith(filters.group)) return false;
  if (filters.outcome && entry.outcome !== filters.outcome) return false;
  return true;
}

export default function Activity() {
  const now = useNow(15_000);
  const connected = useConnected();
  const [range, setRange] = useState<Range>('24h');
  const stats = useApi<ActivityStats>(`/api/admin/activity/stats?range=${range}`);

  const [group, setGroup] = useState('');
  const [outcome, setOutcome] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [actor, setActor] = useState('');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [live, setLive] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  useEffect(() => {
    const t = setTimeout(() => {
      setActor(actorInput.trim());
      setText(textInput.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [actorInput, textInput]);

  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: '100' });
    if (group) p.set('action', group);
    if (outcome) p.set('outcome', outcome);
    if (actor) p.set('actor', actor);
    if (text) p.set('q', text);
    return p;
  }, [group, outcome, actor, text]);

  const load = useCallback(
    async (before?: string) => {
      setLoading(true);
      try {
        const p = new URLSearchParams(query);
        if (before) p.set('before', before);
        const r = await api<{ entries: ActivityEntry[] }>(`/api/admin/activity?${p}`);
        setEntries((current) => (before ? [...current, ...r.entries] : r.entries));
        setHasMore(r.entries.length === 100);
        setError('');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load activity.');
      } finally {
        setLoading(false);
      }
    },
    [query],
  );

  useEffect(() => {
    load();
  }, [load]);

  useRealtimeMessages((m) => {
    if (m.type !== 'activity' || !live) return;
    const entry = m.entry;
    // Person / text filters are applied by the server; only show live
    // entries when those are empty, to avoid showing non-matching rows.
    if (actor || text || !matches(entry, { group, outcome })) return;
    setEntries((current) => (current.some((e) => e.id === entry.id) ? current : [entry, ...current]));
    setFresh((current) => new Set(current).add(entry.id));
    setTimeout(() => setFresh((current) => {
      const next = new Set(current);
      next.delete(entry.id);
      return next;
    }), 2500);
  });

  const s = stats.data;
  const axisLabel = (label: string) =>
    s?.unit === 'hour' ? label.slice(11, 13) : new Date(label + ':00').toLocaleDateString([], { day: 'numeric', month: 'short' });
  const tooltipLabel = (label: string) =>
    s?.unit === 'hour'
      ? `${new Date(label + ':00').toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${label.slice(11, 13)}:00–${label.slice(11, 13)}:59`
      : new Date(label + ':00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  const periodWord = range === '24h' ? 'last 24 hours' : range === '7d' ? 'last 7 days' : 'last 30 days';

  const charts: { key: string; title: string; unit: string }[] = [
    { key: 'logins', title: 'Sign-ins', unit: 'sign-ins' },
    { key: 'bookings', title: 'Bookings', unit: 'bookings' },
    { key: 'tripsCompleted', title: 'Trips completed', unit: 'trips' },
    { key: 'alerts', title: 'Safety alerts (detector)', unit: 'alerts' },
  ];

  return (
    <>
      <PageHead
        title="Activity"
        sub="Everything that changed data in the system: who did it, when, and what changed."
        right={
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Connection connected={connected} />
            <div className="segmented">
              {(['24h', '7d', '30d'] as Range[]).map((r) => (
                <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>
                  {r === '24h' ? '24 hours' : r === '7d' ? '7 days' : '30 days'}
                </button>
              ))}
            </div>
          </div>
        }
      />

      <ErrorBox message={stats.error} />
      {s ? (
        <>
          <div className="grid kpis">
            <Stat label="Active people" value={s.series.activeUsers.total} note={`Did anything, ${periodWord}`} />
            <Stat label="Sign-ups" value={s.series.signups.total} note={periodWord} />
            <Stat label="Bookings" value={s.series.bookings.total} note={periodWord} />
            <Stat label="Trips started" value={s.series.tripsStarted.total} note={periodWord} />
            <Stat label="SOS" value={s.series.sos.total} note={periodWord} alert={s.series.sos.total > 0} />
            <Stat label="Failed sign-ins" value={s.series.failedLogins.total} note="Wrong password or unknown email" alert={s.series.failedLogins.total >= 10} />
          </div>
          <div className="grid chart-grid">
            {charts.map((c) => {
              const series = s.series[c.key];
              return (
                <ChartCard
                  key={c.key}
                  title={c.title}
                  sub={`Per ${s.unit}, ${periodWord}`}
                  value={formatNumber(series.total)}
                  table={{ header: [s.unit === 'hour' ? 'Hour' : 'Day', c.title], rows: s.labels.map((l, i) => [tooltipLabel(l), formatNumber(series.values[i])]) }}
                >
                  <ColumnChart labels={s.labels} values={series.values} axisLabel={axisLabel} tooltipLabel={tooltipLabel} unit={c.unit} />
                </ChartCard>
              );
            })}
          </div>
        </>
      ) : stats.loading ? (
        <Loading />
      ) : null}

      <div className="card" style={{ marginTop: 16, padding: 0 }}>
        <div className="toolbar" style={{ padding: '16px 20px 0' }}>
          <select className="select" value={group} onChange={(e) => setGroup(e.target.value)}>
            {GROUPS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
          <select className="select" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">Succeeded or failed</option>
            <option value="ok">Succeeded</option>
            <option value="failed">Failed / refused</option>
          </select>
          <input className="input" placeholder="Person (name or email)" value={actorInput} onChange={(e) => setActorInput(e.target.value)} />
          <input className="input" placeholder="Search text" value={textInput} onChange={(e) => setTextInput(e.target.value)} />
          <label className="check-inline">
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live
          </label>
        </div>
        <ErrorBox message={error} />
        {entries.length === 0 && !loading ? (
          <Empty>No activity matches these filters.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="activity-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>Target</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => {
                  const link = entityLink(e.entityType, e.entityId);
                  const expanded = open === e.id;
                  return (
                    <ActivityRow
                      key={e.id}
                      entry={e}
                      link={link}
                      now={now}
                      fresh={fresh.has(e.id)}
                      expanded={expanded}
                      onToggle={() => setOpen(expanded ? null : e.id)}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
          {loading ? (
            <Loading />
          ) : hasMore ? (
            <button className="btn" onClick={() => load(entries[entries.length - 1]?.id)}>
              Load older
            </button>
          ) : entries.length > 0 ? (
            <span className="muted small">End of the log for these filters.</span>
          ) : null}
        </div>
      </div>
    </>
  );
}

function Stat({ label, value, note, alert }: { label: string; value: number; note: string; alert?: boolean }) {
  return (
    <div className={`card kpi ${alert ? 'alert' : ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value mono">{formatNumber(value, true)}</div>
      <div className="kpi-note">{note}</div>
    </div>
  );
}

function ActivityRow({
  entry: e,
  link,
  now,
  fresh,
  expanded,
  onToggle,
}: {
  entry: ActivityEntry;
  link: string | null;
  now: number;
  fresh: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const hasDetails = Object.keys(e.details ?? {}).length > 0 || Boolean(e.ip);
  return (
    <>
      <tr className={`${fresh ? 'row-fresh' : ''} ${hasDetails ? 'clickable' : ''}`} onClick={hasDetails ? onToggle : undefined}>
        <td className="nowrap small" title={formatDateTime(e.at)}>
          {timeAgo(e.at, now)}
          <div className="muted small">{formatDateTime(e.at)}</div>
        </td>
        <td>
          {e.actorName ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Avatar name={e.actorName} />
              <div>
                <div className="strong">{e.actorName}</div>
                <div className="muted small">{e.actorRole ?? ''}</div>
              </div>
            </div>
          ) : (
            <span className="muted">{e.action.startsWith('auth.') ? (String(e.details.email ?? '') || 'Signed out') : 'System'}</span>
          )}
        </td>
        <td>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <code className="action-code">{e.action}</code>
            {e.outcome === 'failed' ? <span className="pill sos">Failed</span> : null}
          </div>
          <div className="small" style={{ marginTop: 4 }}>{e.summary}</div>
        </td>
        <td className="small ellipsis" style={{ maxWidth: 180 }}>
          {link ? (
            <Link to={link} onClick={(ev) => ev.stopPropagation()}>
              {e.entityType} {e.entityId?.slice(0, 8)}
            </Link>
          ) : (
            <span className="muted">{e.entityType ?? '—'}</span>
          )}
        </td>
        <td className="muted small nowrap">{hasDetails ? (expanded ? 'Hide' : 'Details') : ''}</td>
      </tr>
      {expanded ? (
        <tr className="details-row">
          <td colSpan={5}>
            <Details details={e.details} ip={e.ip} statusCode={e.statusCode} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '(empty)';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function Details({ details, ip, statusCode }: { details: Record<string, unknown>; ip: string | null; statusCode: number | null }) {
  const changes = details.changes as Record<string, { from: unknown; to: unknown }> | undefined;
  const snapshot = (details.deleted ?? details.values) as Record<string, unknown> | undefined;
  const rest = Object.entries(details).filter(([k]) => !['changes', 'deleted', 'values'].includes(k));
  return (
    <div className="details-box">
      {changes ? (
        <table className="diff-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(changes).map(([field, c]) => (
              <tr key={field}>
                <td className="mono strong">{field}</td>
                <td className="mono diff-from">{show(c.from)}</td>
                <td className="mono diff-to">{show(c.to)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {snapshot ? (
        <div>
          <div className="field-label">{details.deleted ? 'Deleted row' : 'Added row'}</div>
          <div className="kv">
            {Object.entries(snapshot).map(([k, v]) => (
              <div key={k}>
                <span className="muted mono">{k}</span> <span className="mono">{show(v)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {rest.length || ip || statusCode ? (
        <div className="kv">
          {rest.map(([k, v]) => (
            <div key={k}>
              <span className="muted mono">{k}</span> <span className="mono">{show(v)}</span>
            </div>
          ))}
          {statusCode ? (
            <div>
              <span className="muted mono">HTTP status</span> <span className="mono">{statusCode}</span>
            </div>
          ) : null}
          {ip ? (
            <div>
              <span className="muted mono">IP</span> <span className="mono">{ip}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
