// Module 4: database side of the stall / trip-end / signal-lost / overdue
// detectors (the rules themselves are pure, in trip-monitor.ts).
//  - getMovementContext / markArrived: used per GPS ping by ws-server.ts
//  - runMonitorSweep: runs every 15 s over all in-progress trips and
//    raises "signal lost" and "overdue" alerts, and auto-completes trips
//    that arrived but were never completed.
import { pool } from '../db/client.js';
import { GeoPoint, haversineMeters } from '../routing/graph.js';
import { raiseAlert, hasAlertSince } from './alerts-service.js';
import { evaluateSweep, MonitorConfig, monitorConfigFromEnv } from './trip-monitor.js';
import { autoCompleteTrip } from '../trips/trip-finish.js';
import { broadcastToTrip } from '../realtime/hub.js';

export const monitorConfig: MonitorConfig = monitorConfigFromEnv();

export async function getMovementContext(
  tripId: string,
): Promise<{ stops: GeoPoint[]; destination: GeoPoint; arrived: boolean } | null> {
  const result = await pool.query<{
    stops: GeoPoint[] | null;
    origin_lat: number;
    origin_lng: number;
    destination_lat: number;
    destination_lng: number;
    arrived_at: Date | null;
  }>(
    `SELECT stops, origin_lat, origin_lng, destination_lat, destination_lng, arrived_at
     FROM trips WHERE id = $1`,
    [tripId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const origin = { lat: row.origin_lat, lng: row.origin_lng };
  const destination = { lat: row.destination_lat, lng: row.destination_lng };
  const stops = Array.isArray(row.stops) && row.stops.length > 0 ? row.stops : [origin, destination];
  return { stops, destination, arrived: row.arrived_at !== null };
}

// First arrival only; returns the time, or null if already recorded.
export async function markArrived(tripId: string): Promise<Date | null> {
  const result = await pool.query<{ arrived_at: Date }>(
    `UPDATE trips SET arrived_at = now()
     WHERE id = $1 AND arrived_at IS NULL AND status = 'in_progress'
     RETURNING arrived_at`,
    [tripId],
  );
  return result.rows[0]?.arrived_at ?? null;
}

export type SweepSummary = { checked: number; signalLost: number; overdue: number; autoCompleted: number };
export let lastSweep: { at: Date; summary: SweepSummary } | null = null;

export async function runMonitorSweep(now: Date = new Date(), config: MonitorConfig = monitorConfig): Promise<SweepSummary> {
  const trips = await pool.query<{
    id: string;
    started_at: Date;
    route_time_seconds: number | null;
    arrived_at: Date | null;
    destination_lat: number;
    destination_lng: number;
    last_lat: number | null;
    last_lng: number | null;
    last_at: Date | null;
  }>(
    `SELECT trips.id, trips.started_at, trips.route_time_seconds, trips.arrived_at,
            trips.destination_lat, trips.destination_lng,
            last.lat AS last_lat, last.lng AS last_lng, last.recorded_at AS last_at
     FROM trips
     LEFT JOIN LATERAL (
       SELECT lat, lng, recorded_at FROM trip_locations
       WHERE trip_id = trips.id ORDER BY recorded_at DESC LIMIT 1
     ) last ON true
     -- A trip "in progress" for over a day is stale data (e.g. an old test
     -- trip nobody completed), not a live emergency: leave it out.
     WHERE trips.status = 'in_progress' AND trips.started_at IS NOT NULL
       AND trips.started_at > now() - interval '24 hours'`,
  );

  const summary: SweepSummary = { checked: trips.rows.length, signalLost: 0, overdue: 0, autoCompleted: 0 };

  for (const trip of trips.rows) {
    const destination = { lat: trip.destination_lat, lng: trip.destination_lng };
    const last = trip.last_lat !== null && trip.last_lng !== null ? { lat: trip.last_lat, lng: trip.last_lng } : null;
    const decision = evaluateSweep(
      {
        nowMs: now.getTime(),
        startedAtMs: trip.started_at.getTime(),
        expectedSeconds: trip.route_time_seconds,
        lastPingMs: trip.last_at ? trip.last_at.getTime() : null,
        arrivedAtMs: trip.arrived_at ? trip.arrived_at.getTime() : null,
        lastPingNearDestination: !last || haversineMeters(last, destination) <= config.arrivalRadiusMeters * 2,
      },
      config,
    );

    if (decision.autoComplete) {
      if (await autoCompleteTrip(trip.id)) summary.autoCompleted += 1;
      continue;
    }

    if (decision.signalLost && !(await hasAlertSince(trip.id, 'signal_lost', trip.last_at))) {
      const minutes = Math.max(1, Math.round((decision.silentSeconds ?? 0) / 60));
      await raiseAlert({
        tripId: trip.id,
        raisedBy: null,
        level: 'admin_alert',
        source: 'detector',
        kind: 'signal_lost',
        location: last,
        message: `No location from the vehicle for ${minutes} min. The map shows where it was last seen.`,
      });
      broadcastToTrip(trip.id, { type: 'signal_lost', tripId: trip.id, silentSeconds: decision.silentSeconds });
      summary.signalLost += 1;
    }

    if (decision.overdue && !(await hasAlertSince(trip.id, 'overdue', null))) {
      const elapsedMin = Math.round((now.getTime() - trip.started_at.getTime()) / 60000);
      const expectedMin = Math.round((trip.route_time_seconds ?? 0) / 60);
      await raiseAlert({
        tripId: trip.id,
        raisedBy: null,
        level: 'admin_alert',
        source: 'detector',
        kind: 'overdue',
        location: last,
        message: `Trip has been running ${elapsedMin} min and hasn't reached its destination (route takes about ${expectedMin} min).`,
      });
      summary.overdue += 1;
    }
  }

  lastSweep = { at: now, summary };
  return summary;
}
