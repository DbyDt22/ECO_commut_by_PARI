import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MONITOR_CONFIG as C,
  evaluateMovement,
  evaluateSweep,
  initialMovementState,
  MovementState,
  overdueAfterSeconds,
} from './trip-monitor.js';

// Colombo Fort -> Rajagiriya, with a mid-route point well away from both.
const ORIGIN = { lat: 6.9271, lng: 79.8612 };
const DEST = { lat: 6.9007, lng: 79.8995 };
const MIDWAY = { lat: 6.9139, lng: 79.8803 };
const ctx = { stops: [ORIGIN, DEST], destination: DEST };

// Feed the same point every 30 s for `seconds`; return all events.
function sit(state: MovementState, point: typeof MIDWAY, startMs: number, seconds: number) {
  const events = [];
  let s = state;
  for (let t = 0; t <= seconds; t += 30) {
    const r = evaluateMovement(s, point, startMs + t * 1000, ctx);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

test('a moving vehicle never stalls', () => {
  let s = initialMovementState();
  const events = [];
  for (let i = 0; i < 40; i += 1) {
    // ~110 m further every 30 s for 20 minutes
    const r = evaluateMovement(s, { lat: ORIGIN.lat - i * 0.001, lng: ORIGIN.lng + i * 0.0003 }, i * 30_000, ctx);
    s = r.state;
    events.push(...r.events);
  }
  assert.equal(events.filter((e) => e.type === 'stall').length, 0);
});

test('stopped mid-route: warning at 5 min, admin alert at 10 min, each once', () => {
  const { events } = sit(initialMovementState(), MIDWAY, 0, 12 * 60);
  const stalls = events.filter((e) => e.type === 'stall');
  assert.deepEqual(stalls.map((e) => (e.type === 'stall' ? e.level : '')), ['warning', 'admin_alert']);
  assert.ok(stalls[0].type === 'stall' && stalls[0].stoppedSeconds >= C.stallWarningSeconds);
  assert.ok(stalls[1].type === 'stall' && stalls[1].stoppedSeconds >= C.stallAdminSeconds);
});

test('GPS jitter inside the stall radius still counts as stopped', () => {
  let s = initialMovementState();
  const events = [];
  for (let t = 0; t <= 6 * 60; t += 30) {
    const jitter = (t / 30) % 2 === 0 ? 0.0001 : -0.0001; // ~11 m either way
    const r = evaluateMovement(s, { lat: MIDWAY.lat + jitter, lng: MIDWAY.lng }, t * 1000, ctx);
    s = r.state;
    events.push(...r.events);
  }
  assert.ok(events.some((e) => e.type === 'stall' && e.level === 'warning'));
});

test('waiting at a pickup stop is normal (no stall)', () => {
  const nearOrigin = { lat: ORIGIN.lat + 0.0005, lng: ORIGIN.lng }; // ~55 m from origin
  const { events } = sit(initialMovementState(), nearOrigin, 0, 15 * 60);
  assert.equal(events.filter((e) => e.type === 'stall').length, 0);
});

test('moving again clears the stall', () => {
  const stalled = sit(initialMovementState(), MIDWAY, 0, 6 * 60);
  assert.equal(stalled.state.stallLevel, 'warning');
  const r = evaluateMovement(stalled.state, { lat: MIDWAY.lat - 0.002, lng: MIDWAY.lng + 0.002 }, 7 * 60_000, ctx);
  assert.deepEqual(r.events, [{ type: 'stall_cleared', previousLevel: 'warning' }]);
  assert.equal(r.state.stallLevel, 'none');
});

test('reaching the destination fires "arrived" once, and waiting there never stalls', () => {
  let s = initialMovementState();
  const first = evaluateMovement(s, { lat: DEST.lat + 0.0008, lng: DEST.lng }, 0, ctx); // ~90 m away
  assert.deepEqual(first.events, [{ type: 'arrived' }]);
  s = first.state;
  const rest = sit(s, { lat: DEST.lat + 0.0008, lng: DEST.lng }, 30_000, 20 * 60);
  assert.equal(rest.events.length, 0);
  assert.equal(rest.state.arrived, true);
});

test('200 m from the destination is not "arrived"', () => {
  const r = evaluateMovement(initialMovementState(), { lat: DEST.lat + 0.0018, lng: DEST.lng }, 0, ctx);
  assert.equal(r.events.length, 0);
});

const base = { nowMs: 0, startedAtMs: 0, expectedSeconds: 1200, lastPingMs: null, arrivedAtMs: null, lastPingNearDestination: false };

test('signal lost only after sharing started and went silent long enough', () => {
  assert.equal(evaluateSweep({ ...base, nowMs: 3600_000 }).signalLost, false, 'never shared');
  assert.equal(evaluateSweep({ ...base, nowMs: 100_000, lastPingMs: 0 }).signalLost, false, '100 s');
  const lost = evaluateSweep({ ...base, nowMs: 130_000, lastPingMs: 0 });
  assert.equal(lost.signalLost, true);
  assert.equal(lost.silentSeconds, 130);
  assert.equal(evaluateSweep({ ...base, nowMs: 900_000, lastPingMs: 0, arrivedAtMs: 0 }).signalLost, false, 'after arrival');
});

test('overdue = max(expected x 2, expected + 15 min)', () => {
  assert.equal(overdueAfterSeconds(1200), 2400); // 20 min route -> 40 min
  assert.equal(overdueAfterSeconds(300), 1200); // 5 min route -> 20 min
  assert.equal(evaluateSweep({ ...base, nowMs: 2399_000 }).overdue, false);
  assert.equal(evaluateSweep({ ...base, nowMs: 2400_000 }).overdue, true);
  assert.equal(evaluateSweep({ ...base, nowMs: 9999_000, expectedSeconds: null }).overdue, false, 'no estimate');
  assert.equal(evaluateSweep({ ...base, nowMs: 9999_000, arrivedAtMs: 1 }).overdue, false, 'arrived');
});

test('auto-complete 10 min after arrival, only if still at the destination', () => {
  const arrived = { ...base, arrivedAtMs: 1000_000, lastPingNearDestination: true };
  assert.equal(evaluateSweep({ ...arrived, nowMs: 1000_000 + 599_000 }).autoComplete, false);
  assert.equal(evaluateSweep({ ...arrived, nowMs: 1000_000 + 600_000 }).autoComplete, true);
  assert.equal(
    evaluateSweep({ ...arrived, nowMs: 1000_000 + 900_000, lastPingNearDestination: false }).autoComplete,
    false,
    'drove away again',
  );
});
