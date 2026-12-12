// Who is allowed to see a trip's live data? Used by both the REST live-trip
// endpoint and the WebSocket "join" handshake, so the rule lives in one place:
//  - the trip's own driver
//  - a rider with a CONFIRMED booking on it (waitlisted riders aren't on board)
//  - any admin
import { pool } from '../db/client.js';

export type TripAccess = 'driver' | 'rider' | 'admin';

// Ids come from URLs and WebSocket messages; a malformed one would make
// Postgres throw "invalid input syntax for type uuid". Check first.
export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export async function getUserRole(userId: string): Promise<string | null> {
  const result = await pool.query<{ role: string }>('SELECT role FROM users WHERE id = $1', [userId]);
  return result.rows[0]?.role ?? null;
}

export async function getTripAccess(userId: string, tripId: string): Promise<TripAccess | null> {
  const result = await pool.query<{ driver_id: string; is_rider: boolean; role: string }>(
    `SELECT trips.driver_id,
            EXISTS (
              SELECT 1 FROM bookings
              WHERE bookings.trip_id = trips.id
                AND bookings.rider_id = $1
                AND bookings.status = 'confirmed'
            ) AS is_rider,
            (SELECT role FROM users WHERE id = $1) AS role
     FROM trips
     WHERE trips.id = $2`,
    [userId, tripId],
  );

  const row = result.rows[0];
  if (!row) return null;
  if (row.driver_id === userId) return 'driver';
  if (row.is_rider) return 'rider';
  if (row.role === 'admin') return 'admin';
  return null;
}
