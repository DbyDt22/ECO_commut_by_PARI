// Module 3: wallet — balances, top-ups, employer credit, and settling a
// completed trip's fuel cost through the append-only ledger.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db/client.js';
import { GeoPoint, haversineMeters } from '../routing/graph.js';
import { rideTypeOf } from '../trips/trips-service.js';
import { computeFareSplit, FareBreakdown } from './fare-split.js';

export const CURRENCY = 'LKR';

// Demo self top-up limits (there's no real payment gateway).
export const TOPUP_MIN_CENTS = 100_00; // LKR 100
export const TOPUP_MAX_CENTS = 50_000_00; // LKR 50,000 per top-up
export const TOPUP_DAILY_MAX_CENTS = 100_000_00; // LKR 100,000 per day
// Employer credit limits (per employee, per credit).
export const CREDIT_MAX_CENTS = 100_000_00;

type Queryable = Pick<PoolClient, 'query'>;

// Fuel cost per km, by vehicle size. Defaults are rough 2026 Sri Lankan
// figures (car ~12 km/L, van ~7 km/L at ~LKR 300/L); override in .env.
export function ratePerKmCents(seatCapacity: number): number {
  const read = (name: string, fallback: number) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const lkr =
    rideTypeOf(seatCapacity) === 'shuttle'
      ? read('FUEL_RATE_SHUTTLE_LKR_PER_KM', 45)
      : read('FUEL_RATE_CARPOOL_LKR_PER_KM', 25);
  return Math.round(lkr * 100);
}

export async function getBalanceCents(userId: string, db: Queryable = pool): Promise<number> {
  const result = await db.query<{ balance: string }>(
    'SELECT coalesce(sum(amount_cents), 0) AS balance FROM wallet_ledger WHERE user_id = $1',
    [userId],
  );
  return Number(result.rows[0].balance);
}

export type LedgerEntry = {
  id: string;
  amountCents: number;
  kind: 'topup' | 'employer_credit' | 'ride_fare' | 'ride_earning';
  tripId: string | null;
  note: string;
  createdAt: Date;
  createdByName: string | null;
};

export async function listLedger(userId: string, limit = 50): Promise<LedgerEntry[]> {
  const result = await pool.query(
    `SELECT l.id, l.amount_cents, l.kind, l.trip_id, l.note, l.created_at, u.full_name AS created_by_name
     FROM wallet_ledger l LEFT JOIN users u ON u.id = l.created_by
     WHERE l.user_id = $1
     ORDER BY l.created_at DESC
     LIMIT $2`,
    [userId, limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    amountCents: Number(row.amount_cents),
    kind: row.kind,
    tripId: row.trip_id,
    note: row.note,
    createdAt: row.created_at,
    createdByName: row.created_by_name,
  }));
}

export type TopUpResult =
  | { ok: true; balanceCents: number }
  | { ok: false; reason: 'invalid_amount' | 'daily_limit' };

export async function topUp(userId: string, amountCents: number): Promise<TopUpResult> {
  if (!Number.isInteger(amountCents) || amountCents < TOPUP_MIN_CENTS || amountCents > TOPUP_MAX_CENTS) {
    return { ok: false, reason: 'invalid_amount' };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialise this user's top-ups so two at once can't both slip under the daily cap.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`wallet:${userId}`]);
    const today = await client.query<{ total: string }>(
      `SELECT coalesce(sum(amount_cents), 0) AS total FROM wallet_ledger
       WHERE user_id = $1 AND kind = 'topup' AND created_at >= date_trunc('day', now())`,
      [userId],
    );
    if (Number(today.rows[0].total) + amountCents > TOPUP_DAILY_MAX_CENTS) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'daily_limit' };
    }
    await client.query(
      `INSERT INTO wallet_ledger (id, user_id, amount_cents, kind, note) VALUES ($1, $2, $3, 'topup', 'Demo top-up')`,
      [randomUUID(), userId, amountCents],
    );
    const balanceCents = await getBalanceCents(userId, client);
    await client.query('COMMIT');
    return { ok: true, balanceCents };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export type CreditResult = { ok: true; credited: number } | { ok: false; reason: 'invalid_amount' | 'no_users' };

// Admin: commute allowance to some employees, or to everyone.
export async function employerCredit(
  adminId: string,
  target: { all: true } | { userIds: string[] },
  amountCents: number,
  note: string,
): Promise<CreditResult> {
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > CREDIT_MAX_CENTS) {
    return { ok: false, reason: 'invalid_amount' };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const users =
      'all' in target
        ? await client.query<{ id: string }>('SELECT id FROM users')
        : await client.query<{ id: string }>('SELECT id FROM users WHERE id = ANY($1::uuid[])', [target.userIds]);
    if (users.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'no_users' };
    }
    for (const user of users.rows) {
      await client.query(
        `INSERT INTO wallet_ledger (id, user_id, amount_cents, kind, created_by, note)
         VALUES ($1, $2, $3, 'employer_credit', $4, $5)`,
        [randomUUID(), user.id, amountCents, adminId, note || 'Commute allowance'],
      );
    }
    await client.query('COMMIT');
    return { ok: true, credited: users.rows.length };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------ trip fares

