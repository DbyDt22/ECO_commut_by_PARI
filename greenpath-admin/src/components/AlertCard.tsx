import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { formatDateTime, formatDistance, timeAgo } from '../lib/format';
import type { AlertKind, SafetyAlert } from '../lib/types';
import { LevelPill } from './ui';

// Module 4: which detector raised it (or a person, for SOS).
const KIND_LABEL: Record<AlertKind, string> = {
  off_route: 'Off route',
  manual: 'SOS button',
  stall: 'Stopped too long',
  signal_lost: 'Signal lost',
  overdue: 'Overdue',
};
const DETECTOR_LABEL: Record<AlertKind, string> = {
  off_route: 'Raised by route detector',
  manual: 'Pressed by a passenger',
  stall: 'Raised by stall detector',
  signal_lost: 'Raised by signal monitor',
  overdue: 'Raised by trip-time monitor',
};

export default function AlertCard({
  alert,
  onChange,
  compact,
}: {
  alert: SafetyAlert;
  onChange?: (alert: SafetyAlert) => void;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function act(action: 'acknowledge' | 'resolve') {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ alert: SafetyAlert }>(`/api/admin/alerts/${alert.id}/${action}`, { method: 'POST' });
      onChange?.(r.alert);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  }

  const kind: AlertKind = alert.kind ?? (alert.source === 'manual' ? 'manual' : 'off_route');
  const who = alert.source === 'manual' ? `Pressed by ${alert.raisedByName ?? 'a passenger'}` : DETECTOR_LABEL[kind];

  return (
    <div className={`alert-card ${alert.level} ${alert.status === 'resolved' ? 'resolved' : ''}`}>
      <div className="alert-body">
        <div className="alert-title">
          <LevelPill
            level={alert.level}
            label={alert.level === 'warning' && kind !== 'off_route' ? 'Warning' : undefined}
          />
          {kind !== 'off_route' && kind !== 'manual' ? <span className={`pill kind-${kind}`}>{KIND_LABEL[kind]}</span> : null}
          {alert.vehiclePlate ? <span>{alert.vehiclePlate}</span> : null}
          <span className={`pill ${alert.status}`}>{alert.status}</span>
          <span className="muted small" title={formatDateTime(alert.createdAt)}>
            {timeAgo(alert.createdAt)}
          </span>
        </div>
        {alert.message ? <div className="alert-msg">{alert.message}</div> : null}
        {!compact ? (
          <div className="muted small">
            {who}
            {alert.deviationMeters != null ? ` · ${formatDistance(alert.deviationMeters)} off route` : ''}
            {alert.location ? (
              <>
                {' · '}
                <a href={`https://www.google.com/maps?q=${alert.location.lat},${alert.location.lng}`} target="_blank" rel="noreferrer">
                  {alert.location.lat.toFixed(5)}, {alert.location.lng.toFixed(5)}
                </a>
              </>
            ) : null}
          </div>
        ) : null}
        {error ? <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{error}</div> : null}
      </div>
      <div className="alert-actions">
        {alert.tripId ? (
          <Link className="btn sm" to={`/trips/${alert.tripId}`}>
            Trip
          </Link>
        ) : null}
        {alert.status === 'open' ? (
          <button className="btn sm" disabled={busy} onClick={() => act('acknowledge')}>
            Acknowledge
          </button>
        ) : null}
        {alert.status !== 'resolved' ? (
          <button className="btn sm primary" disabled={busy} onClick={() => act('resolve')}>
            Resolve
          </button>
        ) : null}
      </div>
    </div>
  );
}
