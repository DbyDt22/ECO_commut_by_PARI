// Module 4: self-hosted WebSocket server (the `ws` library) for live trip
// tracking, attached to the same HTTP server as the REST API.
//
// Connect:  ws://<host>:<port>/ws?token=<JWT>
//   The JWT is verified during the HTTP upgrade — an invalid or missing
//   token gets a plain 401 and the socket is never opened.
//
// Client -> server messages (JSON):
//   { type: 'join', tripId }          subscribe to a trip (driver, confirmed rider, admin)
//   { type: 'leave', tripId }
//   { type: 'join_admin' }            admins only: receive admin_alert/sos from every trip
//   { type: 'location', tripId, lat, lng, speedMps?, headingDeg? }
//                                     driver only, trip must be in_progress
//   { type: 'ping' }
//
// Server -> client messages:
//   hello, joined, left, location, safety_alert, alert_updated, trip_status, pong, error,
//   back_on_route, stall_cleared, trip_arrived, signal_lost, signal_restored
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from '../auth/jwt.js';
import { GeoPoint } from '../routing/graph.js';
import { getTripAccess, getUserRole, isUuid } from '../safety/trip-access.js';
import {
  DetectorConfig,
  DetectorState,
  detectorConfigFromEnv,
  evaluatePing,
  initialDetectorState,
} from '../safety/anomaly-detector.js';
import { raiseAlert } from '../safety/alerts-service.js';
import { evaluateMovement, initialMovementState, MovementContext, MovementState } from '../safety/trip-monitor.js';
import { getMovementContext, markArrived, monitorConfig } from '../safety/trip-monitor-service.js';
import { getTripForTracking, recordLocation } from '../trips/trip-lifecycle.js';
import { log } from '../lib/logger.js';
import { broadcastToTrip, hubStats, joinAdmins, joinTrip, leaveAll, leaveTrip } from './hub.js';

// Minimum time between accepted location pings from one connection. Faster
// pings are dropped (not an error) — protects the DB from a buggy client.
const MIN_PING_INTERVAL_MS = 1000;
const HEARTBEAT_INTERVAL_MS = 30_000;

type ClientContext = {
  userId: string;
  role: string;
  isAlive: boolean;
  lastPingAcceptedAt: number;
  // Trip ids this socket is allowed to receive, with the access it has.
  joined: Map<string, 'driver' | 'rider' | 'admin'>;
};

type TrackedTrip = {
  driverId: string;
  routePath: GeoPoint[];
  detector: DetectorState;
  // Stall + arrival detection (trip-monitor.ts).
  movement: MovementState;
  context: MovementContext;
  lastPingMs: number | null;
};

// Per-trip detector state, created on the first ping of a trip (loaded from
// the DB, so it survives a server restart mid-trip — only the escalation
// streak restarts, never the stored route).
const tracked = new Map<string, TrackedTrip>();
const detectorConfig: DetectorConfig = detectorConfigFromEnv();

let wssRef: WebSocketServer | null = null;

// Called by the REST layer when a trip starts: forget any old state; the
// first ping loads the fresh route, stops and destination from the DB.
export function startTracking(tripId: string): void {
  tracked.delete(tripId);
}

export function stopTracking(tripId: string): void {
  tracked.delete(tripId);
}

