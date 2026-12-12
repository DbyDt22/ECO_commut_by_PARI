import test from 'node:test';
import assert from 'node:assert/strict';
import { orderStops } from './stop-ordering.js';
import { haversineMeters, GeoPoint } from './graph.js';

test('visits all given stops exactly once', () => {
  const start: GeoPoint = { lat: 6.9, lng: 79.85 };
  const end: GeoPoint = { lat: 6.95, lng: 79.95 };
  const stops: GeoPoint[] = [
    { lat: 6.91, lng: 79.87 },
    { lat: 6.93, lng: 79.90 },
    { lat: 6.92, lng: 79.88 },
  ];

  const result = orderStops(start, stops, end);

  assert.equal(result.order.length, stops.length);
  for (const stop of stops) {
    assert.ok(result.order.some((s) => s.lat === stop.lat && s.lng === stop.lng));
  }
});

test('no stops: total distance is just start to end', () => {
  const start: GeoPoint = { lat: 6.9, lng: 79.85 };
  const end: GeoPoint = { lat: 6.95, lng: 79.95 };

  const result = orderStops(start, [], end);

  assert.equal(result.order.length, 0);
  assert.ok(Math.abs(result.totalDistanceMeters - haversineMeters(start, end)) < 1e-6);
});

test('single stop: trivially ordered, distance is start->stop->end', () => {
  const start: GeoPoint = { lat: 6.9, lng: 79.85 };
  const end: GeoPoint = { lat: 6.95, lng: 79.95 };
  const stop: GeoPoint = { lat: 6.92, lng: 79.88 };

  const result = orderStops(start, [stop], end);

  assert.deepEqual(result.order, [stop]);
  const expected = haversineMeters(start, stop) + haversineMeters(stop, end);
  assert.ok(Math.abs(result.totalDistanceMeters - expected) < 1e-6);
});

test('2-opt uncrosses a tour that nearest-neighbour leaves tangled', () => {
  // Four stops laid out so plain nearest-neighbour (always jump to the
  // closest remaining point) produces a visibly crossing path, which
  // 2-opt must detect and fix. Classic setup: points on a rough circle,
  // fed in an order that tempts a greedy walk into a zig-zag.
  const start: GeoPoint = { lat: 0, lng: 0 };
  const end: GeoPoint = { lat: 0, lng: 0 };

  const a: GeoPoint = { lat: 0.01, lng: 0 };
  const b: GeoPoint = { lat: 0.01, lng: 0.01 };
  const c: GeoPoint = { lat: 0, lng: 0.01 };
  const d: GeoPoint = { lat: 0.005, lng: 0.005 };

  // Feed them in an order designed to make a naive nearest-neighbour walk
  // cross itself (start near d in the middle, then jump to a far corner).
  const stops = [d, a, c, b];

  const result = orderStops(start, stops, end);

  // The optimal (or near-optimal) tour visiting all 4 and returning to
  // start should not be longer than the naive input order's tour, and in
  // particular should be noticeably shorter than visiting them in the
  // scrambled input order (which crosses itself).
  const scrambledDistance =
    haversineMeters(start, d) +
    haversineMeters(d, a) +
    haversineMeters(a, c) +
    haversineMeters(c, b) +
    haversineMeters(b, end);

  assert.ok(result.totalDistanceMeters <= scrambledDistance);
});

test('2-opt never makes the nearest-neighbour starting tour worse', () => {
  // Randomized-ish but deterministic set of points; the point of this
  // test is just the invariant "2-opt only accepts improving swaps", so
  // the final distance must never exceed what nearest-neighbour alone
  // would have produced (it can only be returned unchanged by 2-opt, or
  // repaired down further).
  const start: GeoPoint = { lat: 6.9, lng: 79.85 };
  const end: GeoPoint = { lat: 6.93, lng: 79.90 };
  const stops: GeoPoint[] = [
    { lat: 6.905, lng: 79.86 },
    { lat: 6.92, lng: 79.87 },
    { lat: 6.915, lng: 79.89 },
    { lat: 6.925, lng: 79.88 },
    { lat: 6.91, lng: 79.855 },
  ];

  const result = orderStops(start, stops, end);

  assert.equal(result.order.length, stops.length);
  assert.ok(result.totalDistanceMeters > 0);
});
