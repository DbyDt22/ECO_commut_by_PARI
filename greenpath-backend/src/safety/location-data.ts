// Module 4: protection of location data.
//  - Access: the full GPS track of a trip is admin-only (getTripTrack,
//    behind requireRole('admin')). People on the trip only ever get the
//    live position and the last known point.
//  - Retention: GPS pings of finished trips are deleted after
//    SAFETY_LOCATION_RETENTION_DAYS (default 30). The trip itself, its
//    alerts (with their location) and fares are kept.
import { pool } from '../db/client.js';

export function retentionDaysFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.SAFETY_LOCATION_RETENTION_DAYS);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 30;
}

export async function purgeOldLocations(days: number = retentionDaysFromEnv()): Promise<number> {
  const result = await pool.query(
    `DELETE FROM trip_locations
     WHERE trip_id IN (
       SELECT id FROM trips
       WHERE status IN ('completed', 'cancelled')
         AND coalesce(completed_at, departure_time) < now() - make_interval(days => $1)
     )`,
    [days],
  );
  return result.rowCount ?? 0;
}

export type TrackPoint = { lat: number; lng: number; deviationMeters: number | null; recordedAt: Date };

// The driven track, evenly thinned to at most maxPoints (first and last
// points always kept) so a long trip still draws quickly.
export async function getTripTrack(tripId: string, maxPoints = 500): Promise<{ total: number; points: TrackPoint[] }> {
  const result = await pool.query<{ lat: number; lng: number; deviation_meters: number | null; recorded_at: Date }>(
    `SELECT lat, lng, deviation_meters, recorded_at FROM trip_locations
     WHERE trip_id = $1 ORDER BY recorded_at ASC`,
    [tripId],
  );
  const rows = result.rows;
  let picked = rows;
  if (rows.length > maxPoints) {
    const step = (rows.length - 1) / (maxPoints - 1);
    picked = Array.from({ length: maxPoints }, (_, i) => rows[Math.round(i * step)]);
  }
  return {
    total: rows.length,
    points: picked.map((r) => ({ lat: r.lat, lng: r.lng, deviationMeters: r.deviation_meters, recordedAt: r.recorded_at })),
  };
}
