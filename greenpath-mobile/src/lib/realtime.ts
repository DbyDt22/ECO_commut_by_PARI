// Module 4: WebSocket client for live trip tracking.
//
// useRealtime() opens ws://<API host>/ws?token=..., (re)joins the given
// trip room and/or the admin feed on every (re)connect, and reconnects
// with backoff if the connection drops (phone switched network, backend
// restarted). Messages are delivered to `onMessage`; the hook itself only
// tracks connection status, so each screen keeps its own state.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeoPoint } from './api';

export type AlertLevel = 'warning' | 'admin_alert' | 'sos';
// What the anomaly was (Module 4): off the planned route, someone pressed
// SOS, stopped too long away from a stop, phone stopped sending, or the
// trip is running far longer than its route should take.
export type AlertKind = 'off_route' | 'manual' | 'stall' | 'signal_lost' | 'overdue';

export type SafetyAlert = {
  id: string;
  tripId: string | null;
  raisedBy: string | null;
  raisedByName: string | null;
  level: AlertLevel;
  source: 'detector' | 'manual';
  kind?: AlertKind; // absent only from a backend older than Module 4 completion
  status: 'open' | 'acknowledged' | 'resolved';
  location: GeoPoint | null;
  deviationMeters: number | null;
  message: string;
  vehiclePlate: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
};

export type LocationMessage = {
  type: 'location';
  tripId: string;
  lat: number;
  lng: number;
  speedMps: number | null;
  headingDeg: number | null;
  deviationMeters: number | null;
  stage: 'normal' | AlertLevel;
  recordedAt: string;
};

export type ServerMessage =
  | { type: 'hello'; userId: string; role: string }
  | { type: 'joined'; tripId: string | null; as: string }
  | { type: 'left'; tripId: string }
  | LocationMessage
  | { type: 'safety_alert'; alert: SafetyAlert }
  | { type: 'alert_updated'; alert: SafetyAlert }
  | { type: 'back_on_route'; tripId: string; previousStage: AlertLevel }
  | {
      type: 'trip_status';
      tripId: string;
      status: string;
      startedAt?: string;
      autoCompleted?: boolean;
      fareTotalCents?: number | null;
    }
  | { type: 'stall_cleared'; tripId: string; previousLevel: AlertLevel }
  | { type: 'trip_arrived'; tripId: string; arrivedAt: string; autoCompleteSeconds: number }
  | { type: 'signal_lost'; tripId: string; silentSeconds: number | null }
  | { type: 'signal_restored'; tripId: string; silentSeconds: number }
  | { type: 'pong' }
  | { type: 'error'; message: string; tripId?: string };

export type ConnectionStatus = 'connecting' | 'open' | 'closed';

export function websocketUrl(token: string): string | null {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  if (!apiUrl) return null;
  // http://192.168.1.5:4000 -> ws://192.168.1.5:4000/ws ; https -> wss
  const base = apiUrl.replace(/\/+$/, '').replace(/^http/, 'ws');
  return `${base}/ws?token=${encodeURIComponent(token)}`;
}

type Options = {
  token: string | null;
  tripId?: string | null;
  adminFeed?: boolean;
  onMessage: (message: ServerMessage) => void;
};

export function useRealtime({ token, tripId, adminFeed, onMessage }: Options) {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const socketRef = useRef<WebSocket | null>(null);
  // Keep the latest handler without reconnecting every render.
  const handlerRef = useRef(onMessage);
  handlerRef.current = onMessage;

  useEffect(() => {
    if (!token) return;
    const url = websocketUrl(token);
    if (!url) {
      setStatus('closed');
      return;
    }

    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const open = () => {
      if (stopped) return;
      setStatus('connecting');
      const socket = new WebSocket(url);
      socketRef.current = socket;

      socket.onopen = () => {
        attempt = 0;
        setStatus('open');
        if (tripId) socket.send(JSON.stringify({ type: 'join', tripId }));
        if (adminFeed) socket.send(JSON.stringify({ type: 'join_admin' }));
      };

      socket.onmessage = (event) => {
        try {
          handlerRef.current(JSON.parse(String(event.data)) as ServerMessage);
        } catch {
          // Ignore malformed frames.
        }
      };

      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null;
        if (stopped) return;
        setStatus('closed');
        // 1s, 2s, 4s, 8s, then every 15s.
        const delay = Math.min(15_000, 1000 * 2 ** attempt);
        attempt += 1;
        retryTimer = setTimeout(open, delay);
      };

      socket.onerror = () => {
        // onclose follows; reconnect is handled there.
      };
    };

    open();

    return () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [token, tripId, adminFeed]);

  const send = useCallback((payload: Record<string, unknown>): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(payload));
    return true;
  }, []);

  return { status, send };
}