// For GET /api/health.
export function realtimeStats() {
  return { connections: wssRef?.clients.size ?? 0, trackedTrips: tracked.size, ...hubStats() };
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

async function handleLocation(
  socket: WebSocket,
  ctx: ClientContext,
  message: Record<string, unknown>,
): Promise<void> {
  const { tripId, lat, lng } = message;
  const speedMps = isFiniteNumber(message.speedMps) ? message.speedMps : null;
  const headingDeg = isFiniteNumber(message.headingDeg) ? message.headingDeg : null;

  if (!isUuid(tripId)) {
    return send(socket, { type: 'error', message: 'tripId is required.' });
  }
  if (!isFiniteNumber(lat) || !isFiniteNumber(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return send(socket, { type: 'error', message: 'lat and lng must be valid numbers.' });
  }

  const now = Date.now();
  if (now - ctx.lastPingAcceptedAt < MIN_PING_INTERVAL_MS) {
    return; // silently throttled
  }
  // Stamp before any await, so two pings arriving together can't both
  // slip past the throttle while the first is still loading the trip.
  ctx.lastPingAcceptedAt = now;

  let trip = tracked.get(tripId);
  if (!trip) {
    const fromDb = await getTripForTracking(tripId);
    if (!fromDb) {
      return send(socket, { type: 'error', message: 'Trip not found.' });
    }
    if (fromDb.driverId !== ctx.userId) {
      return send(socket, { type: 'error', message: 'Only the trip driver can send locations.' });
    }
    if (fromDb.status !== 'in_progress') {
      return send(socket, { type: 'error', message: 'Start the trip before sending locations.' });
    }
    const context = await getMovementContext(tripId);
    if (!context) {
      return send(socket, { type: 'error', message: 'Trip not found.' });
    }
    trip = {
      driverId: fromDb.driverId,
      routePath: fromDb.routePath,
      detector: initialDetectorState(),
      movement: initialMovementState(context.arrived),
      context: { stops: context.stops, destination: context.destination },
      lastPingMs: null,
    };
    tracked.set(tripId, trip);
  } else if (trip.driverId !== ctx.userId) {
    return send(socket, { type: 'error', message: 'Only the trip driver can send locations.' });
  }

  const point = { lat, lng };
  const result = evaluatePing(trip.detector, point, now, trip.routePath, detectorConfig);
  trip.detector = result.state;
  const movement = evaluateMovement(trip.movement, point, now, trip.context, monitorConfig);
  trip.movement = movement.state;
  const silentMs = trip.lastPingMs === null ? 0 : now - trip.lastPingMs;
  trip.lastPingMs = now;

  const recordedAt = await recordLocation(tripId, { lat, lng, speedMps, headingDeg }, result.deviationMeters);

  broadcastToTrip(tripId, {
    type: 'location',
    tripId,
    lat,
    lng,
    speedMps,
    headingDeg,
    deviationMeters: result.deviationMeters === null ? null : Math.round(result.deviationMeters),
    stage: result.state.stage,
    recordedAt,
  });

  if (result.event?.type === 'escalated') {
    const meters = Math.round(result.deviationMeters ?? 0);
    const messages = {
      warning: `Vehicle is ${meters} m off the planned route.`,
      admin_alert: `Vehicle has stayed off the planned route (now ${meters} m away). Admins notified.`,
      sos: `Vehicle has been off the planned route too long (${meters} m away). Automatic SOS raised.`,
    } as const;

    await raiseAlert({
      tripId,
      raisedBy: null,
      level: result.event.level,
      source: 'detector',
      location: point,
      deviationMeters: result.deviationMeters,
      message: messages[result.event.level],
    });
  } else if (result.event?.type === 'back_on_route') {
    broadcastToTrip(tripId, {
      type: 'back_on_route',
      tripId,
      previousStage: result.event.previousStage,
    });
  }

  if (silentMs >= monitorConfig.signalLostSeconds * 1000) {
    broadcastToTrip(tripId, { type: 'signal_restored', tripId, silentSeconds: Math.round(silentMs / 1000) });
  }

  // Stall + trip-end detection.
  for (const event of movement.events) {
    if (event.type === 'stall') {
      const minutes = Math.max(1, Math.round(event.stoppedSeconds / 60));
      await raiseAlert({
        tripId,
        raisedBy: null,
        level: event.level,
        source: 'detector',
        kind: 'stall',
        location: point,
        message:
          event.level === 'warning'
            ? `Vehicle has been stopped for ${minutes} min away from any stop.`
            : `Vehicle still stopped after ${minutes} min away from any stop. Admins notified.`,
      });
    } else if (event.type === 'stall_cleared') {
      broadcastToTrip(tripId, { type: 'stall_cleared', tripId, previousLevel: event.previousLevel });
    } else if (event.type === 'arrived') {
      const arrivedAt = await markArrived(tripId);
      if (arrivedAt) {
        broadcastToTrip(tripId, {
          type: 'trip_arrived',
          tripId,
          arrivedAt,
          autoCompleteSeconds: monitorConfig.autoCompleteSeconds,
        });
        log('info', 'trip_arrived', { tripId });
      }
    }
  }
}

async function handleMessage(socket: WebSocket, ctx: ClientContext, raw: string): Promise<void> {
  let message: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object');
    message = parsed as Record<string, unknown>;
  } catch {
    return send(socket, { type: 'error', message: 'Messages must be JSON objects.' });
  }

  switch (message.type) {
    case 'ping':
      return send(socket, { type: 'pong' });

    case 'join': {
      const { tripId } = message;
      if (!isUuid(tripId)) {
        return send(socket, { type: 'error', message: 'tripId is required.' });
      }
      const access = await getTripAccess(ctx.userId, tripId);
      if (!access) {
        return send(socket, { type: 'error', message: 'You are not on this trip.', tripId });
      }
      ctx.joined.set(tripId, access);
      joinTrip(tripId, socket);
      return send(socket, { type: 'joined', tripId, as: access });
    }

    case 'leave': {
      const { tripId } = message;
      if (typeof tripId === 'string') {
        ctx.joined.delete(tripId);
        leaveTrip(tripId, socket);
      }
      return send(socket, { type: 'left', tripId });
    }

    case 'join_admin': {
      // Re-read the role: it may have changed since the socket opened.
      const role = await getUserRole(ctx.userId);
      if (role !== 'admin') {
        return send(socket, { type: 'error', message: 'Admin access required.' });
      }
      joinAdmins(socket);
      return send(socket, { type: 'joined', tripId: null, as: 'admin_feed' });
    }

    case 'location':
      return handleLocation(socket, ctx, message);

    default:
      return send(socket, { type: 'error', message: `Unknown message type: ${String(message.type)}` });
  }
}

function rejectUpgrade(socket: import('node:stream').Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export function attachRealtime(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 });
  wssRef = wss;

  server.on('upgrade', async (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      return rejectUpgrade(socket, 404, 'Not Found');
    }

    let userId: string;
    try {
      userId = verifyToken(url.searchParams.get('token') ?? '');
    } catch {
      log('warn', 'ws_rejected', { reason: 'bad_token', ip: request.socket.remoteAddress });
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    const role = await getUserRole(userId).catch(() => null);
    if (!role) {
      log('warn', 'ws_rejected', { reason: 'unknown_user', userId });
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      const ctx: ClientContext = {
        userId,
        role,
        isAlive: true,
        lastPingAcceptedAt: 0,
        joined: new Map(),
      };

      ws.on('pong', () => {
        ctx.isAlive = true;
      });

      ws.on('message', (data) => {
        handleMessage(ws, ctx, data.toString()).catch((error) => {
          console.error('WebSocket message error:', error);
          send(ws, { type: 'error', message: 'Server error handling that message.' });
        });
      });

      ws.on('close', (code) => {
        leaveAll(ws);
        log('info', 'ws_closed', { userId, code, connections: wss.clients.size });
      });
      ws.on('error', (error) => {
        leaveAll(ws);
        log('warn', 'ws_error', { userId, error: error.message });
      });

      (ws as WebSocket & { ctx?: ClientContext }).ctx = ctx;
      log('info', 'ws_connected', { userId, role, connections: wss.clients.size });
      send(ws, { type: 'hello', userId, role });
    });
  });

  // Heartbeat: drop connections that stopped answering (phone went to
  // sleep, lost signal) so rooms don't fill with dead sockets.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const ctx = (ws as WebSocket & { ctx?: ClientContext }).ctx;
      if (!ctx) continue;
      if (!ctx.isAlive) {
        leaveAll(ws);
        ws.terminate();
        continue;
      }
      ctx.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}
