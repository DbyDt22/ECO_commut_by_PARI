// Module 4: trip lifecycle (scheduled -> in_progress -> completed) and the
// read model the live-tracking screens use.
import { pool } from '../db/client.js';
import { GeoPoint } from '../routing/graph.js';
import { computeRoute } from '../routing/route-service.js';

export type DriverTripRow = {
  id: string;
  status: string;
  departure_time: Date;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  seat_capacity: number;
  seats_booked: number;
  started_at: Date | null;
  plate: string;
  model: string;
};

// The driver's own trips that still matter: scheduled or running, plus
// anything completed in the last 24 h (so a just-finished trip doesn't
// vanish from their list instantly).
export async function listDriverTrips(driverId: string): Promise<DriverTripRow[]> {
  const result = await pool.query<DriverTripRow>(
    `SELECT trips.id, trips.status, trips.departure_time,
            trips.origin_lat, trips.origin_lng, trips.destination_lat, trips.destination_lng,
            trips.seat_capacity, trips.seats_booked, trips.started_at,
            vehicles.plate, vehicles.model
     FROM trips
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.driver_id = $1
       AND (trips.status IN ('scheduled', 'in_progress')
            OR (trips.status = 'completed' AND trips.completed_at > now() - interval '24 hours'))
     ORDER BY (trips.status = 'in_progress') DESC, trips.departure_time ASC
     LIMIT 50`,
    [driverId],
  );
  return result.rows;
}

// Builds the planned route polyline over the trip's ordered stops by
// routing each leg with M1's computeRoute(). The stops themselves are
// included so the polyline starts/ends exactly where riders board/alight.
// A leg with no routable path falls back to a straight line, so the
// detector always has something to measure against.
export async function buildRoutePath(stops: GeoPoint[]): Promise<GeoPoint[]> {
  const path: GeoPoint[] = [];

  for (let i = 0; i < stops.length - 1; i += 1) {
    const from = stops[i];
    const to = stops[i + 1];
    const leg = await computeRoute(from, to, 'time');

    path.push(from);
    if (leg.found) {
      path.push(...leg.path);
    }
  }

  if (stops.length > 0) {
    path.push(stops[stops.length - 1]);
  }

  // Drop consecutive duplicates (leg joins repeat the shared junction).
  return path.filter(
    (point, index) =>
      index === 0 || point.lat !== path[index - 1].lat || point.lng !== path[index - 1].lng,
  );
}

export type StartTripResult =
  | { ok: true; routePath: GeoPoint[]; startedAt: Date }
  | { ok: false; reason: 'not_found' | 'not_your_trip' | 'not_scheduled' };

export async function startTrip(driverId: string, tripId: string): Promise<StartTripResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tripResult = await client.query<{
      driver_id: string;
      status: string;
      stops: GeoPoint[];
      origin_lat: number;
      origin_lng: number;
      destination_lat: number;
      destination_lng: number;
    }>(
      `SELECT driver_id, status, stops, origin_lat, origin_lng, destination_lat, destination_lng
       FROM trips WHERE id = $1 FOR UPDATE`,
      [tripId],
    );

    const trip = tripResult.rows[0];
    if (!trip) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    if (trip.driver_id !== driverId) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_your_trip' };
    }
    if (trip.status !== 'scheduled') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_scheduled' };
    }

    // Trips created before M2 Step 5 have an empty stops list.
    const stops =
      Array.isArray(trip.stops) && trip.stops.length >= 2
        ? trip.stops
        : [
            { lat: trip.origin_lat, lng: trip.origin_lng },
            { lat: trip.destination_lat, lng: trip.destination_lng },
          ];

    const routePath = await buildRoutePath(stops);

    // PostGIS copy of the same polyline (trips.route_geom), for spatial
    // queries and the ST_Distance validation script. WKT is lng lat order.
    const routeWkt =
      routePath.length >= 2 ? `LINESTRING(${routePath.map((p) => `${p.lng} ${p.lat}`).join(', ')})` : null;

    const updated = await client.query<{ started_at: Date }>(
      `UPDATE trips
       SET status = 'in_progress', started_at = now(), route_path = $2::jsonb,
           route_geom = CASE WHEN $3::text IS NULL THEN NULL ELSE ST_GeogFromText($3::text) END
       WHERE id = $1
       RETURNING started_at`,
      [tripId, JSON.stringify(routePath), routeWkt],
    );

    await client.query('COMMIT');
    return { ok: true, routePath, startedAt: updated.rows[0].started_at };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export type CompleteTripResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_your_trip' | 'not_in_progress' };

