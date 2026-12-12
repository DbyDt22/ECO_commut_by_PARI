// Module 4 test plan: "WebSocket load test (20–50 sessions)".
//
// Opens TRIPS concurrent live trips (default 25 = 50 WebSocket sessions:
// one driver + one rider each). Every driver streams PINGS positions at
// ~1/s; every rider must receive exactly its own trip's positions and
// nothing from any other trip. Reports delivery latency p50/p95/max.
//
//   AUTH_RATE_LIMIT_MAX=1000 RATE_LIMIT_MAX=5000 npm run dev   (terminal 1: the test signs up 50 users
//                                              and makes ~300 requests from one IP)
//   npx tsx scripts/ws-load-test.ts           (terminal 2; TRIPS=25 PINGS=15 to change)
import pg from 'pg';
import WebSocket from 'ws';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const TRIPS = Math.max(10, Math.min(50, Number(process.env.TRIPS) || 25));
const PINGS = Math.max(5, Number(process.env.PINGS) || 15);
const stamp = Date.now();
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let failures = 0;

function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, any> };
}

async function user(label: string) {
  const email = `load-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `Load ${label}`, email, password: 'password123' });
  if (reg.status !== 201) throw new Error(`Sign-up failed (${reg.status}): ${reg.json.message}. Start the server with AUTH_RATE_LIMIT_MAX=1000.`);
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return login.json.token as string;
}

function open(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?token=${token}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`Setting up ${TRIPS} trips (${TRIPS * 2} WebSocket sessions), ${PINGS} positions per driver...`);
  type Session = { tripId: string; driver: WebSocket; rider: WebSocket; received: Map<number, number>; foreign: number; errors: number };
  const sessions: Session[] = [];

  for (let i = 0; i < TRIPS; i += 1) {
    const [dToken, rToken] = await Promise.all([user(`d${i}`), user(`r${i}`)]);
    const car = await api('POST', '/api/vehicles', dToken, { plate: `LD-${stamp % 1000}-${i}`, model: 'Load test', capacity: 4 });
    // Each trip on its own little route north of Fort, so positions differ.
    const origin = { lat: 6.93 + i * 0.002, lng: 79.85 };
    const destination = { lat: 6.93 + i * 0.002, lng: 79.88 };
    const trip = await api('POST', '/api/trips', dToken, {
      vehicleId: car.json.vehicle.id, origin, destination, departureTime: new Date(Date.now() + 3600_000).toISOString(),
    });
    const tripId = trip.json.trip.id as string;
    await api('POST', `/api/trips/${tripId}/book`, rToken, {});
    await api('POST', `/api/trips/${tripId}/start`, dToken);
    const [driver, rider] = await Promise.all([open(dToken), open(rToken)]);
    const session: Session = { tripId, driver, rider, received: new Map(), foreign: 0, errors: 0 };
    rider.on('message', (data) => {
      const m = JSON.parse(data.toString());
      if (m.type !== 'location') return;
      if (m.tripId !== tripId) {
        session.foreign += 1;
        return;
      }
      // The sequence number is encoded in the longitude: 79.85 + seq * 0.0001.
      const seq = Math.round((m.lng - 79.85) * 1e4);
      session.received.set(seq, Date.now());
    });
    for (const ws of [driver, rider]) ws.on('message', (d) => JSON.parse(d.toString()).type === 'error' && (session.errors += 1));
    driver.send(JSON.stringify({ type: 'join', tripId }));
    rider.send(JSON.stringify({ type: 'join', tripId }));
    sessions.push(session);
  }
  await sleep(1500);

  const health = await api('GET', '/api/health');
  check(`${TRIPS * 2} sessions connected at once`, health.json.realtime?.connections >= TRIPS * 2, `server reports ${health.json.realtime?.connections}`);

  // Every driver sends PINGS positions, 1.1 s apart, all trips in parallel.
  const sentAt = new Map<string, number>();
  for (let seq = 0; seq < PINGS; seq += 1) {
    for (const s of sessions) {
      const route = { lat: 6.93 + sessions.indexOf(s) * 0.002, lng: 79.85 + seq * 0.0001 };
      sentAt.set(`${s.tripId}:${seq}`, Date.now());
      s.driver.send(JSON.stringify({ type: 'location', tripId: s.tripId, lat: route.lat, lng: route.lng }));
    }
    await sleep(1100);
  }
  await sleep(1500);

  const latencies: number[] = [];
  let missing = 0;
  for (const s of sessions) {
    for (let seq = 0; seq < PINGS; seq += 1) {
      const got = s.received.get(seq);
      if (got === undefined) missing += 1;
      else latencies.push(got - (sentAt.get(`${s.tripId}:${seq}`) as number));
    }
  }
  latencies.sort((a, b) => a - b);
  const total = TRIPS * PINGS;
  check('every position reached its rider', missing === 0, `${total - missing}/${total} delivered`);
  check('no rider received another trip\'s positions', sessions.every((s) => s.foreign === 0));
  check('no server errors', sessions.every((s) => s.errors === 0));
  if (latencies.length) {
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const max = latencies[latencies.length - 1];
    console.log(`  Delivery latency driver -> rider: p50 ${p50} ms, p95 ${p95} ms, max ${max} ms (${latencies.length} messages)`);
    check('p95 delivery latency under 500 ms', p95 < 500);
  }

  for (const s of sessions) {
    s.driver.close();
    s.rider.close();
    await db.query(`UPDATE trips SET status = 'completed', completed_at = now() WHERE id = $1`, [s.tripId]);
  }
  await db.end();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
