// The proposal's Module 4 test plan: synthetic GPS traces (on-route,
// 400 m mild, 2 km severe) with escalation-level assertions. Each trace
// is a full drive sampled every 5 s and run through the real detector,
// exactly as the WebSocket server does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeoPoint } from '../routing/graph.js';
import { DEFAULT_DETECTOR_CONFIG, DetectorEvent, evaluatePing, initialDetectorState, Stage } from './anomaly-detector.js';

// Fort -> Borella -> Rajagiriya, a 3-leg planned route.
const ROUTE: GeoPoint[] = [
  { lat: 6.9271, lng: 79.8612 },
  { lat: 6.9175, lng: 79.8685 },
  { lat: 6.9061, lng: 79.8737 },
  { lat: 6.9007, lng: 79.8995 },
];
const PING_SECONDS = 5;
const M_PER_DEG = 111_320;

// Point `along` (0..1 of a leg) on leg i, pushed `offsetM` metres to the
// left of the direction of travel (perpendicular).
function onLeg(i: number, along: number, offsetM = 0): GeoPoint {
  const a = ROUTE[i];
  const b = ROUTE[i + 1];
  const lat = a.lat + (b.lat - a.lat) * along;
  const lng = a.lng + (b.lng - a.lng) * along;
  if (offsetM === 0) return { lat, lng };
  const cos = Math.cos((lat * Math.PI) / 180);
  const dx = (b.lng - a.lng) * M_PER_DEG * cos;
  const dy = (b.lat - a.lat) * M_PER_DEG;
  const len = Math.hypot(dx, dy);
  // left normal = (-dy, dx)
  return { lat: lat + ((dx / len) * offsetM) / M_PER_DEG, lng: lng + ((-dy / len) * offsetM) / (M_PER_DEG * cos) };
}

type Trace = { point: GeoPoint; t: number }[];

// On route along leg 0, then `offPings` pings `offsetM` away in the middle
// of leg 1, then back on route along leg 2.
function trace(offsetM: number, offPings: number): Trace {
  const out: Trace = [];
  let t = 0;
  for (let k = 0; k <= 10; k += 1) out.push({ point: onLeg(0, k / 10), t: (t += PING_SECONDS) });
  for (let k = 0; k < offPings; k += 1) out.push({ point: onLeg(1, 0.3 + (0.4 * k) / Math.max(1, offPings), offsetM), t: (t += PING_SECONDS) });
  for (let k = 0; k <= 10; k += 1) out.push({ point: onLeg(2, k / 10), t: (t += PING_SECONDS) });
  return out;
}

function run(points: Trace) {
  let state = initialDetectorState();
  const events: DetectorEvent[] = [];
  const stages: Stage[] = [];
  let maxDeviation = 0;
  for (const { point, t } of points) {
    const r = evaluatePing(state, point, t * 1000, ROUTE, DEFAULT_DETECTOR_CONFIG);
    state = r.state;
    stages.push(state.stage);
    maxDeviation = Math.max(maxDeviation, r.deviationMeters ?? 0);
    if (r.event) events.push(r.event);
  }
  return { events, stages, maxDeviation, final: state.stage };
}

const levels = (events: DetectorEvent[]) => events.filter((e) => e.type === 'escalated').map((e) => (e.type === 'escalated' ? e.level : ''));

test('on-route trace: no alerts at all, deviation stays tiny', () => {
  const r = run(trace(0, 30));
  assert.deepEqual(r.events, []);
  assert.ok(r.maxDeviation < 5, `max deviation ${r.maxDeviation.toFixed(1)} m`);
  assert.ok(r.stages.every((s) => s === 'normal'));
});

test('400 m mild detour, short (30 s): warning only, then back on route', () => {
  const r = run(trace(400, 6));
  assert.deepEqual(levels(r.events), ['warning']);
  assert.equal(r.events.at(-1)?.type, 'back_on_route');
  assert.equal(r.final, 'normal');
  assert.ok(r.maxDeviation > 380 && r.maxDeviation < 420, `${r.maxDeviation.toFixed(0)} m`);
});

test('400 m mild detour, long (4 min): warning -> admin alert -> auto-SOS, in that order', () => {
  const r = run(trace(400, 48));
  assert.deepEqual(levels(r.events), ['warning', 'admin_alert', 'sos']);
  // admin alert after >= 60 s off route, SOS after >= 180 s
  const adminAt = r.stages.indexOf('admin_alert');
  const sosAt = r.stages.indexOf('sos');
  const firstOff = 11; // index of the first off-route ping
  assert.ok((adminAt - firstOff) * PING_SECONDS >= DEFAULT_DETECTOR_CONFIG.adminAlertAfterSeconds);
  assert.ok((sosAt - firstOff) * PING_SECONDS >= DEFAULT_DETECTOR_CONFIG.sosAfterSeconds);
  assert.equal(r.final, 'normal', 'back on route resets it');
});

test('2 km severe jump: straight to admin alert on the first off-route ping', () => {
  const r = run(trace(2000, 4));
  assert.deepEqual(levels(r.events), ['admin_alert']);
  assert.equal(r.stages[11], 'admin_alert');
  assert.ok(r.maxDeviation > 1950 && r.maxDeviation < 2050, `${r.maxDeviation.toFixed(0)} m`);
});

test('single 400 m GPS glitch: ignored (no alert)', () => {
  const r = run(trace(400, 1));
  assert.deepEqual(levels(r.events), []);
});
