import { useState } from 'react';
import { useApi } from '../lib/hooks';
import { useConnected, useRealtimeMessages } from '../lib/realtime';
import type { AlertLevel, AlertStatus, SafetyAlert } from '../lib/types';
import AlertCard from '../components/AlertCard';
import { Connection, Empty, ErrorBox, Loading, PageHead } from '../components/ui';

const STATUSES: Array<{ key: AlertStatus | 'all'; label: string }> = [
  { key: 'open', label: 'Open' },
  { key: 'acknowledged', label: 'Acknowledged' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'all', label: 'All' },
];

export default function Alerts() {
  const connected = useConnected();
  const [status, setStatus] = useState<AlertStatus | 'all'>('open');
  const [level, setLevel] = useState<AlertLevel | 'all'>('all');
  const { data, error, loading, setData } = useApi<{ alerts: SafetyAlert[] }>('/api/admin/alerts');

  const upsert = (alert: SafetyAlert) =>
    setData((d) => ({ alerts: [alert, ...(d?.alerts ?? []).filter((a) => a.id !== alert.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }));

  // New admin alerts / SOS and status changes arrive live.
  useRealtimeMessages((m) => {
    if (m.type === 'safety_alert' || m.type === 'alert_updated') upsert(m.alert);
  });

  const all = data?.alerts ?? [];
  const visible = all.filter((a) => (status === 'all' || a.status === status) && (level === 'all' || a.level === level));
  const count = (s: AlertStatus) => all.filter((a) => a.status === s).length;

  return (
    <>
      <PageHead
        title="Safety alerts"
        sub="SOS presses and route-deviation alerts from the anomaly detector. New ones appear here instantly."
        right={<Connection connected={connected} />}
      />
      <ErrorBox message={error} />

      <div className="toolbar">
        <div className="segmented">
          {STATUSES.map((s) => (
            <button key={s.key} className={status === s.key ? 'on' : ''} onClick={() => setStatus(s.key)}>
              {s.label}
              {s.key !== 'all' ? ` (${count(s.key)})` : ''}
            </button>
          ))}
        </div>
        <select className="select" value={level} onChange={(e) => setLevel(e.target.value as AlertLevel | 'all')}>
          <option value="all">All levels</option>
          <option value="sos">SOS</option>
          <option value="admin_alert">Admin alerts</option>
          <option value="warning">Off-route warnings</option>
        </select>
      </div>

      {loading && !data ? (
        <Loading />
      ) : visible.length === 0 ? (
        <div className="card">
          <Empty>No {status === 'all' ? '' : status} alerts{level !== 'all' ? ' at this level' : ''}.</Empty>
        </div>
      ) : (
        <div className="stack">
          {visible.map((a) => (
            <AlertCard key={a.id} alert={a} onChange={upsert} />
          ))}
        </div>
      )}
    </>
  );
}
