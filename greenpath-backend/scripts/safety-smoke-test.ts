// Module 4 completion, end to end against a RUNNING backend started with
// short safety timings:
//
//   SAFETY_STALL_SECONDS=4 SAFETY_STALL_ADMIN_SECONDS=8 SAFETY_SIGNAL_LOST_SECONDS=5 \
//   SAFETY_AUTO_COMPLETE_SECONDS=6 SAFETY_SWEEP_SECONDS=2 npm run dev         (terminal 1)
//   npx tsx scripts/safety-smoke-test.ts                                     (terminal 2)
//
// Covers: corporate email verification gate, safety preferences,
// women-only access (request / admin approve / enforcement in search,
// matching, booking and trip creation), SOS "I'm safe", stall detection,
// trip-end (arrival) detection + auto-complete, signal lost, overdue,
// admin-only GPS track, location retention, PostGIS geometry, health.
import pg from 'pg';
import WebSocket from 'ws';
import 'dotenv/config';
import { purgeOldLocations } from '../src/safety/location-data.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const stamp = Date.now();
let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = ''): void {
  checks += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json };
}

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signUp(label: string, opts: { verified?: boolean; admin?: boolean } = {}) {
  const email = `safety-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `Safety ${label}`, email, password: 'password123' });
  if (opts.verified !== false) await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (opts.admin) await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, id: reg.json.user?.id as string, email };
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
        waitFor: (pred, ms = 6000) =>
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

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const BORELLA = { lat: 6.9061, lng: 79.8737 };
const inHours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();

async function main() {
  // ------------------------------------------------ verification gate
  const unverified = await signUp('unverified', { verified: false });
  const v1 = await api('POST', '/api/vehicles', unverified.token, { plate: `UNV-${stamp % 10000}`, model: 'Car', capacity: 3 });
  check('unverified email cannot register a vehicle (403 email_not_verified)', v1.status === 403 && v1.json.code === 'email_not_verified');
  const sosUnverified = await api('POST', '/api/sos', unverified.token, { location: FORT, message: 'test' });
  check('unverified user can still send SOS (safety is never gated)', sosUnverified.status === 201);
  await api('POST', `/api/sos/${sosUnverified.json.alert?.id}/safe`, unverified.token);
  await db.query(`UPDATE users SET email_verified = true WHERE id = $1`, [unverified.id]);
  const v2 = await api('POST', '/api/vehicles', unverified.token, { plate: `UNV-${stamp % 10000}`, model: 'Car', capacity: 3 });
  check('after verifying, the same request works', v2.status === 201);

  // ------------------------------------------------ people
  const admin = await signUp('admin', { admin: true });
  const driver = await signUp('driver'); // normal driver, no women-only access
  const woman = await signUp('woman'); // will be approved and drive a women-only trip
  const rider = await signUp('rider'); // not approved
  const approved = await signUp('approved'); // approved passenger
  const unverifiedBooker = await signUp('unvbook', { verified: false });

  // ------------------------------------------------ safety preferences
  const prefs0 = await api('GET', '/api/me/safety-preferences', rider.token);
  check('safety preferences default to off / none',
    prefs0.status === 200 && prefs0.json.preferences.womenOnlyStatus === 'none' &&
    prefs0.json.preferences.preferWomenOnly === false && prefs0.json.preferences.shareTripsWithContacts === false);
  const preferEarly = await api('PATCH', '/api/me/safety-preferences', rider.token, { preferWomenOnly: true });
  check('cannot prefer women-only rides before approval (403)', preferEarly.status === 403);
  const share = await api('PATCH', '/api/me/safety-preferences', approved.token, { shareTripsWithContacts: true });
  check('turn on trip sharing with emergency contacts', share.status === 200 && share.json.preferences.shareTripsWithContacts === true);

  const req1 = await api('POST', '/api/me/safety-preferences/women-only', woman.token, { action: 'request' });
  check('request women-only access -> pending', req1.status === 200 && req1.json.preferences.womenOnlyStatus === 'pending');
  check('requesting twice is refused (409)', (await api('POST', '/api/me/safety-preferences/women-only', woman.token, { action: 'request' })).status === 409);
  const withdraw = await api('POST', '/api/me/safety-preferences/women-only', woman.token, { action: 'withdraw' });
  check('withdraw a pending request -> none', withdraw.json.preferences?.womenOnlyStatus === 'none');
  await api('POST', '/api/me/safety-preferences/women-only', woman.token, { action: 'request' });
  await api('POST', '/api/me/safety-preferences/women-only', approved.token, { action: 'request' });

  check('non-admin cannot approve (403)',
    (await api('POST', `/api/admin/employees/${woman.id}/women-only`, woman.token, { decision: 'approve' })).status === 403);
  const pendingList = await api('GET', `/api/admin/employees?womenOnly=pending&search=safety-`, admin.token);
  check('admin sees pending requests', pendingList.json.employees?.some((e: any) => e.id === woman.id && e.womenOnlyStatus === 'pending'));
  const approve = await api('POST', `/api/admin/employees/${woman.id}/women-only`, admin.token, { decision: 'approve' });
  await api('POST', `/api/admin/employees/${approved.id}/women-only`, admin.token, { decision: 'approve' });
  check('admin approves -> approved', approve.status === 200 && approve.json.womenOnlyStatus === 'approved');
  check('approving again is refused (409)',
    (await api('POST', `/api/admin/employees/${woman.id}/women-only`, admin.token, { decision: 'approve' })).status === 409);

  // ------------------------------------------------ women-only enforcement
  const dCar = await api('POST', '/api/vehicles', driver.token, { plate: `SDR-${stamp % 10000}`, model: 'Toyota Axio', capacity: 3 });
  const wCar = await api('POST', '/api/vehicles', woman.token, { plate: `SWO-${stamp % 10000}`, model: 'Suzuki Wagon R', capacity: 3 });
  const blocked = await api('POST', '/api/trips', driver.token, {
    vehicleId: dCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(5), womenOnly: true,
  });
  check('driver without approval cannot publish a women-only trip (403)', blocked.status === 403 && blocked.json.code === 'women_only_not_approved');
  const womenTrip = await api('POST', '/api/trips', woman.token, {
    vehicleId: wCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(5), womenOnly: true,
  });
  check('approved driver publishes a women-only trip', womenTrip.status === 201);
  const normalTrip = await api('POST', '/api/trips', driver.token, {
    vehicleId: dCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(5),
  });
  const wId = womenTrip.json.trip.id as string;
  const nId = normalTrip.json.trip.id as string;

  const q = `/api/trips/search?originLat=${FORT.lat}&originLng=${FORT.lng}&destinationLat=${RAJAGIRIYA.lat}&destinationLng=${RAJAGIRIYA.lng}&radiusMeters=300`;
  const riderSearch = await api('GET', q, rider.token);
  const ids = (r: any) => (r.json.trips ?? []).map((t: any) => t.id);
  check('search hides women-only trips from people without access', !ids(riderSearch).includes(wId) && ids(riderSearch).includes(nId));
  const approvedSearch = await api('GET', q, approved.token);
  check('approved user sees both', ids(approvedSearch).includes(wId) && ids(approvedSearch).includes(nId));
  await api('PATCH', '/api/me/safety-preferences', approved.token, { preferWomenOnly: true });
  const onlySearch = await api('GET', q, approved.token);
  check('"only women-only rides" preference filters search', ids(onlySearch).includes(wId) && !ids(onlySearch).includes(nId));

  const match = await api('POST', '/api/trips/match', rider.token, {
    pickup: FORT, dropoff: RAJAGIRIYA, detourLimitMeters: 3000, eligibleForWomenOnly: true,
  });
  check('match ignores a client claiming eligibility', !(match.json.matches ?? []).some((m: any) => m.tripId === wId));

  const riderBook = await api('POST', `/api/trips/${wId}/book`, rider.token, {});
  check('unapproved rider cannot book a women-only trip (403 women_only)', riderBook.status === 403 && riderBook.json.code === 'women_only');
  check('approved rider books it', (await api('POST', `/api/trips/${wId}/book`, approved.token, {})).status === 201);
  const unvBook = await api('POST', `/api/trips/${nId}/book`, unverifiedBooker.token, {});
  check('unverified email cannot book (403 email_not_verified)', unvBook.status === 403 && unvBook.json.code === 'email_not_verified');

  const revoke = await api('POST', `/api/admin/employees/${approved.id}/women-only`, admin.token, { decision: 'revoke' });
  const afterRevoke = await api('GET', '/api/me/safety-preferences', approved.token);
  check('admin revoke removes access and the preference',
    revoke.status === 200 && afterRevoke.json.preferences.womenOnlyStatus === 'rejected' && afterRevoke.json.preferences.preferWomenOnly === false);

  // ------------------------------------------------ SOS "I'm safe"
  const sos = await api('POST', '/api/sos', rider.token, { location: BORELLA, message: 'Feeling unsafe' });
  const mine = await api('GET', '/api/me/sos', rider.token);
  check('my open SOS is listed', mine.json.alerts?.some((a: any) => a.id === sos.json.alert.id && a.kind === 'manual'));
  check('someone else cannot mark it safe (403)', (await api('POST', `/api/sos/${sos.json.alert.id}/safe`, driver.token)).status === 403);
  const safe = await api('POST', `/api/sos/${sos.json.alert.id}/safe`, rider.token);
  check("sender marks themselves safe -> resolved", safe.status === 200 && safe.json.alert.status === 'resolved');
  check('marking safe twice is refused (409)', (await api('POST', `/api/sos/${sos.json.alert.id}/safe`, rider.token)).status === 409);
  check('no open SOS left', ((await api('GET', '/api/me/sos', rider.token)).json.alerts ?? []).length === 0);

  // ------------------------------------------------ live trip: stall, arrival, auto-complete
  await api('POST', '/api/me/emergency-contacts', approved.token, { name: 'Test Contact', email: `contact-${stamp}@test.greenpath` });
  check('rider books the normal trip', (await api('POST', `/api/trips/${nId}/book`, approved.token, {})).status === 201);
  const started = await api('POST', `/api/trips/${nId}/start`, driver.token);
  check('driver starts the trip', started.status === 200 && started.json.routePath.length >= 2);
  const route = started.json.routePath as { lat: number; lng: number }[];
  const geom = await db.query(`SELECT route_geom IS NOT NULL AS ok FROM trips WHERE id = $1`, [nId]);
  check('PostGIS route geometry stored at trip start', geom.rows[0].ok === true);

  const dWs = await connect(driver.token);
  const rWs = await connect(approved.token);
  const aWs = await connect(admin.token);
  dWs.socket.send(JSON.stringify({ type: 'join', tripId: nId }));
  rWs.socket.send(JSON.stringify({ type: 'join', tripId: nId }));
  aWs.socket.send(JSON.stringify({ type: 'join_admin' }));
  await rWs.waitFor((m) => m.type === 'joined');
  await aWs.waitFor((m) => m.type === 'joined');

  const sendLoc = (tripId: string, p: { lat: number; lng: number }) =>
    dWs.socket.send(JSON.stringify({ type: 'location', tripId, lat: p.lat, lng: p.lng }));

  const mid = route[Math.floor(route.length / 2)];
  for (let i = 0; i < 10; i += 1) {
    sendLoc(nId, { lat: mid.lat + (i % 2 ? 0.00005 : 0), lng: mid.lng });
    await sleep(1100);
  }
  const stallWarn = await rWs.waitFor((m) => m.type === 'safety_alert' && m.alert.kind === 'stall' && m.alert.level === 'warning', 3000);
  const stallAdmin = await aWs.waitFor((m) => m.type === 'safety_alert' && m.alert.kind === 'stall' && m.alert.level === 'admin_alert', 3000);
  check('stopped mid-route: stall warning to the trip room', Boolean(stallWarn), stallWarn?.alert.message);
  check('still stopped: stall admin alert to admins', Boolean(stallAdmin));

  const further = route[Math.min(route.length - 1, Math.floor(route.length / 2) + 3)];
  sendLoc(nId, { lat: further.lat + 0.003, lng: further.lng + 0.003 });
  check('moving again clears the stall', Boolean(await rWs.waitFor((m) => m.type === 'stall_cleared', 3000)));

  await sleep(1100);
  const dest = route[route.length - 1];
  sendLoc(nId, dest);
  const arrived = await rWs.waitFor((m) => m.type === 'trip_arrived', 3000);
  check('reaching the destination: trip_arrived to the room', Boolean(arrived));
  const arrivedRow = await db.query(`SELECT arrived_at FROM trips WHERE id = $1`, [nId]);
  check('arrived_at recorded', arrivedRow.rows[0].arrived_at !== null);
  await sleep(1100);
  sendLoc(nId, dest);

  const auto = await rWs.waitFor((m) => m.type === 'trip_status' && m.status === 'completed', 15000);
  check('nobody pressed Complete: server auto-completes the trip', auto?.autoCompleted === true);
  const autoRow = await db.query(`SELECT status, auto_completed, fare_settled_at FROM trips WHERE id = $1`, [nId]);
  check('trip marked completed + auto_completed, fares settled',
    autoRow.rows[0].status === 'completed' && autoRow.rows[0].auto_completed === true && autoRow.rows[0].fare_settled_at !== null);

  const pg2 = await db.query(
    `SELECT max(abs(ST_Distance(t.route_geom, l.geom) - l.deviation_meters)) AS diff
     FROM trip_locations l JOIN trips t ON t.id = l.trip_id WHERE l.trip_id = $1`,
    [nId],
  );
  check('detector distance matches PostGIS ST_Distance (within 2 m)', Number(pg2.rows[0].diff) < 2, `max diff ${Number(pg2.rows[0].diff).toFixed(2)} m`);

  // ------------------------------------------------ signal lost
  const t2 = await api('POST', '/api/trips', driver.token, {
    vehicleId: dCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(6),
  });
  const t2Id = t2.json.trip.id as string;
  await api('POST', `/api/trips/${t2Id}/start`, driver.token);
  rWs.messages.length = 0;
  dWs.socket.send(JSON.stringify({ type: 'join', tripId: t2Id }));
  await sleep(1100);
  sendLoc(t2Id, FORT);
  const lost = await aWs.waitFor((m) => m.type === 'safety_alert' && m.alert.kind === 'signal_lost' && m.alert.tripId === t2Id, 15000);
  check('driver phone goes silent: signal_lost admin alert', lost?.alert.level === 'admin_alert', lost?.alert.message);
  await sleep(3000);
  const lostCount = await db.query(`SELECT count(*) FROM safety_alerts WHERE trip_id = $1 AND kind = 'signal_lost'`, [t2Id]);
  check('raised once per silence (no repeats)', Number(lostCount.rows[0].count) === 1);
  sendLoc(t2Id, { lat: FORT.lat - 0.001, lng: FORT.lng + 0.001 });
  check('next position: signal_restored', Boolean(await dWs.waitFor((m) => m.type === 'signal_restored' && m.tripId === t2Id, 3000)));

  // ------------------------------------------------ overdue
  const t3 = await api('POST', '/api/trips', driver.token, {
    vehicleId: dCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(7),
  });
  const t3Id = t3.json.trip.id as string;
  await api('POST', `/api/trips/${t3Id}/start`, driver.token);
  await db.query(`UPDATE trips SET started_at = now() - interval '3 hours' WHERE id = $1`, [t3Id]);
  const overdue = await aWs.waitFor((m) => m.type === 'safety_alert' && m.alert.kind === 'overdue' && m.alert.tripId === t3Id, 10000);
  check('trip running far too long: overdue admin alert', Boolean(overdue), overdue?.alert.message);
  await sleep(4500);
  const overdueCount = await db.query(`SELECT count(*) FROM safety_alerts WHERE trip_id = $1 AND kind = 'overdue'`, [t3Id]);
  check('overdue raised once', Number(overdueCount.rows[0].count) === 1);

  // ------------------------------------------------ location data protection
  const track = await api('GET', `/api/admin/trips/${nId}/track`, admin.token);
  check('admin can read the driven GPS track', track.status === 200 && track.json.total >= 12 && track.json.points.length === track.json.total);
  check('driver cannot read the full track (403)', (await api('GET', `/api/admin/trips/${nId}/track`, driver.token)).status === 403);
  await db.query(`UPDATE trips SET completed_at = now() - interval '40 days' WHERE id = $1`, [nId]);
  const purged = await purgeOldLocations(30);
  const left = await db.query(`SELECT count(*) FROM trip_locations WHERE trip_id = $1`, [nId]);
  const kept = await db.query(`SELECT count(*) FROM trip_locations WHERE trip_id = $1`, [t2Id]);
  check('retention deletes GPS pings of trips finished > 30 days ago', purged >= 12 && Number(left.rows[0].count) === 0);
  check('...and keeps pings of current trips', Number(kept.rows[0].count) >= 2);

  // ------------------------------------------------ health
  const health = await api('GET', '/api/health');
  check('health reports db, realtime and the safety monitor',
    health.status === 200 && health.json.db === 'ok' && health.json.realtime.connections >= 3 && Boolean(health.json.safetyMonitor?.lastSweepAt));

  // Tidy up: finish the test trips and close their alerts, so they don't
  // linger on the dashboard's "Open" list.
  await db.query(`UPDATE trips SET status = 'completed', completed_at = now() WHERE id = ANY($1::uuid[])`, [[t2Id, t3Id]]);
  await db.query(
    `UPDATE safety_alerts SET status = 'resolved', resolved_at = now()
     WHERE status <> 'resolved' AND trip_id = ANY($1::uuid[])`,
    [[nId, t2Id, t3Id]],
  );
  for (const ws of [dWs, rWs, aWs]) ws.socket.close();
  await db.end();
  console.log(failures === 0 ? `\nALL CHECKS PASSED (${checks})` : `\n${failures} CHECK(S) FAILED of ${checks}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
