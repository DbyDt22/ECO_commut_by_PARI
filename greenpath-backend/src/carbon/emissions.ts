// Module 3: CO2e for one completed trip, and how much was avoided
// compared with everyone driving alone. Pure functions (no database), so
// the numbers can be unit-tested against the published factors.
//
// In plain words:
//  - The trip's emissions = road distance driven x the vehicle's emission
//    factor (kg CO2e per vehicle-km, chosen by vehicle class + fuel).
//  - The "solo baseline" = what the same people would have emitted
//    commuting alone: each passenger drives their own pickup->drop-off
//    distance in an average car (unknown fuel). In a CARPOOL the driver is
//    a commuter too, so the baseline also includes the driver driving
//    their normal direct route alone in their own car. A SHUTTLE only runs
//    because of its passengers, so its driver adds nothing to the baseline.
//  - Avoided = baseline - actual. It can be negative (a nearly empty
//    shuttle emits more than its two passengers would have driving
//    alone); it's reported as it is, never clamped to zero.
//  - The trip's emissions are shared out to the people in it (that's the
//    footprint each employee reports under GHG Protocol Scope 3
//    Category 7, employee commuting). The shares follow the fare split:
//    fuel burnt and fuel cost are proportional, so whoever pays for X% of
//    the fuel carries X% of the CO2e. In a shuttle the driver carries no
//    share (they're working, not commuting); with no passengers at all,
//    the shuttle's emissions stay unallocated ("empty running") but still
//    count in the company total.
//
// Everything is in whole grams, split with the same largest-remainder
// method as the fare (allocateCents), so the shares always add up exactly
// to the trip total.
import { GeoPoint, haversineMeters } from '../routing/graph.js';
import { allocateCents } from '../wallet/fare-split.js';

export const FUEL_TYPES = ['petrol', 'diesel', 'hybrid', 'electric', 'unknown'] as const;
export type FuelType = (typeof FUEL_TYPES)[number];

// What a driver can pick for their vehicle. 'auto' = decide from seats.
export const DECLARED_CLASSES = ['auto', 'car_small', 'car_medium', 'car_large', 'van', 'bus_small', 'bus'] as const;
export type DeclaredClass = (typeof DECLARED_CLASSES)[number];

// Classes that have emission factors ('car_average' is only reached
// through 'auto' or as a fallback).
export const FACTOR_CLASSES = ['car_small', 'car_medium', 'car_large', 'car_average', 'van', 'bus_small', 'bus'] as const;
export type VehicleClass = (typeof FACTOR_CLASSES)[number];

export const CLASS_LABELS: Record<VehicleClass | 'auto', string> = {
  auto: 'Decide from seats',
  car_small: 'Small car',
  car_medium: 'Medium car',
  car_large: 'Large car / SUV / MPV',
  car_average: 'Average car',
  van: 'Van / minibus (up to 3.5 t)',
  bus_small: 'Small bus (under 7.5 t)',
  bus: 'Bus (7.5 to 12 t)',
};

export const FUEL_LABELS: Record<FuelType, string> = {
  petrol: 'Petrol',
  diesel: 'Diesel',
  hybrid: 'Hybrid',
  electric: 'Electric',
  unknown: 'Not sure',
};

export const isFuelType = (value: unknown): value is FuelType =>
  typeof value === 'string' && (FUEL_TYPES as readonly string[]).includes(value);
export const isDeclaredClass = (value: unknown): value is DeclaredClass =>
  typeof value === 'string' && (DECLARED_CLASSES as readonly string[]).includes(value);

// Seats offered to colleagues (driver not counted) -> a size class, used
// when the driver left the class on 'auto'. Matches the shuttle rule (8+
// seats is a shuttle).
export function classFromSeats(seats: number): VehicleClass {
  if (seats <= 4) return 'car_average';
  if (seats <= 7) return 'car_large';
  if (seats <= 15) return 'van';
  if (seats <= 30) return 'bus_small';
  return 'bus';
}

export function resolveVehicleClass(declared: string | null | undefined, seats: number): VehicleClass {
  if (declared && declared !== 'auto' && (FACTOR_CLASSES as readonly string[]).includes(declared)) {
    return declared as VehicleClass;
  }
  return classFromSeats(seats);
}

export type FactorRow = {
  id: string;
  factorSet: string;
  year: number;
  vehicleClass: VehicleClass;
  fuelType: FuelType;
  kgPerKm: number;
  source: string;
  isLocal: boolean;
};

export type ResolvedFactor = { factor: FactorRow; match: 'exact' | 'approximate' };

