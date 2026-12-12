// One WebSocket for the whole dashboard. It always joins the admin feed
// (admin alerts + SOS from every trip); pages that show live positions ask
// it to also join specific trip rooms with useWatchTrips(). Any component
// can listen with useRealtimeMessages(). Reconnects with backoff and
// re-joins everything after a reconnect.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { websocketUrl } from './api';
import { useAuth } from './auth';
import type { ServerMessage } from './types';

type Listener = (message: ServerMessage) => void;

type RealtimeState = {
  connected: boolean;
  subscribe: (listener: Listener) => () => void;
  watch: (tripIds: string[]) => () => void;
};

const RealtimeContext = createContext<RealtimeState | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const listeners = useRef(new Set<Listener>());
  // tripId -> how many components are watching it
  const watched = useRef(new Map<string, number>());

  const send = (payload: unknown) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  };

  useEffect(() => {
    if (!token) return;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const open = () => {
      const socket = new WebSocket(websocketUrl(token));
      socketRef.current = socket;
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        socket.send(JSON.stringify({ type: 'join_admin' }));
        for (const tripId of watched.current.keys()) socket.send(JSON.stringify({ type: 'join', tripId }));
      };
      socket.onmessage = (event) => {
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }
        for (const listener of listeners.current) listener(message);
      };
      socket.onclose = () => {
        setConnected(false);
        if (stopped) return;
        timer = setTimeout(open, Math.min(15_000, 1000 * 2 ** attempt++));
      };
    };

    open();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [token]);

  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const watch = useCallback((tripIds: string[]) => {
    for (const id of tripIds) {
      const count = watched.current.get(id) ?? 0;
      watched.current.set(id, count + 1);
      if (count === 0) send({ type: 'join', tripId: id });
    }
    return () => {
      for (const id of tripIds) {
        const count = (watched.current.get(id) ?? 1) - 1;
        if (count <= 0) {
          watched.current.delete(id);
          send({ type: 'leave', tripId: id });
        } else {
          watched.current.set(id, count);
        }
      }
    };
  }, []);

  return <RealtimeContext.Provider value={{ connected, subscribe, watch }}>{children}</RealtimeContext.Provider>;
}

function useRealtimeContext(): RealtimeState {
  const value = useContext(RealtimeContext);
  if (!value) throw new Error('Realtime hooks must be used inside <RealtimeProvider>');
  return value;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useConnected(): boolean {
  return useRealtimeContext().connected;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useRealtimeMessages(listener: Listener): void {
  const { subscribe } = useRealtimeContext();
  const saved = useRef(listener);
  useEffect(() => {
    saved.current = listener;
  });
  useEffect(() => subscribe((message) => saved.current(message)), [subscribe]);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useWatchTrips(tripIds: string[]): void {
  const { watch } = useRealtimeContext();
  const key = [...tripIds].sort().join(',');
  useEffect(() => (key ? watch(key.split(',')) : undefined), [key, watch]);
}
