// Module 3: carbon — records each completed trip's CO2e and CO2e avoided
// (src/carbon/emissions.ts does the maths), and serves the employee's
// Impact screen, the admin Carbon page and the GRI 305-3 export.
import type { PoolClient } from 'pg';
import { pool } from '../db/client.js';
import { buildTripFare } from '../wallet/wallet-service.js';
import { rideTypeOf } from '../trips/trips-service.js';
import { reportTimezone } from '../admin/activity-log.js';
import {
  baselineFactor,
  computeTripCarbon,
  FactorRow,
  resolveFactor,
  resolveVehicleClass,
  FuelType,
} from './emissions.js';

type Queryable = Pick<PoolClient, 'query'>;

export const kg = (grams: number) => Math.round(grams) / 1000;

// --- factors -------------------------------------------------------------

// The newest factor year not after `year`; if every set is newer (a trip
// from before the first set), the oldest set.
export async function factorsForYear(year: number, db: Queryable = pool): Promise<{ year: number; factors: FactorRow[] }> {
  const years = await db.query<{ year: number }>('SELECT DISTINCT year FROM emission_factors ORDER BY year');
  if (years.rows.length === 0) return { year, factors: [] };
  const notAfter = years.rows.filter((r) => r.year <= year);
  const chosen = notAfter.length > 0 ? notAfter[notAfter.length - 1].year : years.rows[0].year;
  const rows = await db.query(
    `SELECT id, factor_set, year, vehicle_class, fuel_type, kg_co2e_per_km, source, is_local
     FROM emission_factors WHERE year = $1`,
    [chosen],
  );
  return {
    year: chosen,
    factors: rows.rows.map((r) => ({
      id: r.id,
      factorSet: r.factor_set,
      year: r.year,
      vehicleClass: r.vehicle_class,
      fuelType: r.fuel_type,
      kgPerKm: Number(r.kg_co2e_per_km),
      source: r.source,
      isLocal: r.is_local,
    })),
  };
}

export async function listFactors() {
  const result = await pool.query(
    `SELECT id, factor_set, year, vehicle_class, fuel_type, kg_co2e_per_km, source, source_url, notes, is_local, updated_at
     FROM emission_factors ORDER BY year DESC, vehicle_class, fuel_type`,
  );
  return result.rows.map((r) => ({
    id: r.id as string,
    factorSet: r.factor_set as string,
    year: r.year as number,
    vehicleClass: r.vehicle_class as string,
    fuelType: r.fuel_type as string,
    kgPerKm: Number(r.kg_co2e_per_km),
    source: r.source as string,
    sourceUrl: r.source_url as string,
    notes: r.notes as string,
    isLocal: r.is_local as boolean,
    updatedAt: r.updated_at as Date,
  }));
}

// --- per trip --------------------------------------------------------------

export type RecordResult =
  | { ok: true; recorded: boolean; emissionsGrams: number; avoidedGrams: number }
  | { ok: false; reason: 'not_found' | 'not_completed' | 'no_factor' };