export async function completeTrip(driverId: string, tripId: string): Promise<CompleteTripResult> {
  const result = await pool.query<{ driver_id: string; status: string }>(
    'SELECT driver_id, status FROM trips WHERE id = $1',
    [tripId],
  );
  const trip = result.rows[0];
  if (!trip) return { ok: false, reason: 'not_found' };
  if (trip.driver_id !== driverId) return { ok: false, reason: 'not_your_trip' };

  // The status check is in the UPDATE itself, so two concurrent
  // "complete" calls can't both succeed.
  const updated = await pool.query(
    `UPDATE trips SET status = 'completed', completed_at = now()
     WHERE id = $1 AND status = 'in_progress'`,
    [tripId],
  );
  if (updated.rowCount === 0) return { ok: false, reason: 'not_in_progress' };
  return { ok: true };
}

export type LiveTrip = {
  id: string;
  status: string;
  departureTime: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  arrivedAt: Date | null; // Module 4 trip-end detection
  origin: GeoPoint;
  destination: GeoPoint;
  stops: GeoPoint[];
  routePath: GeoPoint[];
  routeDistanceMeters: number | null;
  routeTimeSeconds: number | null;
  seatCapacity: number;
  seatsBooked: number;
  vehiclePlate: string;
  vehicleModel: string;
  driverName: string;
  lastLocation: {
    lat: number;
    lng: number;
    speedMps: number | null;
    headingDeg: number | null;
    deviationMeters: number | null;
    recordedAt: Date;
  } | null;
};

export async function getLiveTrip(tripId: string): Promise<LiveTrip | null> {
  const result = await pool.query<{
    id: string;
    status: string;
    departure_time: Date;
    started_at: Date | null;
    completed_at: Date | null;
    arrived_at: Date | null;
    origin_lat: number;
    origin_lng: number;
    destination_lat: number;
    destination_lng: number;
    stops: GeoPoint[];
    route_path: GeoPoint[] | null;
    route_distance_meters: number | null;
    route_time_seconds: number | null;
    seat_capacity: number;
    seats_booked: number;
    plate: string;
    model: string;
    driver_name: string;
  }>(
    `SELECT trips.id, trips.status, trips.departure_time, trips.started_at, trips.completed_at, trips.arrived_at,
            trips.origin_lat, trips.origin_lng, trips.destination_lat, trips.destination_lng,
            trips.stops, trips.route_path, trips.route_distance_meters, trips.route_time_seconds,
            trips.seat_capacity, trips.seats_booked,
            vehicles.plate, vehicles.model, users.full_name AS driver_name
     FROM trips
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     JOIN users ON users.id = trips.driver_id
     WHERE trips.id = $1`,
    [tripId],
  );
  const row = result.rows[0];
  if (!row) return null;

  const locationResult = await pool.query<{
    lat: number;
    lng: number;
    speed_mps: number | null;
    heading_deg: number | null;
    deviation_meters: number | null;
    recorded_at: Date;
  }>(
    `SELECT lat, lng, speed_mps, heading_deg, deviation_meters, recorded_at
     FROM trip_locations WHERE trip_id = $1
     ORDER BY recorded_at DESC LIMIT 1`,
    [tripId],
  );
  const loc = locationResult.rows[0];

  return {
    id: row.id,
    status: row.status,
    departureTime: row.departure_time,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    arrivedAt: row.arrived_at,
    origin: { lat: row.origin_lat, lng: row.origin_lng },
    destination: { lat: row.destination_lat, lng: row.destination_lng },
    stops: row.stops,
    routePath: row.route_path ?? [],
    routeDistanceMeters: row.route_distance_meters,
    routeTimeSeconds: row.route_time_seconds,
    seatCapacity: row.seat_capacity,
    seatsBooked: row.seats_booked,
    vehiclePlate: row.plate,
    vehicleModel: row.model,
    driverName: row.driver_name,
    lastLocation: loc
      ? {
          lat: loc.lat,
          lng: loc.lng,
          speedMps: loc.speed_mps,
          headingDeg: loc.heading_deg,
          deviationMeters: loc.deviation_meters,
          recordedAt: loc.recorded_at,
        }
      : null,
  };
}

