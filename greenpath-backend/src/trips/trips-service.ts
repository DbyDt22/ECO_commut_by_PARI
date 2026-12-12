import { randomUUID } from 'node:crypto';
import { pool } from '../db/client.js';
import { getOwnedActiveVehicle } from '../fleet/vehicles-service.js';
import { GeoPoint, haversineMeters } from '../routing/graph.js';
import { computeRoute } from '../routing/route-service.js';
import { matchRideToRoutes, RideRequest, CandidateRoute } from '../routing/route-matching.js';
import { orderStops } from '../routing/stop-ordering.js';

export type TripRow = {
  id: string;
  driver_id: string;
  vehicle_id: string;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  departure_time: Date;
  seat_capacity: number;
  seats_booked: number;
  women_only: boolean;
  status: string;
  created_at: Date;
  route_distance_meters: number | null;
  route_time_seconds: number | null;
  stops: GeoPoint[];
};

export type CreateTripInput = {
  vehicleId: string;
  origin: GeoPoint;
  destination: GeoPoint;
  departureTime: Date;
  womenOnly?: boolean;
};

export type CreateTripResult =
  | { ok: true; trip: TripRow }
  | {
      ok: false;
      reason: 'vehicle_not_found' | 'not_your_vehicle' | 'vehicle_inactive' | 'departure_in_past' | 'shuttle_admin_only';
    };

// An employee offering seats in their own car. Shuttle-size vehicles
// (SHUTTLE_MIN_SEATS+) are scheduled only by admins (createShuttleTrips
// in admin-service), so they're refused here.
export async function createTrip(
  driverId: string,
  input: CreateTripInput,
): Promise<CreateTripResult> {
  if (input.departureTime.getTime() <= Date.now()) {
    return { ok: false, reason: 'departure_in_past' };
  }

  const vehicleCheck = await getOwnedActiveVehicle(input.vehicleId, driverId);

  if (!vehicleCheck.ok) {
    if (vehicleCheck.reason === 'not_found') {
      return { ok: false, reason: 'vehicle_not_found' };
    }
    if (vehicleCheck.reason === 'not_your_vehicle') {
      return { ok: false, reason: 'not_your_vehicle' };
    }
    return { ok: false, reason: 'vehicle_inactive' };
  }

  if (vehicleCheck.vehicle.capacity >= SHUTTLE_MIN_SEATS) {
    return { ok: false, reason: 'shuttle_admin_only' };
  }

  const route = await planTripRoute(input.origin, input.destination);
  const trip = await insertTrip(driverId, vehicleCheck.vehicle.capacity, input, route);
  return { ok: true, trip };
}

export type TripRoute = { distanceMeters: number | null; timeSeconds: number | null };

export async function planTripRoute(origin: GeoPoint, destination: GeoPoint): Promise<TripRoute> {
  const routeResult = await computeRoute(origin, destination, 'time');
  return {
    distanceMeters: routeResult.found ? routeResult.distanceMeters : null,
    timeSeconds: routeResult.found ? routeResult.timeSeconds : null,
  };
}

