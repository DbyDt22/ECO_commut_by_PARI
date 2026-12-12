import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db/client.js';
import { chooseSeats } from './seat-allocation.js';
import { GeoPoint } from '../routing/graph.js';
import { bestInsertion } from '../routing/route-matching.js';
import { getBalanceCents } from '../wallet/wallet-service.js';
import { isWomenOnlyApproved } from '../safety/safety-preferences.js';

export const MAX_SEATS_PER_BOOKING = 6;

// Every seat held by a confirmed booking on the trip. Rows from before
// group bookings have only seat_number (seat_numbers NULL).
async function takenSeatsOn(db: PoolClient | typeof pool, tripId: string): Promise<number[]> {
  const result = await db.query<{ seat_number: number | null; seat_numbers: number[] | null }>(
    `SELECT seat_number, seat_numbers FROM bookings WHERE trip_id = $1 AND status = 'confirmed'`,
    [tripId],
  );
  return result.rows.flatMap((row) => row.seat_numbers ?? (row.seat_number !== null ? [row.seat_number] : []));
}

export type TripSeats = {
  tripId: string;
  status: string;
  departureTime: Date;
  seatCapacity: number;
  seatsBooked: number;
  takenSeats: number[];
  vehiclePlate: string;
  vehicleModel: string;
};

// Seat map for the app: which seats are taken (never who holds them).
export async function getTripSeats(tripId: string): Promise<TripSeats | null> {
  const trip = await pool.query<{
    id: string;
    status: string;
    departure_time: Date;
    seat_capacity: number;
    seats_booked: number;
    plate: string;
    model: string;
  }>(
    `SELECT trips.id, trips.status, trips.departure_time, trips.seat_capacity, trips.seats_booked,
            vehicles.plate, vehicles.model
     FROM trips JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.id = $1`,
    [tripId],
  );
  const row = trip.rows[0];
  if (!row) return null;
  return {
    tripId: row.id,
    status: row.status,
    departureTime: row.departure_time,
    seatCapacity: row.seat_capacity,
    seatsBooked: row.seats_booked,
    takenSeats: (await takenSeatsOn(pool, tripId)).sort((a, b) => a - b),
    vehiclePlate: row.plate,
    vehicleModel: row.model,
  };
}

export type BookTripInput = {
  // Step 5: a custom pickup/dropoff along the route, instead of riding
  // the trip's full origin-to-destination. Both or neither — a request
  // with only one is a validation error the server layer should catch
  // before calling this function. Omitted entirely, booking behaves
  // exactly as Steps 3-4 built it (no stops mutation, pickup_lat/
  // dropoff_lat stored NULL, meaning "trip's own origin/destination").
  pickup?: GeoPoint;
  dropoff?: GeoPoint;
  // Only enforced for an immediate (seat-available) booking — see the
  // comment at its use below for why a waitlisted booking can't apply
  // this check against a stop list that may change before promotion.
  detourLimitMeters?: number;
  // Group booking: how many seats (1-6, default 1). Ignored when `seats`
  // is given — then it's seats.length.
  seatCount?: number;
  // Specific seats picked on the seat map. Must all be free right now;
  // if any was taken meanwhile the booking fails ('seat_taken') rather
  // than silently moving the rider or waitlisting them.
  seats?: number[];
};

export type BookTripResult =
  | { ok: true; waitlisted: false; bookingId: string; seatNumber: number; seatNumbers: number[] }
  | { ok: true; waitlisted: true; bookingId: string; waitlistPosition: number; seatCount: number }
  | {
      ok: false;
      reason:
        | 'trip_not_found'
        | 'trip_not_bookable'
        | 'own_trip'
        | 'wallet_negative'
        | 'women_only'
        | 'trip_departed'
        | 'already_booked'
        | 'detour_too_large'
        | 'invalid_seats'
        | 'seat_taken';
    };

type TripLockRow = {
  id: string;
  driver_id: string;
  status: string;
  departure_time: Date;
  seat_capacity: number;
  seats_booked: number;
  stops: GeoPoint[];
  women_only: boolean;
};