// Loaded lazily by the WebSocket server when it sees a ping for a trip it
// has no in-memory state for yet (e.g. after a server restart mid-trip).
export async function getTripForTracking(
  tripId: string,
): Promise<{ driverId: string; status: string; routePath: GeoPoint[] } | null> {
  const result = await pool.query<{ driver_id: string; status: string; route_path: GeoPoint[] | null }>(
    'SELECT driver_id, status, route_path FROM trips WHERE id = $1',
    [tripId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { driverId: row.driver_id, status: row.status, routePath: row.route_path ?? [] };
}

export async function recordLocation(
  tripId: string,
  ping: { lat: number; lng: number; speedMps: number | null; headingDeg: number | null },
  deviationMeters: number | null,
): Promise<Date> {
  const result = await pool.query<{ recorded_at: Date }>(
    `INSERT INTO trip_locations (trip_id, lat, lng, speed_mps, heading_deg, deviation_meters)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING recorded_at`,
    [tripId, ping.lat, ping.lng, ping.speedMps, ping.headingDeg, deviationMeters],
  );
  return result.rows[0].recorded_at;
}

// --- Driver Home: passengers / waitlist ("Requests") + weekly seat fill ---

export type TripPassenger = {
  bookingId: string;
  riderName: string;
  status: 'confirmed' | 'waitlisted';
  seatNumber: number | null;
  seatNumbers: number[];
  seatCount: number;
  waitlistPosition: number | null;
  hasCustomStop: boolean;
  bookedAt: Date;
};

// Everyone currently holding or waiting for a seat on one trip, in seat
// order then FIFO waitlist order. Caller must already have checked the
// trip belongs to them.
export async function listTripPassengers(tripId: string): Promise<TripPassenger[]> {
  const result = await pool.query<{
    id: string;
    full_name: string;
    status: 'confirmed' | 'waitlisted';
    seat_number: number | null;
    seat_numbers: number[] | null;
    seat_count: number;
    pickup_lat: number | null;
    created_at: Date;
  }>(
    `SELECT bookings.id, users.full_name, bookings.status, bookings.seat_number,
            bookings.seat_numbers, bookings.seat_count, bookings.pickup_lat, bookings.created_at
     FROM bookings
     JOIN users ON users.id = bookings.rider_id
     WHERE bookings.trip_id = $1 AND bookings.status IN ('confirmed', 'waitlisted')
     ORDER BY (bookings.status = 'waitlisted'), bookings.seat_number NULLS LAST, bookings.created_at`,
    [tripId],
  );

  let position = 0;
  return result.rows.map((row) => ({
    bookingId: row.id,
    riderName: row.full_name,
    status: row.status,
    seatNumber: row.seat_number,
    seatNumbers: row.seat_numbers ?? (row.seat_number !== null ? [row.seat_number] : []),
    seatCount: row.seat_count,
    waitlistPosition: row.status === 'waitlisted' ? ++position : null,
    hasCustomStop: row.pickup_lat !== null,
    bookedAt: row.created_at,
  }));
}

export type DriverWeekSummary = {
  weekStart: Date;
  trips: number;
  seatsBooked: number;
  seatCapacity: number;
  fillPercent: number | null; // null when there are no trips this week
  waitingRequests: number;
};

// This calendar week (Monday 00:00 to next Monday, database time zone):
// how full the driver's non-cancelled trips are, plus how many riders are
// waitlisted on their upcoming trips.
export async function getDriverWeekSummary(driverId: string): Promise<DriverWeekSummary> {
  const week = await pool.query<{ week_start: Date; trips: string; booked: string | null; capacity: string | null }>(
    `SELECT date_trunc('week', now()) AS week_start,
            count(*) AS trips,
            sum(seats_booked) AS booked,
            sum(seat_capacity) AS capacity
     FROM trips
     WHERE driver_id = $1
       AND status <> 'cancelled'
       AND departure_time >= date_trunc('week', now())
       AND departure_time < date_trunc('week', now()) + interval '7 days'`,
    [driverId],
  );

  const waiting = await pool.query<{ count: string }>(
    `SELECT count(*) FROM bookings
     JOIN trips ON trips.id = bookings.trip_id
     WHERE trips.driver_id = $1
       AND trips.status = 'scheduled'
       AND trips.departure_time > now()
       AND bookings.status = 'waitlisted'`,
    [driverId],
  );

  const row = week.rows[0];
  const seatsBooked = Number(row.booked ?? 0);
  const seatCapacity = Number(row.capacity ?? 0);

  return {
    weekStart: row.week_start,
    trips: Number(row.trips),
    seatsBooked,
    seatCapacity,
    fillPercent: seatCapacity > 0 ? Math.round((seatsBooked / seatCapacity) * 100) : null,
    waitingRequests: Number(waiting.rows[0].count),
  };
}