type TripFareRow = {
  id: string;
  driver_id: string;
  status: string;
  seat_capacity: number;
  stops: GeoPoint[] | null;
  route_path: GeoPoint[] | null;
  route_distance_meters: number | null;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  fare_settled_at: Date | null;
  fare_total_cents: string | null; // bigint arrives as text
};

function pathMeters(points: GeoPoint[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) total += haversineMeters(points[i], points[i + 1]);
  return total;
}

// Builds the fare breakdown for a trip from its current stops and
// CONFIRMED bookings. For a completed trip this is the final split; for an
// upcoming one it's an estimate (it changes if people join or cancel).
export async function buildTripFare(tripId: string, db: Queryable = pool): Promise<{ trip: TripFareRow; fare: FareBreakdown } | null> {
  const tripResult = await db.query<TripFareRow>(
    `SELECT id, driver_id, status, seat_capacity, stops, route_path, route_distance_meters,
            origin_lat, origin_lng, destination_lat, destination_lng, fare_settled_at, fare_total_cents
     FROM trips WHERE id = $1`,
    [tripId],
  );
  const trip = tripResult.rows[0];
  if (!trip) return null;

  const bookings = await db.query<{
    id: string;
    rider_id: string;
    pickup_lat: number | null;
    pickup_lng: number | null;
    dropoff_lat: number | null;
    dropoff_lng: number | null;
  }>(
    `SELECT id, rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng
     FROM bookings WHERE trip_id = $1 AND status = 'confirmed' ORDER BY created_at`,
    [tripId],
  );

  const stops =
    Array.isArray(trip.stops) && trip.stops.length >= 2
      ? trip.stops
      : [
          { lat: trip.origin_lat, lng: trip.origin_lng },
          { lat: trip.destination_lat, lng: trip.destination_lng },
        ];

  // Real road distance: the planned road polyline once the trip has
  // started; before that, the direct route's road distance (from creation)
  // is used as a road/straight-line ratio — so this is an estimate.
  const roadDistanceMeters =
    Array.isArray(trip.route_path) && trip.route_path.length >= 2 ? pathMeters(trip.route_path) : null;

  const fare = computeFareSplit({
    stops,
    ratePerKmCents: ratePerKmCents(trip.seat_capacity),
    roadDistanceMeters,
    directRoadDistanceMeters: trip.route_distance_meters,
    riders: bookings.rows.map((b) => ({
      bookingId: b.id,
      riderId: b.rider_id,
      pickup: b.pickup_lat !== null && b.pickup_lng !== null ? { lat: b.pickup_lat, lng: b.pickup_lng } : null,
      dropoff: b.dropoff_lat !== null && b.dropoff_lng !== null ? { lat: b.dropoff_lat, lng: b.dropoff_lng } : null,
    })),
  });
  return { trip, fare };
}

export type SettleResult =
  | { ok: true; alreadySettled: boolean; fare: FareBreakdown | null }
  | { ok: false; reason: 'not_found' | 'not_completed' };

