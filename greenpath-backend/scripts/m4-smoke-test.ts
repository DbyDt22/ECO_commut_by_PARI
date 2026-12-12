// Module 4 end-to-end smoke test against a RUNNING backend.
//
//   1. Start the server with short safety thresholds, e.g.
//        SAFETY_ADMIN_AFTER_SECONDS=4 SAFETY_SOS_AFTER_SECONDS=8 npm run dev
//   2. In another terminal:
//        npx tsx scripts/m4-smoke-test.ts            (defaults to localhost:4000)
//        BASE_URL=http://localhost:4100 npx tsx scripts/m4-smoke-test.ts
//
// Creates throwaway driver/rider/admin accounts, a vehicle, a trip and a
// booking, then drives the whole M4 flow over real HTTP + WebSocket and
// prints PASS/FAIL per check. Exit code 1 if anything failed.
import WebSocket from 'ws';
import pg from 'pg';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const stamp = Date.now();
let failures = 0;

function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json };
}

async function makeUser(role: 'driver' | 'rider' | 'admin', label: string = role) {
  const email = `m4-${label}-${stamp}@test.greenpath`;
  const password = 'password123';
  await api('POST', '/api/auth/register', undefined, {
    fullName: `M4 ${role}`,
    email,
    password,
    role: role === 'admin' ? 'rider' : role,
  });
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  // Module 4: booking/offering needs a verified work email. Tests skip the
  // OTP email by marking the address verified directly.
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (role === 'admin') {
    // Admin is never self-selectable — promote directly, like a real admin would be.
    await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  }
  await db.end();
  const login = await api('POST', '/api/auth/login', undefined, { email, password });
  return login.json.token as string;
}

type Inbox = { socket: WebSocket; messages: any[]; waitFor: (pred: (m: any) => boolean, ms?: number) => Promise<any> };