// Inserts one scheduled trip. Callers have already checked the vehicle
// and who may drive it.
export async function insertTrip(
  driverId: string,
  seatCapacity: number,
  input: CreateTripInput,
  route: TripRoute,
): Promise<TripRow> {
  const routeDistanceMeters = route.distanceMeters;
  const routeTimeSeconds = route.timeSeconds;

  const initialStops = JSON.stringify([input.origin, input.destination]);

  const result = await pool.query<TripRow>(
    `INSERT INTO trips (
       id, driver_id, vehicle_id,
       origin_lat, origin_lng, destination_lat, destination_lng,
       departure_time, seat_capacity, women_only,
       route_distance_meters, route_time_seconds, stops
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      randomUUID(),
      driverId,
      input.vehicleId,
      input.origin.lat,
      input.origin.lng,
      input.destination.lat,
      input.destination.lng,
      input.departureTime,
      seatCapacity,
      input.womenOnly ?? false,
      routeDistanceMeters,
      routeTimeSeconds,
      initialStops,
    ],
  );

  return result.rows[0];
}

// One rule for "carpool vs shuttle", used everywhere: a trip whose vehicle
// offers this many seats or more is a shuttle; anything smaller is a carpool.
export const SHUTTLE_MIN_SEATS = 8;
export type RideType = 'carpool' | 'shuttle';
export function rideTypeOf(seatCapacity: number): RideType {
  return seatCapacity >= SHUTTLE_MIN_SEATS ? 'shuttle' : 'carpool';
}

export type SearchTripsInput = {
  origin: GeoPoint;
  destination: GeoPoint;
  radiusMeters?: number;
  departureAfter?: Date;
  departureBefore?: Date;
  rideType?: RideType; // omit for both
  // Module 4 women-only rides: 'hide' (default) for people without
  // approved access, 'include' for approved users, 'only' for approved
  // users who prefer women-only rides.
  womenOnly?: WomenOnlyVisibility;
};

export type WomenOnlyVisibility = 'hide' | 'include' | 'only';

function womenOnlyClause(visibility: WomenOnlyVisibility | undefined): string {
  if (visibility === 'include') return '';
  if (visibility === 'only') return 'AND trips.women_only';
  return 'AND NOT trips.women_only';
}

export type SearchTripsMatch = {
  trip: TripRow;
  plate: string;
  model: string;
  seatsAvailable: number;
  originDistanceMeters: number;
  destinationDistanceMeters: number;
};

const DEFAULT_SEARCH_RADIUS_METERS = 2000;
const CANDIDATE_ROW_LIMIT = 500;

export async function searchTrips(input: SearchTripsInput): Promise<SearchTripsMatch[]> {
  const radius = input.radiusMeters ?? DEFAULT_SEARCH_RADIUS_METERS;
  const departureAfter = input.departureAfter ?? new Date();

  const params: unknown[] = [departureAfter];
  let departureBeforeClause = '';
  if (input.departureBefore) {
    params.push(input.departureBefore);
    departureBeforeClause = `AND trips.departure_time <= $${params.length}`;
  }

  let rideTypeClause = '';
  if (input.rideType) {
    params.push(SHUTTLE_MIN_SEATS);
    rideTypeClause =
      input.rideType === 'shuttle'
        ? `AND trips.seat_capacity >= $${params.length}`
        : `AND trips.seat_capacity < $${params.length}`;
  }

  const result = await pool.query<TripRow & { plate: string; model: string }>(
    `SELECT trips.*, vehicles.plate, vehicles.model
     FROM trips
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.status = 'scheduled'
       AND trips.departure_time >= $1
       ${departureBeforeClause}
       ${rideTypeClause}
       ${womenOnlyClause(input.womenOnly)}
       AND trips.seats_booked < trips.seat_capacity
     ORDER BY trips.departure_time ASC
     LIMIT ${CANDIDATE_ROW_LIMIT}`,
    params,
  );

  const matches: SearchTripsMatch[] = [];

  for (const row of result.rows) {
    const originDistanceMeters = haversineMeters(input.origin, {
      lat: row.origin_lat,
      lng: row.origin_lng,
    });
    const destinationDistanceMeters = haversineMeters(input.destination, {
      lat: row.destination_lat,
      lng: row.destination_lng,
    });

    if (originDistanceMeters <= radius && destinationDistanceMeters <= radius) {
      matches.push({
        trip: row,
        plate: row.plate,
        model: row.model,
        seatsAvailable: row.seat_capacity - row.seats_booked,
        originDistanceMeters,
        destinationDistanceMeters,
      });
    }
  }

  matches.sort(
    (a, b) =>
      a.originDistanceMeters + a.destinationDistanceMeters -
      (b.originDistanceMeters + b.destinationDistanceMeters),
  );

  return matches;
}

export type UpcomingShuttle = {
  tripId: string;
  plate: string;
  model: string;
  departureTime: Date;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsAvailable: number;
  womenOnly: boolean;
};

// Shuttles run fixed routes, so riders can browse them all (not only the
// ones passing their pickup): every scheduled shuttle in the next week.
export async function listUpcomingShuttles(excludeDriverId: string): Promise<UpcomingShuttle[]> {
  const result = await pool.query<TripRow & { plate: string; model: string }>(
    `SELECT trips.*, vehicles.plate, vehicles.model
     FROM trips JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.status = 'scheduled'
       AND trips.departure_time > now()
       AND trips.departure_time < now() + interval '7 days'
       AND trips.seat_capacity >= $1
       AND trips.driver_id <> $2
     ORDER BY trips.departure_time ASC
     LIMIT 50`,
    [SHUTTLE_MIN_SEATS, excludeDriverId],
  );
  return result.rows.map((row) => ({
    tripId: row.id,
    plate: row.plate,
    model: row.model,
    departureTime: row.departure_time,
    origin: { lat: row.origin_lat, lng: row.origin_lng },
    destination: { lat: row.destination_lat, lng: row.destination_lng },
    seatCapacity: row.seat_capacity,
    seatsAvailable: row.seat_capacity - row.seats_booked,
    womenOnly: row.women_only,
  }));
}

export type MatchTripsInput = {
  pickup: GeoPoint;
  dropoff: GeoPoint;
  detourLimitMeters: number;
  eligibleForWomenOnly?: boolean;
  // Only consider women-only trips (approved users who prefer them).
  onlyWomenOnly?: boolean;
  departureAfter?: Date;
  // Hide the caller's own trips (a driver searching for a lift).
  excludeDriverId?: string;
  rideType?: RideType; // omit for both
};

export type MatchTripsResult = {
  tripId: string;
  plate: string;
  model: string;
  departureTime: Date;
  seatsAvailable: number;
  seatCapacity: number;
  rideType: RideType;
  extraDistanceMeters: number;
};

export async function matchTrips(input: MatchTripsInput): Promise<MatchTripsResult[]> {
  const departureAfter = input.departureAfter ?? new Date();

  const params: unknown[] = [departureAfter];
  let rideTypeClause = '';
  if (input.rideType) {
    params.push(SHUTTLE_MIN_SEATS);
    rideTypeClause =
      input.rideType === 'shuttle'
        ? `AND trips.seat_capacity >= $${params.length}`
        : `AND trips.seat_capacity < $${params.length}`;
  }

  const result = await pool.query<TripRow & { plate: string; model: string }>(
    `SELECT trips.*, vehicles.plate, vehicles.model
     FROM trips
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.status = 'scheduled'
       AND trips.departure_time >= $1
       ${rideTypeClause}
       AND trips.seats_booked < trips.seat_capacity
     ORDER BY trips.departure_time ASC
     LIMIT ${CANDIDATE_ROW_LIMIT}`,
    params,
  );

  const rideRequest: RideRequest = {
    id: 'live-match',
    pickup: input.pickup,
    dropoff: input.dropoff,
    eligibleForWomenOnly: input.eligibleForWomenOnly,
  };

  const candidates: CandidateRoute[] = result.rows
    .filter((row) => row.driver_id !== input.excludeDriverId)
    .filter((row) => !input.onlyWomenOnly || row.women_only)
    .map((row) => ({
    id: row.id,
    stops: row.stops,
    womenOnly: row.women_only,
  }));

  const matches = matchRideToRoutes(rideRequest, candidates, input.detourLimitMeters);

  const rowsById = new Map(result.rows.map((row) => [row.id, row]));

  return matches.map((match) => {
    const row = rowsById.get(match.routeId)!;
    return {
      tripId: row.id,
      plate: row.plate,
      model: row.model,
      departureTime: row.departure_time,
      seatsAvailable: row.seat_capacity - row.seats_booked,
      seatCapacity: row.seat_capacity,
      rideType: rideTypeOf(row.seat_capacity),
      extraDistanceMeters: match.extraDistanceMeters,
    };
  });
}

export type ReoptimizeStopsResult =
  | { ok: true; stops: GeoPoint[]; totalDistanceMeters: number }
  | { ok: false; reason: 'trip_not_found' | 'not_your_trip' };

export async function reoptimizeStops(
  driverId: string,
  tripId: string,
): Promise<ReoptimizeStopsResult> {
  const result = await pool.query<TripRow>('SELECT * FROM trips WHERE id = $1', [tripId]);
  const trip = result.rows[0];

  if (!trip) {
    return { ok: false, reason: 'trip_not_found' };
  }

  if (trip.driver_id !== driverId) {
    return { ok: false, reason: 'not_your_trip' };
  }

  const origin = trip.stops[0];
  const destination = trip.stops[trip.stops.length - 1];
  const intermediateStops = trip.stops.slice(1, -1);

  const reordered = orderStops(origin, intermediateStops, destination);
  const newStops = [origin, ...reordered.order, destination];

  await pool.query('UPDATE trips SET stops = $1 WHERE id = $2', [
    JSON.stringify(newStops),
    tripId,
  ]);

  return { ok: true, stops: newStops, totalDistanceMeters: reordered.totalDistanceMeters };
}