// The factor for a vehicle, most specific first:
//   1. this class + this fuel
//   2. this class, fuel unknown
//   3. (cars) the average car with this fuel, then with fuel unknown
//   4. this class with any fuel (diesel preferred: vans and buses in Sri
//      Lanka are overwhelmingly diesel)
// Anything but (1) — and any vehicle whose fuel is unknown — is flagged
// 'approximate', so reports can say how much of the total rests on
// approximations.
export function resolveFactor(factors: FactorRow[], vehicleClass: VehicleClass, fuel: FuelType): ResolvedFactor | null {
  const find = (cls: string, f: string) => factors.find((x) => x.vehicleClass === cls && x.fuelType === f);
  const exact = find(vehicleClass, fuel);
  if (exact) return { factor: exact, match: fuel === 'unknown' ? 'approximate' : 'exact' };
  const isCar = vehicleClass.startsWith('car_');
  const candidates = [
    find(vehicleClass, 'unknown'),
    isCar ? find('car_average', fuel) : undefined,
    isCar ? find('car_average', 'unknown') : undefined,
    find(vehicleClass, 'diesel'),
    factors.find((x) => x.vehicleClass === vehicleClass),
  ];
  const hit = candidates.find((c) => c !== undefined);
  return hit ? { factor: hit, match: 'approximate' } : null;
}

// The solo-commute baseline: an average car, fuel unknown.
export function baselineFactor(factors: FactorRow[]): FactorRow | null {
  return factors.find((x) => x.vehicleClass === 'car_average' && x.fuelType === 'unknown') ?? null;
}

export const gramsFor = (meters: number, kgPerKm: number) => Math.round((meters / 1000) * kgPerKm * 1000);

export type CarbonRider = {
  bookingId: string;
  riderId: string;
  pickup: GeoPoint | null; // null = the trip's origin
  dropoff: GeoPoint | null; // null = the trip's destination
  fareWeight: number; // this rider's fare share (cents) — used as the CO2e weight
};

export type TripCarbonInput = {
  rideType: 'carpool' | 'shuttle';
  driverId: string;
  stops: GeoPoint[]; // ordered, first = origin, last = destination
  routeMeters: number; // road distance driven (same number the fare uses)
  driverFareWeight: number; // the driver's own fare share (cents)
  riders: CarbonRider[];
  vehicleKgPerKm: number;
  baselineKgPerKm: number;
  // The driver's own car, for their solo baseline (carpool only). Defaults
  // to the trip vehicle's factor: they'd have driven the same car alone.
  driverSoloKgPerKm?: number;
};

export type CarbonShare = {
  userId: string;
  bookingId: string | null;
  role: 'driver' | 'passenger';
  soloMeters: number;
  allocatedGrams: number;
  baselineGrams: number;
  avoidedGrams: number;
};

export type TripCarbon = {
  distanceMeters: number;
  emissionsGrams: number;
  baselineGrams: number;
  avoidedGrams: number;
  unallocatedGrams: number;
  passengerMeters: number; // sum of every passenger's own distance
  shares: CarbonShare[];
};

function pathMeters(points: GeoPoint[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) total += haversineMeters(points[i], points[i + 1]);
  return total;
}

export function computeTripCarbon(input: TripCarbonInput): TripCarbon {
  const { stops, riders } = input;
  if (stops.length < 2) throw new Error('A trip needs at least an origin and a destination.');
  const origin = stops[0];
  const destination = stops[stops.length - 1];

  // Straight-line -> road scale, so each person's own distance is a
  // road-like distance too (the fare uses the same ratio).
  const straight = pathMeters(stops);
  const scale = straight > 0 && input.routeMeters > 0 ? input.routeMeters / straight : 1;
  const roadBetween = (a: GeoPoint, b: GeoPoint) => Math.round(haversineMeters(a, b) * scale);

  const distanceMeters = Math.round(input.routeMeters);
  const emissionsGrams = gramsFor(distanceMeters, input.vehicleKgPerKm);

  const carpoolDriver = input.rideType === 'carpool';
  const people = [
    ...(carpoolDriver
      ? [{ userId: input.driverId, bookingId: null as string | null, role: 'driver' as const,
           soloMeters: roadBetween(origin, destination), weight: input.driverFareWeight,
           soloKgPerKm: input.driverSoloKgPerKm ?? input.vehicleKgPerKm }]
      : []),
    ...riders.map((r) => ({
      userId: r.riderId,
      bookingId: r.bookingId as string | null,
      role: 'passenger' as const,
      soloMeters: roadBetween(r.pickup ?? origin, r.dropoff ?? destination),
      weight: r.fareWeight,
      soloKgPerKm: input.baselineKgPerKm,
    })),
  ];

  const allocation = people.length > 0 ? allocateCents(emissionsGrams, people.map((p) => Math.max(0, p.weight))) : [];
  const shares: CarbonShare[] = people.map((p, i) => {
    const baselineGrams = gramsFor(p.soloMeters, p.soloKgPerKm);
    return {
      userId: p.userId,
      bookingId: p.bookingId,
      role: p.role,
      soloMeters: p.soloMeters,
      allocatedGrams: allocation[i],
      baselineGrams,
      avoidedGrams: baselineGrams - allocation[i],
    };
  });

  const baselineGrams = shares.reduce((sum, s) => sum + s.baselineGrams, 0);
  const allocated = shares.reduce((sum, s) => sum + s.allocatedGrams, 0);
  return {
    distanceMeters,
    emissionsGrams,
    baselineGrams,
    avoidedGrams: baselineGrams - emissionsGrams,
    unallocatedGrams: emissionsGrams - allocated,
    passengerMeters: shares.filter((s) => s.role === 'passenger').reduce((sum, s) => sum + s.soloMeters, 0),
    shares,
  };
}
