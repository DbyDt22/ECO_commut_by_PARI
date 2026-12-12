// Module 5 (part 1): data for the shuttle admin web dashboard.
// Every function here is called only from routes guarded by
// requireRole('admin'). All numbers come straight from the live tables —
// nothing is cached or estimated.
import { pool } from '../db/client.js';
import { GeoPoint } from '../routing/graph.js';
import { insertTrip, planTripRoute, SHUTTLE_MIN_SEATS, type TripRow } from '../trips/trips-service.js';

// ---------------------------------------------------------------- overview

export type AdminOverview = {
  generatedAt: Date;
  today: {
    trips: number;
    scheduled: number;
    inProgress: number;
    completed: number;
    cancelled: number;
    seatsBooked: number;
    seatCapacity: number;
    fillPercent: number | null;
  };
  liveTrips: number;
  bookingsToday: number;
  waitlisted: number;
  openAlerts: { warning: number; admin_alert: number; sos: number; total: number };
  employees: number;
  admins: number;
  activeVehicles: number;
  // Last 7 days, oldest first, one entry per day (days with no trips = 0).
  last7Days: Array<{ day: string; trips: number; seatsBooked: number; seatCapacity: number }>;
};

const n = (value: string | number | null | undefined) => Number(value ?? 0);

export async function getOverview(): Promise<AdminOverview> {
  const [today, live, bookings, waitlisted, alerts, people, vehicles, week] = await Promise.all([
    pool.query(
      `SELECT count(*) AS trips,
              count(*) FILTER (WHERE status = 'scheduled')   AS scheduled,
              count(*) FILTER (WHERE status = 'in_progress') AS in_progress,
              count(*) FILTER (WHERE status = 'completed')   AS completed,
              count(*) FILTER (WHERE status = 'cancelled')   AS cancelled,
              coalesce(sum(seats_booked) FILTER (WHERE status <> 'cancelled'), 0)  AS booked,
              coalesce(sum(seat_capacity) FILTER (WHERE status <> 'cancelled'), 0) AS capacity
       FROM trips
       WHERE departure_time >= date_trunc('day', now())
         AND departure_time <  date_trunc('day', now()) + interval '1 day'`,
    ),
    pool.query(`SELECT count(*) FROM trips WHERE status = 'in_progress'`),
    pool.query(`SELECT count(*) FROM bookings WHERE created_at >= date_trunc('day', now())`),
    pool.query(
      `SELECT count(*) FROM bookings JOIN trips ON trips.id = bookings.trip_id
       WHERE bookings.status = 'waitlisted' AND trips.status = 'scheduled'`,
    ),
    pool.query(`SELECT level, count(*) FROM safety_alerts WHERE status <> 'resolved' GROUP BY level`),
    pool.query(`SELECT count(*) AS employees, count(*) FILTER (WHERE role = 'admin') AS admins FROM users`),
    pool.query(`SELECT count(*) FROM vehicles WHERE is_active`),
    pool.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day,
              count(trips.id) AS trips,
              coalesce(sum(trips.seats_booked), 0)  AS booked,
              coalesce(sum(trips.seat_capacity), 0) AS capacity
       FROM generate_series(date_trunc('day', now()) - interval '6 days', date_trunc('day', now()), interval '1 day') AS day
       LEFT JOIN trips
         ON trips.departure_time >= day AND trips.departure_time < day + interval '1 day'
        AND trips.status <> 'cancelled'
       GROUP BY day ORDER BY day`,
    ),
  ]);

  const t = today.rows[0];
  const capacity = n(t.capacity);
  const alertCounts = { warning: 0, admin_alert: 0, sos: 0, total: 0 };
  for (const row of alerts.rows as Array<{ level: 'warning' | 'admin_alert' | 'sos'; count: string }>) {
    alertCounts[row.level] = n(row.count);
    alertCounts.total += n(row.count);
  }

  return {
    generatedAt: new Date(),
    today: {
      trips: n(t.trips),
      scheduled: n(t.scheduled),
      inProgress: n(t.in_progress),
      completed: n(t.completed),
      cancelled: n(t.cancelled),
      seatsBooked: n(t.booked),
      seatCapacity: capacity,
      fillPercent: capacity > 0 ? Math.round((n(t.booked) / capacity) * 100) : null,
    },
    liveTrips: n(live.rows[0].count),
    bookingsToday: n(bookings.rows[0].count),
    waitlisted: n(waitlisted.rows[0].count),
    openAlerts: alertCounts,
    employees: n(people.rows[0].employees),
    admins: n(people.rows[0].admins),
    activeVehicles: n(vehicles.rows[0].count),
    last7Days: week.rows.map((row) => ({
      day: row.day,
      trips: n(row.trips),
      seatsBooked: n(row.booked),
      seatCapacity: n(row.capacity),
    })),
  };
}

// ---------------------------------------------------------------- trips

export type AdminTripRow = {
  id: string;
  status: string;
  departureTime: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  arrivedAt: Date | null; // Module 4 trip-end detection
  autoCompleted: boolean;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsBooked: number;
  waitlisted: number;
  womenOnly: boolean;
  routeDistanceMeters: number | null;
  driverId: string;
  driverName: string;
  vehicleId: string;
  vehiclePlate: string;
  vehicleModel: string;
  openAlerts: number;
};

const TRIP_SELECT = `
  SELECT trips.id, trips.status, trips.departure_time, trips.started_at, trips.completed_at,
         trips.arrived_at, trips.auto_completed,
         trips.origin_lat, trips.origin_lng, trips.destination_lat, trips.destination_lng,
         trips.seat_capacity, trips.seats_booked, trips.women_only, trips.route_distance_meters,
         trips.driver_id, users.full_name AS driver_name,
         vehicles.id AS vehicle_id, vehicles.plate, vehicles.model,
         (SELECT count(*) FROM bookings b WHERE b.trip_id = trips.id AND b.status = 'waitlisted') AS waitlisted,
         (SELECT count(*) FROM safety_alerts a WHERE a.trip_id = trips.id AND a.status <> 'resolved') AS open_alerts
  FROM trips
  JOIN users ON users.id = trips.driver_id
  JOIN vehicles ON vehicles.id = trips.vehicle_id`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toTripRow(row: any): AdminTripRow {
  return {
    id: row.id,
    status: row.status,
    departureTime: row.departure_time,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    arrivedAt: row.arrived_at,
    autoCompleted: row.auto_completed,
    origin: { lat: row.origin_lat, lng: row.origin_lng },
    destination: { lat: row.destination_lat, lng: row.destination_lng },
    seatCapacity: row.seat_capacity,
    seatsBooked: row.seats_booked,
    waitlisted: n(row.waitlisted),
    womenOnly: row.women_only,
    routeDistanceMeters: row.route_distance_meters,
    driverId: row.driver_id,
    driverName: row.driver_name,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.plate,
    vehicleModel: row.model,
    openAlerts: n(row.open_alerts),
  };
}

export type TripFilter = {
  status?: 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
  from?: Date;
  to?: Date;
  search?: string; // driver name or plate
};

export async function listTrips(filter: TripFilter): Promise<AdminTripRow[]> {
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    values.push(value);
    where.push(sql.replace('?', `$${values.length}`));
  };
  if (filter.status) add('trips.status = ?', filter.status);
  if (filter.from) add('trips.departure_time >= ?', filter.from);
  if (filter.to) add('trips.departure_time < ?', filter.to);
  if (filter.search) {
    values.push(`%${filter.search}%`);
    where.push(`(users.full_name ILIKE $${values.length} OR vehicles.plate ILIKE $${values.length})`);
  }

  const result = await pool.query(
    `${TRIP_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY (trips.status = 'in_progress') DESC, trips.departure_time DESC
     LIMIT 300`,
    values,
  );
  return result.rows.map(toTripRow);
}

export async function getTrip(tripId: string): Promise<(AdminTripRow & { routePath: GeoPoint[]; stops: GeoPoint[] }) | null> {
  const result = await pool.query(
    `SELECT t.*, trips.route_path, trips.stops FROM (${TRIP_SELECT} WHERE trips.id = $1) t
     JOIN trips ON trips.id = t.id`,
    [tripId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { ...toTripRow(row), routePath: row.route_path ?? [], stops: row.stops ?? [] };
}

export type CancelTripResult =
  | { ok: true; cancelledBookings: number }
  | { ok: false; reason: 'not_found' | 'not_cancellable' };

// Admin cancels a trip that hasn't started: the trip and every active
// booking on it (seated + waitlisted) are cancelled in one transaction.
export async function cancelTrip(tripId: string): Promise<CancelTripResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const trip = await client.query<{ status: string }>('SELECT status FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
    if (!trip.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    if (trip.rows[0].status !== 'scheduled') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_cancellable' };
    }
    const bookings = await client.query(
      `UPDATE bookings SET status = 'cancelled' WHERE trip_id = $1 AND status IN ('confirmed', 'waitlisted')`,
      [tripId],
    );
    await client.query(`UPDATE trips SET status = 'cancelled', seats_booked = 0 WHERE id = $1`, [tripId]);
    await client.query('COMMIT');
    return { ok: true, cancelledBookings: bookings.rowCount ?? 0 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- schedule shuttles

export type RepeatRule = 'once' | 'weekdays' | 'daily';

// A repeating trip is created for this many days, starting on the chosen date.
export const REPEAT_HORIZON_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

// Every departure the rule produces, at the same clock time each day.
// utcOffsetMinutes is the admin's local offset, so "weekdays" means
// Mon-Fri where the admin is (Sri Lanka has no daylight saving, so a
// fixed offset is exact).
export function shuttleDepartures(first: Date, repeat: RepeatRule, utcOffsetMinutes: number): Date[] {
  if (repeat === 'once') return [first];
  const dates: Date[] = [];
  for (let day = 0; day < REPEAT_HORIZON_DAYS; day += 1) {
    const departure = new Date(first.getTime() + day * DAY_MS);
    const localWeekday = new Date(departure.getTime() + utcOffsetMinutes * 60_000).getUTCDay();
    if (repeat === 'weekdays' && (localWeekday === 0 || localWeekday === 6)) continue;
    dates.push(departure);
  }
  return dates;
}

export type CreateShuttleInput = {
  vehicleId: string;
  origin: GeoPoint;
  destination: GeoPoint;
  departureTime: Date;
  repeat: RepeatRule;
  utcOffsetMinutes: number;
  womenOnly: boolean;
};

export type CreateShuttleResult =
  | { ok: true; trips: TripRow[]; driverName: string }
  | { ok: false; reason: 'vehicle_not_found' | 'vehicle_inactive' | 'not_a_shuttle' | 'departure_in_past' | 'no_days' };

// Admin schedules shuttle trips on any shuttle-size vehicle; the vehicle's
// owner drives it. The route is computed once and shared by every repeat.
export async function createShuttleTrips(input: CreateShuttleInput): Promise<CreateShuttleResult> {
  if (input.departureTime.getTime() <= Date.now()) return { ok: false, reason: 'departure_in_past' };

  const vehicle = await pool.query<{ driver_id: string; capacity: number; is_active: boolean; full_name: string }>(
    `SELECT vehicles.driver_id, vehicles.capacity, vehicles.is_active, users.full_name
     FROM vehicles JOIN users ON users.id = vehicles.driver_id WHERE vehicles.id = $1`,
    [input.vehicleId],
  );
  const row = vehicle.rows[0];
  if (!row) return { ok: false, reason: 'vehicle_not_found' };
  if (!row.is_active) return { ok: false, reason: 'vehicle_inactive' };
  if (row.capacity < SHUTTLE_MIN_SEATS) return { ok: false, reason: 'not_a_shuttle' };

  const departures = shuttleDepartures(input.departureTime, input.repeat, input.utcOffsetMinutes);
  if (departures.length === 0) return { ok: false, reason: 'no_days' };

  const route = await planTripRoute(input.origin, input.destination);
  const trips: TripRow[] = [];
  for (const departureTime of departures) {
    trips.push(
      await insertTrip(
        row.driver_id,
        row.capacity,
        {
          vehicleId: input.vehicleId,
          origin: input.origin,
          destination: input.destination,
          departureTime,
          womenOnly: input.womenOnly,
        },
        route,
      ),
    );
  }
  return { ok: true, trips, driverName: row.full_name };
}

// ---------------------------------------------------------------- live map

export type LiveTripRow = AdminTripRow & {
  routePath: GeoPoint[];
  lastLocation: { lat: number; lng: number; deviationMeters: number | null; recordedAt: Date } | null;
  highestOpenAlert: 'warning' | 'admin_alert' | 'sos' | null;
};

export async function listLiveTrips(): Promise<LiveTripRow[]> {
  const trips = await pool.query(
    `SELECT t.*, trips.route_path,
            loc.lat AS loc_lat, loc.lng AS loc_lng, loc.deviation_meters AS loc_dev, loc.recorded_at AS loc_at,
            (SELECT level FROM safety_alerts a
             WHERE a.trip_id = t.id AND a.status <> 'resolved'
             ORDER BY CASE level WHEN 'sos' THEN 3 WHEN 'admin_alert' THEN 2 ELSE 1 END DESC
             LIMIT 1) AS highest_alert
     FROM (${TRIP_SELECT} WHERE trips.status = 'in_progress') t
     JOIN trips ON trips.id = t.id
     LEFT JOIN LATERAL (
       SELECT lat, lng, deviation_meters, recorded_at FROM trip_locations
       WHERE trip_id = t.id ORDER BY recorded_at DESC LIMIT 1
     ) loc ON true`,
  );
  return trips.rows.map((row) => ({
    ...toTripRow(row),
    routePath: row.route_path ?? [],
    lastLocation:
      row.loc_lat !== null
        ? { lat: row.loc_lat, lng: row.loc_lng, deviationMeters: row.loc_dev, recordedAt: row.loc_at }
        : null,
    highestOpenAlert: row.highest_alert,
  }));
}

// ---------------------------------------------------------------- fleet

export type AdminVehicleRow = {
  id: string;
  plate: string;
  model: string;
  capacity: number;
  isActive: boolean;
  fuelType: string;
  vehicleClass: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  tripsTotal: number;
  tripsUpcoming: number;
  createdAt: Date;
};

export async function listVehicles(): Promise<AdminVehicleRow[]> {
  const result = await pool.query(
    `SELECT vehicles.id, vehicles.plate, vehicles.model, vehicles.capacity, vehicles.is_active,
            vehicles.fuel_type, vehicles.vehicle_class,
            vehicles.created_at, users.id AS owner_id, users.full_name, users.email,
            count(trips.id) AS trips_total,
            count(trips.id) FILTER (WHERE trips.status = 'scheduled' AND trips.departure_time > now()) AS trips_upcoming
     FROM vehicles
     JOIN users ON users.id = vehicles.driver_id
     LEFT JOIN trips ON trips.vehicle_id = vehicles.id
     GROUP BY vehicles.id, users.id
     ORDER BY vehicles.is_active DESC, vehicles.created_at DESC`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    plate: row.plate,
    model: row.model,
    capacity: row.capacity,
    isActive: row.is_active,
    fuelType: row.fuel_type,
    vehicleClass: row.vehicle_class,
    ownerId: row.owner_id,
    ownerName: row.full_name,
    ownerEmail: row.email,
    tripsTotal: n(row.trips_total),
    tripsUpcoming: n(row.trips_upcoming),
    createdAt: row.created_at,
  }));
}

// Deactivating only stops NEW trips being published with this vehicle;
// trips already scheduled keep running (cancel them separately if needed).
export async function setVehicleActive(vehicleId: string, isActive: boolean): Promise<boolean> {
  const result = await pool.query('UPDATE vehicles SET is_active = $2 WHERE id = $1', [vehicleId, isActive]);
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------- employees

export type AdminEmployeeRow = {
  id: string;
  fullName: string;
  email: string;
  company: string;
  role: string;
  preferredMode: string | null;
  emailVerified: boolean;
  vehicles: number;
  tripsDriven: number;
  bookings: number;
  balanceCents: number;
  womenOnlyStatus: 'none' | 'pending' | 'approved' | 'rejected';
  createdAt: Date;
};

export async function listEmployees(
  search?: string,
  womenOnly?: 'none' | 'pending' | 'approved' | 'rejected',
): Promise<AdminEmployeeRow[]> {
  const values: unknown[] = [];
  const conditions: string[] = [];
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(users.full_name ILIKE $${values.length} OR users.email ILIKE $${values.length})`);
  }
  if (womenOnly) {
    values.push(womenOnly);
    conditions.push(`coalesce(sp.women_only_status, 'none') = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await pool.query(
    `SELECT users.id, users.full_name, users.email, users.company, users.role, users.preferred_mode,
            users.email_verified, users.created_at,
            (SELECT count(*) FROM vehicles v WHERE v.driver_id = users.id) AS vehicles,
            (SELECT count(*) FROM trips t WHERE t.driver_id = users.id AND t.status <> 'cancelled') AS trips_driven,
            (SELECT count(*) FROM bookings b WHERE b.rider_id = users.id AND b.status <> 'cancelled') AS bookings,
            (SELECT coalesce(sum(amount_cents), 0) FROM wallet_ledger w WHERE w.user_id = users.id) AS balance_cents,
            coalesce(sp.women_only_status, 'none') AS women_only_status
     FROM users
     LEFT JOIN safety_preferences sp ON sp.user_id = users.id
     ${where}
     ORDER BY users.created_at DESC
     LIMIT 500`,
    values,
  );
  return result.rows.map((row) => ({
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    company: row.company,
    role: row.role,
    preferredMode: row.preferred_mode,
    emailVerified: row.email_verified,
    vehicles: n(row.vehicles),
    tripsDriven: n(row.trips_driven),
    bookings: n(row.bookings),
    balanceCents: n(row.balance_cents),
    womenOnlyStatus: row.women_only_status,
    createdAt: row.created_at,
  }));
}

export type SetRoleResult = { ok: true } | { ok: false; reason: 'not_found' | 'self' | 'last_admin' };

// Admin <-> normal employee. Guards: you can't change your own role (no
// accidental self-lockout), and the last admin can't be demoted.
export async function setEmployeeRole(actorId: string, userId: string, role: 'admin' | 'rider'): Promise<SetRoleResult> {
  if (actorId === userId) return { ok: false, reason: 'self' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialise role changes so two admins demoting each other at once
    // can't leave zero admins.
    await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const target = await client.query<{ role: string }>('SELECT role FROM users WHERE id = $1', [userId]);
    if (!target.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    if (target.rows[0].role === 'admin' && role !== 'admin') {
      const admins = await client.query<{ count: string }>(`SELECT count(*) FROM users WHERE role = 'admin'`);
      if (n(admins.rows[0].count) <= 1) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'last_admin' };
      }
    }
    await client.query('UPDATE users SET role = $2 WHERE id = $1', [userId, role]);
    await client.query('COMMIT');
    return { ok: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