// Calculates and stores a completed trip's carbon. Idempotent: an existing
// row is kept unless `replace` is set (the admin "Recalculate").
export async function recordTripCarbon(tripId: string, options: { replace?: boolean } = {}): Promise<RecordResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query<{
      status: string;
      completed_at: Date | null;
      departure_time: Date;
      fuel_type: FuelType;
      vehicle_class: string;
      capacity: number;
    }>(
      `SELECT t.status, t.completed_at, t.departure_time, v.fuel_type, v.vehicle_class, v.capacity
       FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
       WHERE t.id = $1 FOR UPDATE OF t`,
      [tripId],
    );
    const trip = lock.rows[0];
    if (!trip) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    if (trip.status !== 'completed') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_completed' };
    }
    const existing = await client.query<{ emissions_g: string; avoided_g: string }>(
      'SELECT emissions_g, avoided_g FROM trip_emissions WHERE trip_id = $1',
      [tripId],
    );
    if (existing.rows[0] && !options.replace) {
      await client.query('ROLLBACK');
      return {
        ok: true,
        recorded: false,
        emissionsGrams: Number(existing.rows[0].emissions_g),
        avoidedGrams: Number(existing.rows[0].avoided_g),
      };
    }

    const built = await buildTripFare(tripId, client);
    const { trip: fareTrip, fare } = built!;
    const completedAt = trip.completed_at ?? trip.departure_time;
    const year = Number(
      new Intl.DateTimeFormat('en-CA', { timeZone: reportTimezone(), year: 'numeric' }).format(completedAt),
    );
    const { factors } = await factorsForYear(year, client);
    const vehicleClass = resolveVehicleClass(trip.vehicle_class, trip.capacity);
    const resolved = resolveFactor(factors, vehicleClass, trip.fuel_type);
    const baseline = baselineFactor(factors);
    if (!resolved || !baseline) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'no_factor' };
    }

    const rideType = rideTypeOf(fareTrip.seat_capacity);
    const stops =
      Array.isArray(fareTrip.stops) && fareTrip.stops.length >= 2
        ? fareTrip.stops
        : [
            { lat: fareTrip.origin_lat, lng: fareTrip.origin_lng },
            { lat: fareTrip.destination_lat, lng: fareTrip.destination_lng },
          ];
    const bookings = await client.query<{
      id: string;
      pickup_lat: number | null;
      pickup_lng: number | null;
      dropoff_lat: number | null;
      dropoff_lng: number | null;
    }>(
      `SELECT id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng
       FROM bookings WHERE trip_id = $1 AND status = 'confirmed'`,
      [tripId],
    );
    const points = new Map(bookings.rows.map((b) => [b.id, b]));

    const carbon = computeTripCarbon({
      rideType,
      driverId: fareTrip.driver_id,
      stops,
      routeMeters: fare.routeMeters,
      driverFareWeight: fare.driverShareCents,
      vehicleKgPerKm: resolved.factor.kgPerKm,
      baselineKgPerKm: baseline.kgPerKm,
      riders: fare.riders.map((r) => {
        const b = points.get(r.bookingId);
        return {
          bookingId: r.bookingId,
          riderId: r.riderId,
          fareWeight: r.totalCents,
          pickup: b && b.pickup_lat !== null && b.pickup_lng !== null ? { lat: b.pickup_lat, lng: b.pickup_lng } : null,
          dropoff: b && b.dropoff_lat !== null && b.dropoff_lng !== null ? { lat: b.dropoff_lat, lng: b.dropoff_lng } : null,
        };
      }),
    });

    await client.query('DELETE FROM trip_emissions WHERE trip_id = $1', [tripId]);
    await client.query(
      `INSERT INTO trip_emissions (trip_id, completed_at, ride_type, vehicle_class, fuel_type, factor_id, factor_set,
                                   factor_year, factor_kg_per_km, factor_match, baseline_kg_per_km, distance_m,
                                   passenger_m, passengers, emissions_g, baseline_g, avoided_g, unallocated_g)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        tripId, completedAt, rideType, vehicleClass, trip.fuel_type, resolved.factor.id, resolved.factor.factorSet,
        resolved.factor.year, resolved.factor.kgPerKm, resolved.match, baseline.kgPerKm, carbon.distanceMeters,
        carbon.passengerMeters, fare.riders.length, carbon.emissionsGrams, carbon.baselineGrams, carbon.avoidedGrams,
        carbon.unallocatedGrams,
      ],
    );
    for (const share of carbon.shares) {
      await client.query(
        `INSERT INTO trip_emission_shares (trip_id, user_id, role, booking_id, solo_m, allocated_g, baseline_g, avoided_g)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tripId, share.userId, share.role, share.bookingId, share.soloMeters, share.allocatedGrams, share.baselineGrams,
         share.avoidedGrams],
      );
    }
    await client.query('COMMIT');
    return { ok: true, recorded: true, emissionsGrams: carbon.emissionsGrams, avoidedGrams: carbon.avoidedGrams };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Safety net + back-fill: every completed trip without a carbon row (trips
// completed before this feature, or a calculation that failed). Run at
// start-up and every few minutes, like the fare sweep.
export async function recordMissingTripCarbon(limit = 500): Promise<number> {
  const pending = await pool.query<{ id: string }>(
    `SELECT t.id FROM trips t
     WHERE t.status = 'completed' AND NOT EXISTS (SELECT 1 FROM trip_emissions e WHERE e.trip_id = t.id)
     ORDER BY t.completed_at NULLS FIRST LIMIT $1`,
    [limit],
  );
  let recorded = 0;
  for (const { id } of pending.rows) {
    try {
      const result = await recordTripCarbon(id);
      if (result.ok && result.recorded) recorded += 1;
    } catch (error) {
      console.error(`Carbon calculation failed for trip ${id}:`, error);
    }
  }
  return recorded;
}

// Admin "Recalculate": re-run every completed trip in a date range (after
// a factor was corrected or a vehicle's fuel was fixed).
export async function recalculateCarbon(range: { from?: Date; to?: Date }): Promise<{ trips: number; failed: number }> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM trips
     WHERE status = 'completed'
       AND ($1::timestamptz IS NULL OR coalesce(completed_at, departure_time) >= $1)
       AND ($2::timestamptz IS NULL OR coalesce(completed_at, departure_time) < $2)
     ORDER BY completed_at`,
    [range.from ?? null, range.to ?? null],
  );
  let trips = 0;
  let failed = 0;
  for (const { id } of result.rows) {
    try {
      const r = await recordTripCarbon(id, { replace: true });
      if (r.ok) trips += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      console.error(`Carbon recalculation failed for trip ${id}:`, error);
    }
  }
  return { trips, failed };
}

// --- the employee's Impact screen ---------------------------------------

export async function userCarbonSummary(userId: string) {
  const tz = reportTimezone();
  const totals = await pool.query(
    `SELECT count(*)::int AS trips,
            coalesce(sum(s.allocated_g), 0)::bigint AS allocated_g,
            coalesce(sum(s.baseline_g), 0)::bigint AS baseline_g,
            coalesce(sum(s.avoided_g), 0)::bigint AS avoided_g,
            coalesce(sum(s.solo_m), 0)::bigint AS solo_m,
            count(*) FILTER (WHERE s.role = 'driver')::int AS trips_driven,
            coalesce(sum(s.avoided_g) FILTER (WHERE date_trunc('month', e.completed_at AT TIME ZONE $2)
                                                  = date_trunc('month', now() AT TIME ZONE $2)), 0)::bigint AS month_avoided_g,
            count(*) FILTER (WHERE date_trunc('month', e.completed_at AT TIME ZONE $2)
                                  = date_trunc('month', now() AT TIME ZONE $2))::int AS month_trips
     FROM trip_emission_shares s JOIN trip_emissions e ON e.trip_id = s.trip_id
     WHERE s.user_id = $1`,
    [userId, tz],
  );
  const t = totals.rows[0];

  // Last 6 months, oldest first, zero-filled.
  const monthly = await pool.query(
    `WITH months AS (
       SELECT generate_series(date_trunc('month', now() AT TIME ZONE $2) - interval '5 months',
                              date_trunc('month', now() AT TIME ZONE $2), interval '1 month') AS m
     )
     SELECT to_char(m.m, 'YYYY-MM') AS month,
            coalesce(sum(s.avoided_g), 0)::bigint AS avoided_g,
            coalesce(sum(s.allocated_g), 0)::bigint AS allocated_g,
            count(s.trip_id)::int AS trips
     FROM months m
     LEFT JOIN trip_emissions e ON date_trunc('month', e.completed_at AT TIME ZONE $2) = m.m
     LEFT JOIN trip_emission_shares s ON s.trip_id = e.trip_id AND s.user_id = $1
     GROUP BY m.m ORDER BY m.m`,
    [userId, tz],
  );

  const recent = await pool.query(
    `SELECT s.trip_id, s.role, s.solo_m, s.allocated_g, s.baseline_g, s.avoided_g,
            e.completed_at, e.ride_type, e.passengers, e.vehicle_class, e.fuel_type, e.factor_match,
            v.plate, v.model
     FROM trip_emission_shares s
     JOIN trip_emissions e ON e.trip_id = s.trip_id
     JOIN trips t ON t.id = s.trip_id
     JOIN vehicles v ON v.id = t.vehicle_id
     WHERE s.user_id = $1
     ORDER BY e.completed_at DESC LIMIT 10`,
    [userId],
  );

  const company = await pool.query(
    `SELECT count(*)::int AS trips, coalesce(sum(avoided_g), 0)::bigint AS avoided_g,
            coalesce(sum(emissions_g), 0)::bigint AS emissions_g
     FROM trip_emissions
     WHERE date_trunc('month', completed_at AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1)`,
    [tz],
  );

  const factorSet = await pool.query(
    `SELECT factor_set, year FROM emission_factors WHERE vehicle_class = 'car_average' AND fuel_type = 'unknown'
     ORDER BY year DESC LIMIT 1`,
  );

  const baselineG = Number(t.baseline_g);
  const allocatedG = Number(t.allocated_g);
  return {
    totals: {
      trips: t.trips as number,
      tripsDriven: t.trips_driven as number,
      footprintKg: kg(allocatedG),
      baselineKg: kg(baselineG),
      avoidedKg: kg(Number(t.avoided_g)),
      soloKm: Math.round(Number(t.solo_m) / 100) / 10,
      // Share of the drive-alone emissions that sharing saved.
      reductionPercent: baselineG > 0 ? Math.round(((baselineG - allocatedG) / baselineG) * 100) : null,
    },
    thisMonth: { trips: t.month_trips as number, avoidedKg: kg(Number(t.month_avoided_g)) },
    monthly: monthly.rows.map((r) => ({
      month: r.month as string,
      avoidedKg: kg(Number(r.avoided_g)),
      footprintKg: kg(Number(r.allocated_g)),
      trips: r.trips as number,
    })),
    recent: recent.rows.map((r) => ({
      tripId: r.trip_id as string,
      role: r.role as 'driver' | 'passenger',
      completedAt: r.completed_at as Date,
      rideType: r.ride_type as 'carpool' | 'shuttle',
      passengers: r.passengers as number,
      vehicle: `${r.model || 'Vehicle'} · ${r.plate}`,
      vehicleClass: r.vehicle_class as string,
      fuelType: r.fuel_type as string,
      approximate: r.factor_match === 'approximate',
      soloKm: Math.round(Number(r.solo_m) / 100) / 10,
      footprintKg: kg(Number(r.allocated_g)),
      baselineKg: kg(Number(r.baseline_g)),
      avoidedKg: kg(Number(r.avoided_g)),
    })),
    company: {
      monthTrips: company.rows[0].trips as number,
      monthAvoidedKg: kg(Number(company.rows[0].avoided_g)),
      monthEmissionsKg: kg(Number(company.rows[0].emissions_g)),
    },
    method: {
      factorSet: (factorSet.rows[0]?.factor_set as string | undefined) ?? null,
      baseline: 'Each passenger driving alone in an average car (fuel unknown) over their own pickup to drop-off distance.',
    },
  };
}

// --- admin ------------------------------------------------------------------

export type CarbonRange = { from: Date; to: Date };

export async function companyCarbonSummary(range: CarbonRange) {
  const tz = reportTimezone();
  const params = [range.from, range.to];
  const where = 'completed_at >= $1 AND completed_at < $2';

  const totals = await pool.query(
    `SELECT count(*)::int AS trips,
            coalesce(sum(emissions_g), 0)::bigint AS emissions_g,
            coalesce(sum(baseline_g), 0)::bigint AS baseline_g,
            coalesce(sum(avoided_g), 0)::bigint AS avoided_g,
            coalesce(sum(unallocated_g), 0)::bigint AS unallocated_g,
            coalesce(sum(distance_m), 0)::bigint AS distance_m,
            coalesce(sum(passenger_m), 0)::bigint AS passenger_m,
            coalesce(sum(passengers), 0)::int AS passengers,
            coalesce(sum(emissions_g) FILTER (WHERE factor_match = 'approximate'), 0)::bigint AS approx_g
     FROM trip_emissions WHERE ${where}`,
    params,
  );
  const t = totals.rows[0];

  const monthly = await pool.query(
    `WITH months AS (
       SELECT generate_series(date_trunc('month', $1::timestamptz AT TIME ZONE $3),
                              date_trunc('month', ($2::timestamptz - interval '1 second') AT TIME ZONE $3),
                              interval '1 month') AS m
     )
     SELECT to_char(m.m, 'YYYY-MM') AS month,
            coalesce(sum(e.emissions_g), 0)::bigint AS emissions_g,
            coalesce(sum(e.avoided_g), 0)::bigint AS avoided_g,
            coalesce(sum(e.baseline_g), 0)::bigint AS baseline_g,
            count(e.trip_id)::int AS trips
     FROM months m
     LEFT JOIN trip_emissions e
       ON date_trunc('month', e.completed_at AT TIME ZONE $3) = m.m AND e.completed_at >= $1 AND e.completed_at < $2
     GROUP BY m.m ORDER BY m.m`,
    [range.from, range.to, tz],
  );

  const byType = await pool.query(
    `SELECT ride_type, count(*)::int AS trips, sum(emissions_g)::bigint AS emissions_g,
            sum(avoided_g)::bigint AS avoided_g, sum(distance_m)::bigint AS distance_m,
            sum(passenger_m)::bigint AS passenger_m, sum(passengers)::int AS passengers
     FROM trip_emissions WHERE ${where} GROUP BY ride_type ORDER BY ride_type`,
    params,
  );

  const byVehicle = await pool.query(
    `SELECT vehicle_class, fuel_type, factor_kg_per_km, factor_match, count(*)::int AS trips,
            sum(emissions_g)::bigint AS emissions_g, sum(distance_m)::bigint AS distance_m
     FROM trip_emissions WHERE ${where}
     GROUP BY vehicle_class, fuel_type, factor_kg_per_km, factor_match
     ORDER BY sum(emissions_g) DESC`,
    params,
  );

  const topSavers = await pool.query(
    `SELECT s.user_id, u.full_name, u.company, count(*)::int AS trips,
            sum(s.avoided_g)::bigint AS avoided_g, sum(s.allocated_g)::bigint AS allocated_g
     FROM trip_emission_shares s
     JOIN trip_emissions e ON e.trip_id = s.trip_id
     JOIN users u ON u.id = s.user_id
     WHERE e.completed_at >= $1 AND e.completed_at < $2
     GROUP BY s.user_id, u.full_name, u.company
     ORDER BY sum(s.avoided_g) DESC LIMIT 10`,
    params,
  );

  // Data quality: vehicles still on 'Not sure' fuel (each one makes its
  // trips' factor approximate), and completed trips with no carbon row yet.
  const unknownVehicles = await pool.query(
    `SELECT v.id, v.plate, v.model, v.capacity, v.vehicle_class, u.full_name AS driver_name
     FROM vehicles v JOIN users u ON u.id = v.driver_id
     WHERE v.is_active AND v.fuel_type = 'unknown'
     ORDER BY v.created_at DESC LIMIT 50`,
  );
  const missing = await pool.query(
    `SELECT count(*)::int AS n FROM trips t
     WHERE t.status = 'completed' AND NOT EXISTS (SELECT 1 FROM trip_emissions e WHERE e.trip_id = t.id)`,
  );

  const emissionsG = Number(t.emissions_g);
  const baselineG = Number(t.baseline_g);
  const passengerM = Number(t.passenger_m);
  return {
    range: { from: range.from, to: range.to, timezone: tz },
    totals: {
      trips: t.trips as number,
      passengers: t.passengers as number,
      emissionsKg: kg(emissionsG),
      baselineKg: kg(baselineG),
      avoidedKg: kg(Number(t.avoided_g)),
      unallocatedKg: kg(Number(t.unallocated_g)),
      vehicleKm: Math.round(Number(t.distance_m) / 100) / 10,
      passengerKm: Math.round(passengerM / 100) / 10,
      gramsPerPassengerKm: passengerM > 0 ? Math.round((emissionsG / passengerM) * 1000) : null,
      reductionPercent: baselineG > 0 ? Math.round(((baselineG - emissionsG) / baselineG) * 100) : null,
      approximateSharePercent: emissionsG > 0 ? Math.round((Number(t.approx_g) / emissionsG) * 100) : 0,
    },
    monthly: monthly.rows.map((r) => ({
      month: r.month as string,
      trips: r.trips as number,
      emissionsKg: kg(Number(r.emissions_g)),
      avoidedKg: kg(Number(r.avoided_g)),
      baselineKg: kg(Number(r.baseline_g)),
    })),
    byRideType: byType.rows.map((r) => ({
      rideType: r.ride_type as 'carpool' | 'shuttle',
      trips: r.trips as number,
      passengers: r.passengers as number,
      emissionsKg: kg(Number(r.emissions_g)),
      avoidedKg: kg(Number(r.avoided_g)),
      vehicleKm: Math.round(Number(r.distance_m) / 100) / 10,
      passengerKm: Math.round(Number(r.passenger_m) / 100) / 10,
      gramsPerPassengerKm:
        Number(r.passenger_m) > 0 ? Math.round((Number(r.emissions_g) / Number(r.passenger_m)) * 1000) : null,
    })),
    byVehicle: byVehicle.rows.map((r) => ({
      vehicleClass: r.vehicle_class as string,
      fuelType: r.fuel_type as string,
      kgPerKm: Number(r.factor_kg_per_km),
      approximate: r.factor_match === 'approximate',
      trips: r.trips as number,
      emissionsKg: kg(Number(r.emissions_g)),
      vehicleKm: Math.round(Number(r.distance_m) / 100) / 10,
    })),
    topSavers: topSavers.rows.map((r) => ({
      userId: r.user_id as string,
      name: r.full_name as string,
      company: r.company as string,
      trips: r.trips as number,
      avoidedKg: kg(Number(r.avoided_g)),
      footprintKg: kg(Number(r.allocated_g)),
    })),
    dataQuality: {
      unknownFuelVehicles: unknownVehicles.rows.map((r) => ({
        id: r.id as string,
        plate: r.plate as string,
        model: r.model as string,
        seats: r.capacity as number,
        vehicleClass: r.vehicle_class as string,
        driverName: r.driver_name as string,
      })),
      tripsNotCalculated: missing.rows[0].n as number,
    },
  };
}

// Reporting-year bounds in the report time zone ([Jan 1, next Jan 1)).
export async function yearBounds(year: number): Promise<CarbonRange> {
  const tz = reportTimezone();
  const result = await pool.query<{ from: Date; to: Date }>(
    `SELECT make_timestamptz($1, 1, 1, 0, 0, 0, $2) AS from, make_timestamptz($1 + 1, 1, 1, 0, 0, 0, $2) AS to`,
    [year, tz],
  );
  return result.rows[0];
}

// The last `months` calendar months, this one included, in report time.
export async function recentMonthsRange(months = 6): Promise<CarbonRange> {
  const tz = reportTimezone();
  const result = await pool.query<{ from: Date; to: Date }>(
    `SELECT (date_trunc('month', now() AT TIME ZONE $1) - ($2::int - 1) * interval '1 month') AT TIME ZONE $1 AS from,
            (date_trunc('month', now() AT TIME ZONE $1) + interval '1 month') AT TIME ZONE $1 AS to`,
    [tz, months],
  );
  return result.rows[0];
}

// 'YYYY-MM-DD' .. 'YYYY-MM-DD' (both days included), in report time.
export async function localDateRange(from: string, to: string): Promise<CarbonRange> {
  const tz = reportTimezone();
  const result = await pool.query<{ from: Date; to: Date }>(
    `SELECT ($1::date)::timestamp AT TIME ZONE $3 AS from, ($2::date + 1)::timestamp AT TIME ZONE $3 AS to`,
    [from, to, tz],
  );
  return result.rows[0];
}

export async function currentReportYear(): Promise<number> {
  const result = await pool.query<{ year: number }>(
    `SELECT extract(year FROM now() AT TIME ZONE $1)::int AS year`,
    [reportTimezone()],
  );
  return result.rows[0].year;
}
