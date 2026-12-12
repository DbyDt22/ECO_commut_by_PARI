import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LEVEL_LABEL, STATUS_LABEL } from '../lib/format';
import type { AlertLevel } from '../lib/types';

export function PageHead({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {sub ? <div className="page-sub">{sub}</div> : null}
      </div>
      {right}
    </div>
  );
}

export function Connection({ connected }: { connected: boolean }) {
  return (
    <span className="conn" title="Live updates over WebSocket">
      <span className={`dot ${connected ? 'on' : ''}`} />
      {connected ? 'Live updates on' : 'Reconnecting…'}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  return <span className={`pill ${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

// `label` overrides the text (e.g. a stall warning is "Warning", not "Off route").
export function LevelPill({ level, label }: { level: AlertLevel; label?: string }) {
  return <span className={`pill ${level}`}>{label ?? LEVEL_LABEL[level]}</span>;
}

export function SeatMeter({ booked, capacity }: { booked: number; capacity: number }) {
  const pct = capacity > 0 ? Math.round((booked / capacity) * 100) : 0;
  return (
    <div className="seats">
      <span className="mono strong">
        {booked}/{capacity}
      </span>
      <div className="meter">
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Avatar({ name }: { name: string }) {
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return <span className="avatar">{initials || '?'}</span>;
}

export function Loading() {
  return <div className="loading">Loading…</div>;
}

export function ErrorBox({ message }: { message: string }) {
  return message ? <div className="error-box">{message}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// Bottom-right message that disappears by itself.
export function Toast({ message, tone, onDone }: { message: string; tone?: 'sos'; onDone: () => void }) {
  const [visible, setVisible] = useState(true);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  // Restart the 5 s timer only when a NEW message arrives — not on every
  // re-render of the parent (which passes a fresh onDone each time).
  useEffect(() => {
    setVisible(true);
    const timer = setTimeout(() => {
      setVisible(false);
      done.current();
    }, 5000);
    return () => clearTimeout(timer);
  }, [message]);
  return visible ? <div className={`toast ${tone ?? ''}`}>{message}</div> : null;
}
