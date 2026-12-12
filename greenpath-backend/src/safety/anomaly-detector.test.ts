import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineMeters } from '../routing/graph.js';
import {
  distanceToRouteMeters,
  pointToSegmentMeters,
  evaluatePing,
  initialDetectorState,
  DEFAULT_DETECTOR_CONFIG,
  DetectorState,
} from './anomaly-detector.js';

// A straight east-west route along latitude 6.9 (Colombo), ~2.2 km long.
const A = { lat: 6.9, lng: 79.85 };
const B = { lat: 6.9, lng: 79.87 };
const ROUTE = [A, B];

// Moves `meters` north of a point (1 deg lat ~ 111,320 m).
function north(p: { lat: number; lng: number }, meters: number) {
  return { lat: p.lat + meters / 111_320, lng: p.lng };
}

const MID = { lat: 6.9, lng: 79.86 };

test('a point on the route is ~0 m away', () => {
  const d = distanceToRouteMeters(MID, ROUTE)!;
  assert.ok(d < 0.5, `expected ~0, got ${d}`);
});

test('perpendicular distance matches haversine to the foot point', () => {
  const p = north(MID, 300);
  const d = pointToSegmentMeters(p, A, B);
  assert.ok(Math.abs(d - 300) < 2, `expected ~300, got ${d}`);
});

test('beyond the segment end, distance is to the endpoint, not the infinite line', () => {
  const pastEnd = { lat: 6.9, lng: 79.88 }; // ~1.1 km east of B, on the same line
  const d = pointToSegmentMeters(pastEnd, A, B);
  assert.ok(Math.abs(d - haversineMeters(pastEnd, B)) < 1);
  assert.ok(d > 1000);
});

test('multi-segment route uses the nearest segment', () => {
  const C = { lat: 6.92, lng: 79.87 }; // route turns north at B
  const nearSecondLeg = { lat: 6.91, lng: 79.8705 }; // ~55 m east of leg B->C
  const d = distanceToRouteMeters(nearSecondLeg, [A, B, C])!;
  assert.ok(d < 70, `expected ~55, got ${d}`);
});

test('empty route returns null; single-point route measures to that point', () => {
  assert.equal(distanceToRouteMeters(MID, []), null);
  assert.ok(Math.abs(distanceToRouteMeters(north(A, 100), [A])! - 100) < 1);
});

// --- escalation ---

function feed(points: Array<{ meters: number; t: number }>) {
  let state: DetectorState = initialDetectorState();
  const events: string[] = [];
  for (const { meters, t } of points) {
    const r = evaluatePing(state, north(MID, meters), t * 1000, ROUTE, DEFAULT_DETECTOR_CONFIG);
    state = r.state;
    if (r.event) {
      events.push(r.event.type === 'escalated' ? r.event.level : 'back_on_route');
    }
  }
  return { state, events };
}

test('staying on route never raises anything', () => {
  const { state, events } = feed([0, 5, 10, 20].map((t) => ({ meters: 30, t })));
  assert.deepEqual(events, []);
  assert.equal(state.stage, 'normal');
});

test('a single off-route GPS glitch does not warn', () => {
  const { events } = feed([
    { meters: 20, t: 0 },
    { meters: 400, t: 5 },
    { meters: 20, t: 10 },
    { meters: 20, t: 15 },
  ]);
  assert.deepEqual(events, []);
});

test('sustained deviation escalates warning -> admin_alert -> sos in order', () => {
  const { state, events } = feed([
    { meters: 400, t: 0 },
    { meters: 400, t: 5 }, // 2nd consecutive -> warning
    { meters: 400, t: 30 },
    { meters: 400, t: 60 }, // 60 s off route -> admin_alert
    { meters: 400, t: 120 },
    { meters: 400, t: 180 }, // 180 s -> sos
    { meters: 400, t: 200 }, // already sos: no repeat event
  ]);
  assert.deepEqual(events, ['warning', 'admin_alert', 'sos']);
  assert.equal(state.stage, 'sos');
});

test('a severe single jump goes straight to admin_alert', () => {
  const { events } = feed([{ meters: 1500, t: 0 }]);
  assert.deepEqual(events, ['admin_alert']);
});

test('returning to the route resets the ladder after enough on-route pings', () => {
  const { state, events } = feed([
    { meters: 400, t: 0 },
    { meters: 400, t: 5 }, // warning
    { meters: 10, t: 10 }, // 1 on-route ping: not yet confirmed
    { meters: 10, t: 15 }, // 2nd: back on route
    { meters: 400, t: 20 }, // a new excursion starts its own clock
  ]);
  assert.deepEqual(events, ['warning', 'back_on_route']);
  assert.equal(state.stage, 'normal');
  assert.equal(state.offRouteSinceMs, 20_000);
});

test('stage never steps down while still off route', () => {
  const { state, events } = feed([
    { meters: 1500, t: 0 }, // admin_alert via severe jump
    { meters: 250, t: 5 }, // still off route, smaller
    { meters: 250, t: 10 },
  ]);
  assert.deepEqual(events, ['admin_alert']);
  assert.equal(state.stage, 'admin_alert');
});

test('no route means no detection', () => {
  const r = evaluatePing(initialDetectorState(), MID, 0, []);
  assert.equal(r.deviationMeters, null);
  assert.equal(r.event, null);
});