// Books one seat on a trip for a rider — or, if the trip is already
// full, joins a FIFO waitlist instead of simply rejecting the request.
//
// Concurrency safety: `SELECT ... FOR UPDATE` takes a row lock on the
// trip for the rest of this transaction. If two requests to book the
// last seat on the same trip arrive at the same instant, the second
// request's SELECT blocks until the first's transaction commits or rolls
// back — so the second request always sees the up-to-date seats_booked
// count, never the stale one it read before the first booking landed.
// Without this lock, both requests could read "1 seat left", both pass
// the capacity check, and both insert — overbooking the trip by one.
//
// The partial unique index on bookings(trip_id, rider_id) (added in
// Step 1) is the second, independent layer: even if the row lock were
// somehow bypassed, the same rider booking the same trip twice while
// already active (confirmed OR waitlisted — the index covers both) is
// rejected at the database level (unique_violation, caught below as
// 'already_booked'), not just by application logic.
export async function bookTrip(
  riderId: string,
  tripId: string,
  input: BookTripInput = {},
): Promise<BookTripResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const tripResult = await client.query<TripLockRow>(
      'SELECT id, driver_id, status, departure_time, seat_capacity, seats_booked, stops, women_only FROM trips WHERE id = $1 FOR UPDATE',
      [tripId],
    );

    const trip = tripResult.rows[0];

    if (!trip) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'trip_not_found' };
    }

    // A driver can book seats on OTHER drivers' trips, but never on their
    // own — they're already in the car.
    if (trip.driver_id === riderId) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'own_trip' };
    }

    // Module 3: fares are charged when a trip completes, so a balance can
    // dip below zero. Until it's topped up, no NEW bookings.
    if ((await getBalanceCents(riderId, client)) < 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'wallet_negative' };
    }

    // Module 4: a women-only trip can only be booked by someone whose
    // women-only access an admin has approved.
    if (trip.women_only && !(await isWomenOnlyApproved(riderId, client))) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'women_only' };
    }

    if (trip.status !== 'scheduled') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'trip_not_bookable' };
    }

    if (new Date(trip.departure_time).getTime() <= Date.now()) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'trip_departed' };
    }

    const bookingId = randomUUID();
    const hasCustomStop = input.pickup !== undefined && input.dropoff !== undefined;
    const pickedSeats = input.seats;
    const seatCount = pickedSeats ? pickedSeats.length : (input.seatCount ?? 1);

    if (pickedSeats) {
      const valid =
        pickedSeats.length >= 1 &&
        pickedSeats.length <= MAX_SEATS_PER_BOOKING &&
        new Set(pickedSeats).size === pickedSeats.length &&
        pickedSeats.every((seat) => Number.isInteger(seat) && seat >= 1 && seat <= trip.seat_capacity);
      if (!valid) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'invalid_seats' };
      }
      // Seats picked on the map: they were free when the map loaded; if
      // someone got there first, say so (the app reloads the map).
      const taken = new Set(await takenSeatsOn(client, tripId));
      if (pickedSeats.some((seat) => taken.has(seat))) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'seat_taken' };
      }
    } else if (seatCount > trip.seat_capacity) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'invalid_seats' };
    }

    // Full: join the waitlist instead of confirming a seat. FIFO is
    // enforced purely by created_at ordering — no separate "position"
    // column to keep in sync, just a count of whoever is already ahead.
    //
    // Note: a custom pickup/dropoff is stored on the booking row here
    // but NOT checked against the detour limit or inserted into
    // trip.stops yet — the trip's stop list can change (more insertions,
    // a reoptimize) before this booking is ever promoted, so any check
    // done now could be stale by promotion time. The check (and the
    // stops insertion) happens for real when cancelBooking() promotes
    // this booking off the waitlist.
    // A group waits until ALL its seats fit (never splits across the trip
    // and the waitlist).
    if (!pickedSeats && trip.seats_booked + seatCount > trip.seat_capacity) {
      try {
        await client.query(
          `INSERT INTO bookings (id, trip_id, rider_id, seat_number, status, seat_count, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng)
           VALUES ($1, $2, $3, NULL, 'waitlisted', $4, $5, $6, $7, $8)`,
          [
            bookingId,
            tripId,
            riderId,
            seatCount,
            hasCustomStop ? input.pickup!.lat : null,
            hasCustomStop ? input.pickup!.lng : null,
            hasCustomStop ? input.dropoff!.lat : null,
            hasCustomStop ? input.dropoff!.lng : null,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          await client.query('ROLLBACK');
          return { ok: false, reason: 'already_booked' };
        }
        throw error;
      }

      const aheadResult = await client.query<{ count: string }>(
        `SELECT count(*) FROM bookings
         WHERE trip_id = $1 AND status = 'waitlisted' AND created_at < (
           SELECT created_at FROM bookings WHERE id = $2
         )`,
        [tripId, bookingId],
      );
      const waitlistPosition = Number(aheadResult.rows[0].count) + 1;

      await client.query('COMMIT');
      return { ok: true, waitlisted: true, bookingId, waitlistPosition, seatCount };
    }

    // Custom pickup/dropoff on an immediately-bookable trip: find the
    // cheapest place to insert it into the trip's current stop list
    // (M1 Step 5's bestInsertion(), same algorithm, now operating on a
    // real trip's live stops instead of a test fixture), and reject if
    // it would cost more than the rider's stated detour limit.
    let newStops: GeoPoint[] | null = null;

    if (hasCustomStop) {
      const insertion = bestInsertion(trip.stops, input.pickup!, input.dropoff!);

      if (
        input.detourLimitMeters !== undefined &&
        insertion.extraDistanceMeters > input.detourLimitMeters
      ) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'detour_too_large' };
      }

      newStops = insertion.stopsWithInsertion;
    }

    const seatNumbers = pickedSeats
      ? [...pickedSeats].sort((a, b) => a - b)
      : chooseSeats(await takenSeatsOn(client, tripId), trip.seat_capacity, seatCount);

    // Shouldn't happen: there are enough free seats (checked above), so
    // allocation must succeed. Guarded anyway rather than inserting no seat.
    if (seatNumbers === null) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'trip_not_bookable' };
    }
    const seatNumber = seatNumbers[0];

    try {
      await client.query(
        `INSERT INTO bookings (id, trip_id, rider_id, seat_number, seat_numbers, seat_count, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng)
         VALUES ($1, $2, $3, $4, $5, $6, 'confirmed', $7, $8, $9, $10)`,
        [
          bookingId,
          tripId,
          riderId,
          seatNumber,
          seatNumbers,
          seatNumbers.length,
          hasCustomStop ? input.pickup!.lat : null,
          hasCustomStop ? input.pickup!.lng : null,
          hasCustomStop ? input.dropoff!.lat : null,
          hasCustomStop ? input.dropoff!.lng : null,
        ],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'already_booked' };
      }
      throw error;
    }

    await client.query('UPDATE trips SET seats_booked = seats_booked + $2 WHERE id = $1', [
      tripId,
      seatNumbers.length,
    ]);

    if (newStops !== null) {
      await client.query('UPDATE trips SET stops = $1 WHERE id = $2', [
        JSON.stringify(newStops),
        tripId,
      ]);
    }

    await client.query('COMMIT');
    return { ok: true, waitlisted: false, bookingId, seatNumber, seatNumbers };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      // Nothing to roll back to if the connection itself died; the
      // original error is what matters and is rethrown below.
    });
    throw error;
  } finally {
    client.release();
  }
}

