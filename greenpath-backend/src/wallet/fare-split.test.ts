import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateCents, computeFareSplit, FareRider } from './fare-split.js';

// Straight east-west commute along latitude 6.9 (~4.4 km).
const ORIGIN = { lat: 6.9, lng: 79.85 };
const DEST = { lat: 6.9, lng: 79.89 };
const north = (lng: number, meters: number) => ({ lat: 6.9 + meters / 111_320, lng });

const plain = (id: string): FareRider => ({ bookingId: `b-${id}`, riderId: `r-${id}`, pickup: null, dropoff: null });
const RATE = 2500; // LKR 25.00 per km

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

test('allocateCents always adds up exactly and splits evenly', () => {
  assert.deepEqual(allocateCents(100, [1, 1, 1]), [34, 33, 33]);
  assert.equal(sum(allocateCents(99_999, [3, 1, 7, 2])), 99_999);
  assert.deepEqual(allocateCents(10, [0, 0]), [5, 5]); // all-zero weights -> equal
  assert.deepEqual(allocateCents(7, []), []);
});

test('no detours: everyone (driver included) pays an equal share of the route', () => {
  const r = computeFareSplit({ stops: [ORIGIN, DEST], riders: [plain('a'), plain('b'), plain('c')], ratePerKmCents: RATE, roadDistanceMeters: null });
  assert.equal(r.detourCents, 0);
  const shares = [r.driverShareCents, ...r.riders.map((x) => x.totalCents)];
  assert.equal(sum(shares), r.totalCents);
  assert.ok(Math.max(...shares) - Math.min(...shares) <= 1, `uneven: ${shares}`);
  // ~4.4 km * 25 LKR = ~110 LKR total
  assert.ok(r.totalCents > 10_500 && r.totalCents < 11_500, `${r.totalCents}`);
});

test('a rider who makes the car detour pays for that detour; others do not', () => {
  const detourer: FareRider = { bookingId: 'b-x', riderId: 'r-x', pickup: north(79.86, 800), dropoff: null };
  const stops = [ORIGIN, north(79.86, 800), DEST];
  const r = computeFareSplit({ stops, riders: [plain('a'), detourer], ratePerKmCents: RATE, roadDistanceMeters: null });
  const [a, x] = r.riders;
  assert.ok(r.detourCents > 0);
  assert.equal(a.detourCents, 0, 'rider on the normal route pays no detour');
  assert.equal(x.detourCents, r.detourCents, 'the detouring rider pays all of it');
  assert.ok(Math.abs(a.baseCents - x.baseCents) <= 1, 'equal base share (within 1 cent)');
  assert.equal(r.driverShareCents + a.totalCents + x.totalCents, r.totalCents, 'efficiency');
});

test('both rules add up to the full trip cost (efficiency), to the cent', () => {
  const riders: FareRider[] = [
    { bookingId: '1', riderId: '1', pickup: north(79.86, 500), dropoff: null },
    { bookingId: '2', riderId: '2', pickup: north(79.87, 900), dropoff: north(79.88, 300) },
    plain('3'),
  ];
  const stops = [ORIGIN, north(79.86, 500), north(79.87, 900), north(79.88, 300), DEST];
  const r = computeFareSplit({ stops, riders, ratePerKmCents: RATE, roadDistanceMeters: 7000 });
  assert.equal(r.driverShareCents + sum(r.riders.map((x) => x.totalCents)), r.totalCents);
  assert.equal(r.driverShareCents + sum(r.riders.map((x) => x.shapleyTotalCents!)), r.totalCents);
  assert.equal(r.routeMeters, 7000, 'scaled to the real road distance');
  assert.equal(r.totalCents, Math.round(7 * RATE));
});

test('Shapley: two riders sharing the same detour stop split it equally (symmetry)', () => {
  const p = north(79.87, 1000);
  const riders: FareRider[] = [
    { bookingId: '1', riderId: '1', pickup: p, dropoff: null },
    { bookingId: '2', riderId: '2', pickup: p, dropoff: null },
  ];
  const r = computeFareSplit({ stops: [ORIGIN, p, DEST], riders, ratePerKmCents: RATE, roadDistanceMeters: null });
  const [x, y] = r.riders;
  assert.ok(Math.abs(x.shapleyDetourCents! - y.shapleyDetourCents!) <= 1, 'equal Shapley shares');
  // Marginal cost of each is 0 (the other one already causes the stop), so the
  // charged rule falls back to an equal split too.
  assert.ok(Math.abs(x.detourCents - y.detourCents) <= 1);
  assert.equal(x.marginalDetourMeters, 0);
});

test('Shapley: a rider who adds no extra distance pays no detour (null player)', () => {
  const riders: FareRider[] = [{ bookingId: '1', riderId: '1', pickup: north(79.86, 700), dropoff: null }, plain('2')];
  const r = computeFareSplit({ stops: [ORIGIN, north(79.86, 700), DEST], riders, ratePerKmCents: RATE, roadDistanceMeters: null });
  assert.equal(r.riders[1].shapleyDetourCents, 0);
  assert.equal(r.riders[1].detourCents, 0);
});

test('Shapley is skipped (not wrong) for very large groups', () => {
  const riders = Array.from({ length: 11 }, (_, i) => plain(String(i)));
  const r = computeFareSplit({ stops: [ORIGIN, DEST], riders, ratePerKmCents: RATE, roadDistanceMeters: null });
  assert.equal(r.shapleyComputed, false);
  assert.equal(r.riders[0].shapleyTotalCents, null);
  assert.equal(r.driverShareCents + sum(r.riders.map((x) => x.totalCents)), r.totalCents);
});

test('driver alone: driver bears the whole cost, nobody is charged', () => {
  const r = computeFareSplit({ stops: [ORIGIN, DEST], riders: [], ratePerKmCents: RATE, roadDistanceMeters: 5000 });
  assert.equal(r.driverShareCents, r.totalCents);
  assert.deepEqual(r.riders, []);
});