// Charges every confirmed passenger their share and reimburses the driver.
// Idempotent: fare_settled_at + the (booking_id, kind) unique index mean a
// second call does nothing. Balances may go below zero (the ride already
// happened); a negative balance only blocks NEW bookings until topped up.
export async function settleTripFares(tripId: string): Promise<SettleResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query<{ status: string; fare_settled_at: Date | null }>(
      'SELECT status, fare_settled_at FROM trips WHERE id = $1 FOR UPDATE',
      [tripId],
    );
    const row = lock.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    if (row.status !== 'completed') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_completed' };
    }
    if (row.fare_settled_at) {
      await client.query('ROLLBACK');
      return { ok: true, alreadySettled: true, fare: null };
    }

    const built = await buildTripFare(tripId, client);
    const { trip, fare } = built!;

    for (const share of fare.riders) {
      if (share.totalCents <= 0) continue;
      await client.query(
        `INSERT INTO wallet_ledger (id, user_id, amount_cents, kind, trip_id, booking_id, note)
         VALUES ($1, $2, $3, 'ride_fare', $4, $5, 'Ride fare (fuel share)')`,
        [randomUUID(), share.riderId, -share.totalCents, tripId, share.bookingId],
      );
      await client.query(
        `INSERT INTO wallet_ledger (id, user_id, amount_cents, kind, trip_id, booking_id, note)
         VALUES ($1, $2, $3, 'ride_earning', $4, $5, 'Passenger fuel share')`,
        [randomUUID(), trip.driver_id, share.totalCents, tripId, share.bookingId],
      );
    }

    await client.query('UPDATE trips SET fare_settled_at = now(), fare_total_cents = $2 WHERE id = $1', [
      tripId,
      fare.totalCents,
    ]);
    await client.query('COMMIT');
    return { ok: true, alreadySettled: false, fare };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Safety net: settle any completed trip that missed settlement (server
// crashed between completing and charging, or a trip completed by older
// code). Run at start-up and every few minutes.
export async function settleUnsettledTrips(): Promise<number> {
  const pending = await pool.query<{ id: string }>(
    `SELECT id FROM trips WHERE status = 'completed' AND fare_settled_at IS NULL ORDER BY completed_at LIMIT 200`,
  );
  let settled = 0;
  for (const { id } of pending.rows) {
    try {
      const result = await settleTripFares(id);
      if (result.ok && !result.alreadySettled) settled += 1;
    } catch (error) {
      console.error(`Fare settlement failed for trip ${id}:`, error);
    }
  }
  return settled;
}

export type UpcomingFare = {
  bookingId: string;
  tripId: string;
  departureTime: Date;
  status: string;
  vehiclePlate: string;
  estimateCents: number;
  riders: number;
};

// Estimated share for each of the user's upcoming confirmed bookings.
export async function upcomingFares(userId: string): Promise<UpcomingFare[]> {
  const bookings = await pool.query<{ id: string; trip_id: string; departure_time: Date; status: string; plate: string }>(
    `SELECT bookings.id, bookings.trip_id, trips.departure_time, trips.status, vehicles.plate
     FROM bookings
     JOIN trips ON trips.id = bookings.trip_id
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE bookings.rider_id = $1 AND bookings.status = 'confirmed'
       AND trips.status IN ('scheduled', 'in_progress')
     ORDER BY trips.departure_time
     LIMIT 20`,
    [userId],
  );
  const result: UpcomingFare[] = [];
  for (const b of bookings.rows) {
    const built = await buildTripFare(b.trip_id);
    const mine = built?.fare.riders.find((r) => r.bookingId === b.id);
    if (!built || !mine) continue;
    result.push({
      bookingId: b.id,
      tripId: b.trip_id,
      departureTime: b.departure_time,
      status: b.status,
      vehiclePlate: b.plate,
      estimateCents: mine.totalCents,
      riders: built.fare.riders.length,
    });
  }
  return result;
}

// ------------------------------------------------------------ admin

export type WalletSummary = {
  totalBalanceCents: number;
  negativeBalances: number;
  thisMonth: {
    topupCents: number;
    employerCreditCents: number;
    faresCents: number; // positive number: total fares charged
    settledTrips: number;
  };
};

export async function walletSummary(): Promise<WalletSummary> {
  const [balances, month, trips] = await Promise.all([
    pool.query<{ total: string; negative: string }>(
      `SELECT coalesce(sum(balance), 0) AS total, count(*) FILTER (WHERE balance < 0) AS negative
       FROM (SELECT user_id, sum(amount_cents) AS balance FROM wallet_ledger GROUP BY user_id) b`,
    ),
    pool.query<{ kind: string; total: string }>(
      `SELECT kind, sum(amount_cents) AS total FROM wallet_ledger
       WHERE created_at >= date_trunc('month', now()) GROUP BY kind`,
    ),
    pool.query<{ count: string }>(
      `SELECT count(*) FROM trips WHERE fare_settled_at >= date_trunc('month', now()) AND fare_total_cents > 0`,
    ),
  ]);
  const byKind = Object.fromEntries(month.rows.map((r) => [r.kind, Number(r.total)]));
  return {
    totalBalanceCents: Number(balances.rows[0].total),
    negativeBalances: Number(balances.rows[0].negative),
    thisMonth: {
      topupCents: byKind.topup ?? 0,
      employerCreditCents: byKind.employer_credit ?? 0,
      faresCents: -(byKind.ride_fare ?? 0),
      settledTrips: Number(trips.rows[0].count),
    },
  };
}

export async function recentTransactions(limit = 50) {
  const result = await pool.query(
    `SELECT l.id, l.amount_cents, l.kind, l.trip_id, l.note, l.created_at,
            u.full_name AS user_name, u.email AS user_email, c.full_name AS created_by_name
     FROM wallet_ledger l
     JOIN users u ON u.id = l.user_id
     LEFT JOIN users c ON c.id = l.created_by
     ORDER BY l.created_at DESC
     LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    amountCents: Number(row.amount_cents),
    kind: row.kind,
    tripId: row.trip_id,
    note: row.note,
    createdAt: row.created_at,
    userName: row.user_name,
    userEmail: row.user_email,
    createdByName: row.created_by_name,
  }));
}