function connect(token: string): Promise<Inbox> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${WS_BASE}/ws?token=${token}`);
    const messages: any[] = [];
    const waiters: Array<{ pred: (m: any) => boolean; done: (m: any) => void }> = [];
    socket.on('message', (data) => {
      const m = JSON.parse(data.toString());
      messages.push(m);
      for (const w of [...waiters]) {
        if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.done(m);
        }
      }
    });
    socket.on('error', reject);
    socket.on('open', () =>
      resolve({
        socket,
        messages,
        waitFor: (pred, ms = 4000) =>
          new Promise((res) => {
            const existing = messages.find(pred);
            if (existing) return res(existing);
            const timer = setTimeout(() => res(null), ms);
            waiters.push({ pred, done: (m) => { clearTimeout(timer); res(m); } });
          }),
      }),
    );
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [driver, rider, admin, outsider] = await Promise.all([
    makeUser('driver'),
    makeUser('rider'),
    makeUser('admin'),
    makeUser('rider', 'outsider'),
  ]);

  const vehicle = await api('POST', '/api/vehicles', driver, { plate: `M4-${stamp % 10000}`, model: 'Van', capacity: 4 });
  const origin = { lat: 6.9271, lng: 79.8612 }; // Colombo Fort
  const destination = { lat: 6.9007, lng: 79.8995 }; // Rajagiriya
  const trip = await api('POST', '/api/trips', driver, {
    vehicleId: vehicle.json.vehicle.id,
    origin,
    destination,
    departureTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  });
  const tripId = trip.json.trip.id as string;
  await api('POST', `/api/trips/${tripId}/book`, rider, {});

  // --- REST access rules ---
  check('rider cannot start a trip (403)', (await api('POST', `/api/trips/${tripId}/start`, rider)).status === 403);
  check('outsider cannot read live trip (403)', (await api('GET', `/api/trips/${tripId}/live`, outsider)).status === 403);
  check('malformed trip id -> 404, not 500', (await api('GET', '/api/trips/not-a-uuid/live', rider)).status === 404);

  const mine = await api('GET', '/api/trips/mine', driver);
  check('driver sees trip in /api/trips/mine', mine.json.trips?.some((t: any) => t.id === tripId));

  // --- WebSocket auth ---
  const badSocket = await new Promise<number>((res) => {
    const s = new WebSocket(`${WS_BASE}/ws?token=garbage`);
    s.on('unexpected-response', (_req, r) => res(r.statusCode ?? 0));
    s.on('open', () => res(200));
    s.on('error', () => res(-1));
  });
  check('WebSocket with bad token is refused (401)', badSocket === 401, `got ${badSocket}`);

  const driverWs = await connect(driver);
  const riderWs = await connect(rider);
  const adminWs = await connect(admin);
  const outsiderWs = await connect(outsider);

  check('hello message carries the role', (await driverWs.waitFor((m) => m.type === 'hello'))?.role === 'driver');

  driverWs.socket.send(JSON.stringify({ type: 'join', tripId }));
  riderWs.socket.send(JSON.stringify({ type: 'join', tripId }));
  outsiderWs.socket.send(JSON.stringify({ type: 'join', tripId }));
  adminWs.socket.send(JSON.stringify({ type: 'join_admin' }));
  riderWs.socket.send(JSON.stringify({ type: 'join_admin' }));

  check('driver joins as driver', (await driverWs.waitFor((m) => m.type === 'joined'))?.as === 'driver');
  check('rider joins as rider', (await riderWs.waitFor((m) => m.type === 'joined'))?.as === 'rider');
  check('outsider is refused from the trip room', !!(await outsiderWs.waitFor((m) => m.type === 'error')));
  check('admin joins the admin feed', (await adminWs.waitFor((m) => m.type === 'joined'))?.as === 'admin_feed');
  check('rider cannot join the admin feed', !!(await riderWs.waitFor((m) => m.type === 'error' && /Admin/.test(m.message))));

  // Location before start is rejected.
  driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin }));
  check('location before trip start is rejected', !!(await driverWs.waitFor((m) => m.type === 'error' && /Start the trip/.test(m.message))));
  await sleep(1100);

  // --- start trip ---
  const started = await api('POST', `/api/trips/${tripId}/start`, driver);
  check('driver starts trip (200)', started.status === 200);
  check('start returns a route polyline', Array.isArray(started.json.routePath) && started.json.routePath.length >= 2,
    `${started.json.routePath?.length} points`);
  check('rider receives trip_status in_progress', (await riderWs.waitFor((m) => m.type === 'trip_status'))?.status === 'in_progress');
  check('starting twice is rejected (409)', (await api('POST', `/api/trips/${tripId}/start`, driver)).status === 409);

  // --- on-route ping ---
  driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin, speedMps: 8 }));
  const onRoute = await riderWs.waitFor((m) => m.type === 'location');
  check('rider receives driver location live', !!onRoute && onRoute.lat === origin.lat);
  check('on-route deviation is small', onRoute?.deviationMeters !== null && onRoute.deviationMeters < 50, `${onRoute?.deviationMeters} m`);

  // Rider can't spoof the driver's location.
  riderWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin }));
  check('rider cannot send locations', !!(await riderWs.waitFor((m) => m.type === 'error' && /Only the trip driver/.test(m.message))));

  // Throttle: an immediate second ping is dropped.
  const before = riderWs.messages.filter((m) => m.type === 'location').length;
  driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin }));
  await sleep(300);
  check('pings faster than 1/s are throttled', riderWs.messages.filter((m) => m.type === 'location').length === before);

  // --- deviation: north-east of Colombo Fort (the route heads south-east,
  // via Slave Island), so this is clearly off route but under the 1 km
  // "severe" shortcut — the ladder has to climb by duration. ---
  const off = { lat: 6.9271 + 0.005, lng: 79.8612 + 0.003 };
  for (let i = 0; i < 11; i += 1) {
    await sleep(1100);
    driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...off }));
  }

  const offPing = riderWs.messages.filter((m) => m.type === 'location').at(-1);
  check('off-route ping is measured as off route', offPing?.deviationMeters > 200 && offPing.deviationMeters < 1000,
    `${offPing?.deviationMeters} m, stage ${offPing?.stage}`);
  const warning = await riderWs.waitFor((m) => m.type === 'safety_alert' && m.alert.level === 'warning', 2000);
  const adminAlert = await adminWs.waitFor((m) => m.type === 'safety_alert' && m.alert.level === 'admin_alert', 2000);
  const sos = await adminWs.waitFor((m) => m.type === 'safety_alert' && m.alert.level === 'sos' && m.alert.source === 'detector', 3000);
  check('detector warns the trip room', !!warning, warning?.alert?.message);
  check('detector escalates to admin_alert for admins', !!adminAlert);
  check('detector raises automatic SOS', !!sos);
  check('admin did NOT get the plain warning', !adminWs.messages.some((m) => m.type === 'safety_alert' && m.alert.level === 'warning'));

  // Back on route.
  for (let i = 0; i < 2; i += 1) {
    await sleep(1100);
    driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin }));
  }
  check('back_on_route is broadcast', !!(await riderWs.waitFor((m) => m.type === 'back_on_route', 2000)));

  // --- emergency contacts + manual SOS ---
  const c1 = await api('POST', '/api/me/emergency-contacts', rider, { name: 'Amma', email: 'amma@example.com', phone: '0771234567' });
  check('add emergency contact (201)', c1.status === 201);
  check('contact needs phone or email (400)',
    (await api('POST', '/api/me/emergency-contacts', rider, { name: 'Nobody' })).status === 400);
  await api('POST', '/api/me/emergency-contacts', rider, { name: 'Two', phone: '1' });
  await api('POST', '/api/me/emergency-contacts', rider, { name: 'Three', phone: '2' });
  check('4th contact is refused (409)',
    (await api('POST', '/api/me/emergency-contacts', rider, { name: 'Four', phone: '3' })).status === 409);
  check('another user cannot delete my contact (404)',
    (await api('DELETE', `/api/me/emergency-contacts/${c1.json.contact.id}`, driver)).status === 404);

  const manual = await api('POST', '/api/sos', rider, { tripId, location: origin, message: 'Feeling unsafe' });
  check('manual SOS accepted (201)', manual.status === 201);
  check('outsider cannot SOS on a trip they are not on (403)',
    (await api('POST', '/api/sos', outsider, { tripId })).status === 403);
  const manualPush = await adminWs.waitFor((m) => m.type === 'safety_alert' && m.alert.source === 'manual');
  check('admins receive manual SOS live', manualPush?.alert?.message === 'Feeling unsafe');
  check('driver sees manual SOS in trip room', !!(await driverWs.waitFor((m) => m.type === 'safety_alert' && m.alert.source === 'manual')));

  // --- admin inbox ---
  check('rider cannot read admin alerts (403)', (await api('GET', '/api/admin/alerts', rider)).status === 403);
  const inbox = await api('GET', '/api/admin/alerts?status=open', admin);
  const ours = (inbox.json.alerts ?? []).filter((a: any) => a.tripId === tripId);
  check("admin inbox lists this trip's 4 open alerts", ours.length === 4, `${ours.length}`);
  const sosId = ours.find((a: any) => a.source === 'manual').id;
  check('acknowledge (200)', (await api('POST', `/api/admin/alerts/${sosId}/acknowledge`, admin)).status === 200);
  check('acknowledge twice (409)', (await api('POST', `/api/admin/alerts/${sosId}/acknowledge`, admin)).status === 409);
  check('resolve (200)', (await api('POST', `/api/admin/alerts/${sosId}/resolve`, admin)).status === 200);
  check('rider sees alert_updated', !!(await riderWs.waitFor((m) => m.type === 'alert_updated')));

  const live = await api('GET', `/api/trips/${tripId}/live`, rider);
  check('live snapshot has last location + alerts', !!live.json.trip?.lastLocation && live.json.alerts?.length >= 4);

  const riderBookings = await api('GET', '/api/bookings/mine', rider);
  check('bookings/mine exposes trip status', riderBookings.json.bookings?.[0]?.trip?.status === 'in_progress');

  // --- complete ---
  check('rider cannot complete (403)', (await api('POST', `/api/trips/${tripId}/complete`, rider)).status === 403);
  check('driver completes trip (200)', (await api('POST', `/api/trips/${tripId}/complete`, driver)).status === 200);
  check('rider receives trip_status completed', !!(await riderWs.waitFor((m) => m.type === 'trip_status' && m.status === 'completed')));
  await sleep(1100);
  driverWs.socket.send(JSON.stringify({ type: 'location', tripId, ...origin }));
  check('locations after completion are rejected',
    !!(await driverWs.waitFor((m) => m.type === 'error' && /Start the trip/.test(m.message) && driverWs.messages.indexOf(m) > 5)));

  for (const ws of [driverWs, riderWs, adminWs, outsiderWs]) ws.socket.close();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