export type CancelBookingResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_your_booking' | 'already_cancelled' };

// Cancels a rider's own booking and frees the seat. Locks the trip row
// for the same reason as bookTrip: decrementing seats_booked must not
// race with another request's booking/cancellation on the same trip.
export async function cancelBooking(
  riderId: string,
  bookingId: string,
): Promise<CancelBookingResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bookingResult = await client.query<{
      id: string;
      trip_id: string;
      rider_id: string;
      status: string;
      seat_count: number;
    }>('SELECT id, trip_id, rider_id, status, seat_count FROM bookings WHERE id = $1 FOR UPDATE', [
      bookingId,
    ]);

    const booking = bookingResult.rows[0];

    if (!booking) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }

    if (booking.rider_id !== riderId) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_your_booking' };
    }

    if (booking.status === 'cancelled') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'already_cancelled' };
    }

    // Lock the trip row too, so a concurrent bookTrip() on the same trip
    // can't read seats_booked/stops between this cancellation's statements.
    const tripLockResult = await client.query<{ stops: GeoPoint[]; seat_capacity: number }>(
      'SELECT stops, seat_capacity FROM trips WHERE id = $1 FOR UPDATE',
      [booking.trip_id],
    );

    const wasConfirmed = booking.status === 'confirmed';

    await client.query(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [bookingId]);

    // Only confirmed bookings hold a real seat; a waitlisted booking
    // never incremented seats_booked, so cancelling one must not
    // decrement it either — and there's no seat to hand on to anyone.
    if (wasConfirmed) {
      await client.query('UPDATE trips SET seats_booked = seats_booked - $2 WHERE id = $1', [
        booking.trip_id,
        booking.seat_count,
      ]);

      // FIFO promotion: waitlisted bookings take the freed seats in the
      // order they joined, a whole group at a time. Strict FIFO: if the
      // group at the front doesn't fit yet, nobody behind it jumps ahead.
      // `FOR UPDATE` on those rows too, so two cancellations on the same
      // trip can't both try to promote the same waitlisted booking.
      const waitingResult = await client.query<{
        id: string;
        seat_count: number;
        pickup_lat: number | null;
        pickup_lng: number | null;
        dropoff_lat: number | null;
        dropoff_lng: number | null;
      }>(
        `SELECT id, seat_count, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng FROM bookings
         WHERE trip_id = $1 AND status = 'waitlisted'
         ORDER BY created_at ASC
         FOR UPDATE`,
        [booking.trip_id],
      );

      let stops = tripLockResult.rows[0].stops;
      const capacity = tripLockResult.rows[0].seat_capacity;

      for (const nextInLine of waitingResult.rows) {
        const takenSeats = await takenSeatsOn(client, booking.trip_id);
        const seatNumbers = chooseSeats(takenSeats, capacity, nextInLine.seat_count);

        // Not enough room for this whole group yet: it keeps its place.
        if (seatNumbers === null) break;

        await client.query(
          `UPDATE bookings SET status = 'confirmed', seat_number = $1, seat_numbers = $2 WHERE id = $3`,
          [seatNumbers[0], seatNumbers, nextInLine.id],
        );
        await client.query('UPDATE trips SET seats_booked = seats_booked + $2 WHERE id = $1', [
          booking.trip_id,
          seatNumbers.length,
        ]);

        // If the promoted rider had requested a custom pickup/dropoff
        // while waitlisted, insert it into the trip's stop list now —
        // this is the moment it actually becomes a live stop on the
        // route, same bestInsertion() call bookTrip() uses for an
        // immediate booking. No detour-limit check here: the rider
        // already committed to this trip when they joined the
        // waitlist, so there's no pending decision left to reject.
        if (
          nextInLine.pickup_lat !== null &&
          nextInLine.pickup_lng !== null &&
          nextInLine.dropoff_lat !== null &&
          nextInLine.dropoff_lng !== null
        ) {
          stops = bestInsertion(
            stops,
            { lat: nextInLine.pickup_lat, lng: nextInLine.pickup_lng },
            { lat: nextInLine.dropoff_lat, lng: nextInLine.dropoff_lng },
          ).stopsWithInsertion;
          await client.query('UPDATE trips SET stops = $1 WHERE id = $2', [
            JSON.stringify(stops),
            booking.trip_id,
          ]);
        }
      }
    }

    await client.query('COMMIT');
    return { ok: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export type BookingWithTrip = {
  id: string;
  status: string;
  seat_number: number | null;
  seat_numbers: number[] | null;
  seat_count: number;
  seat_capacity: number;
  created_at: Date;
  pickup_lat: number | null;
  pickup_lng: number | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  trip_id: string;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  departure_time: Date;
  trip_status: string;
  plate: string;
  model: string;
};

export async function listBookingsForRider(riderId: string): Promise<BookingWithTrip[]> {
  const result = await pool.query<BookingWithTrip>(
    `SELECT
       bookings.id, bookings.status, bookings.seat_number, bookings.seat_numbers, bookings.seat_count,
       bookings.created_at, trips.seat_capacity,
       bookings.pickup_lat, bookings.pickup_lng, bookings.dropoff_lat, bookings.dropoff_lng,
       trips.id AS trip_id, trips.origin_lat, trips.origin_lng,
       trips.destination_lat, trips.destination_lng, trips.departure_time,
       trips.status AS trip_status,
       vehicles.plate, vehicles.model
     FROM bookings
     JOIN trips ON trips.id = bookings.trip_id
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE bookings.rider_id = $1
     ORDER BY bookings.created_at DESC`,
    [riderId],
  );

  return result.rows;
}
