// DEMO DATA for the admin dashboard (dev / review only — never production).
//
//   npm run dev                      (terminal 1, backend running)
//   npx tsx scripts/seed-demo.ts     (terminal 2; BASE_URL=... to override)
//
// Creates @demo.greenpath employees, cars, trips and bookings through the
// real API (so every rule — seat locking, waitlist, route ETAs — runs as
// normal), back-fills a few completed trips over the last 6 days directly
// in SQL (the API rightly refuses departure times in the past), then
// starts one trip and drives it slightly off route so the live map and
// alert inbox have something to show.
//
// Safe to run more than once: accounts are reused, and each run adds
// another day's worth of trips. Remove everything with:
//   npx tsx scripts/seed-demo.ts --clear
//
// Demo admin login for the web dashboard:  admin@demo.greenpath / demo12345
import WebSocket from 'ws';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import 'dotenv/config';
import { distanceToRouteMeters } from '../src/safety/anomaly-detector.js';
import { pool as appPool } from '../src/db/client.js';
import { settleUnsettledTrips } from '../src/wallet/wallet-service.js';
import { recordMissingTripCarbon } from '../src/carbon/carbon-service.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const PASSWORD = 'demo12345';
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const PLACES = {
  fort: { lat: 6.9271, lng: 79.8612 },
  townHall: { lat: 6.9147, lng: 79.8728 },
  borella: { lat: 6.9061, lng: 79.8737 },
  rajagiriya: { lat: 6.9007, lng: 79.8995 },
  slaveIsland: { lat: 6.9219, lng: 79.8561 },
  maradana: { lat: 6.9344, lng: 79.8428 },
};

const PEOPLE = [
  ['admin', 'Dilini Fernando (Admin)'],
  ['kasun', 'Kasun Perera'],
  ['nimali', 'Nimali Silva'],
  ['ruwan', 'Ruwan Jayasinghe'],
  ['sachini', 'Sachini Wijesekara'],
  ['tharindu', 'Tharindu Bandara'],
  ['ishara', 'Ishara Gunawardena'],
  ['malith', 'Malith Rathnayake'],
  ['hiruni', 'Hiruni Senanayake'],
  ['dulani', 'Dulani Herath'],
] as const;

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function clear() {
  const users = await db.query(`SELECT id FROM users WHERE email LIKE '%@demo.greenpath'`);
  const ids = users.rows.map((r) => r.id);
  if (ids.length === 0) return console.log('No demo data found.');
  await db.query(`DELETE FROM emergency_contacts WHERE user_id = ANY($1::uuid[])`, [ids]);
  await db.query(
    `DELETE FROM safety_alerts WHERE raised_by = ANY($1::uuid[])
        OR trip_id IN (SELECT id FROM trips WHERE driver_id = ANY($1::uuid[]))`,
    [ids],
  );
  await db.query(`DELETE FROM trip_locations WHERE trip_id IN (SELECT id FROM trips WHERE driver_id = ANY($1::uuid[]))`, [ids]);
  // The wallet ledger is append-only (a trigger blocks UPDATE/DELETE). This
  // dev-only switch, valid for one transaction, lets --clear remove demo rows.
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL greenpath.allow_ledger_purge = 'on'`);
    const purged = await client.query(
      `DELETE FROM wallet_ledger
        WHERE user_id = ANY($1::uuid[]) OR created_by = ANY($1::uuid[])
           OR trip_id IN (SELECT id FROM trips WHERE driver_id = ANY($1::uuid[]))`,
      [ids],
    );
    await client.query('COMMIT');
    console.log(`Removed ${purged.rowCount} demo wallet entries.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await db.query(
    `DELETE FROM bookings WHERE rider_id = ANY($1::uuid[]) OR trip_id IN (SELECT id FROM trips WHERE driver_id = ANY($1::uuid[]))`,
    [ids],
  );
  // Demo users' own activity entries (a dev-only clean-up; the real log is
  // only trimmed by ACTIVITY_RETENTION_DAYS).
  await db.query(`DELETE FROM activity_log WHERE actor_id = ANY($1::uuid[])`, [ids]);
  await db.query(
    `DELETE FROM safety_preferences WHERE user_id = ANY($1::uuid[])
       OR women_only_decided_by = ANY($1::uuid[])`,
    [ids],
  );
  await db.query(`DELETE FROM trips WHERE driver_id = ANY($1::uuid[])`, [ids]);
  await db.query(`DELETE FROM vehicles WHERE driver_id = ANY($1::uuid[])`, [ids]);
  // OTP / reset-code tables reference users too, if present.
  for (const table of ['email_otps', 'password_resets', 'otp_codes']) {
    await db.query(`DELETE FROM ${table} WHERE user_id = ANY($1::uuid[])`, [ids]).catch(() => undefined);
  }
  await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
  console.log(`Removed ${ids.length} demo accounts and everything they created.`);
}

async function account(key: string, fullName: string) {
  const email = `${key}@demo.greenpath`;
  await api('POST', '/api/auth/register', undefined, { fullName, email, password: PASSWORD, company: 'GreenPath Demo Ltd' });
  // Demo accounts skip the email OTP step.
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (key === 'admin') await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: PASSWORD });
  if (!login.json.token) throw new Error(`Could not log in ${email}: ${JSON.stringify(login.json)}`);
  return { key, token: login.json.token as string, id: (await db.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id };
}

async function vehicleFor(token: string, plate: string, model: string, capacity: number, fuelType: string, vehicleClass: string) {
  const mine = await api('GET', '/api/vehicles/mine', token);
  const existing = mine.json.vehicles?.find((v: any) => v.plate === plate);
  if (existing) {
    await api('PATCH', `/api/vehicles/${existing.id}`, token, { fuelType, vehicleClass });
    return existing.id as string;
  }
  const created = await api('POST', '/api/vehicles', token, { plate, model, capacity, fuelType, vehicleClass });
  return created.json.vehicle.id as string;
}

async function main() {
  if (process.argv.includes('--clear')) {
    await clear();
    return;
  }

  const people: Record<string, Awaited<ReturnType<typeof account>>> = {};
  for (const [key, name] of PEOPLE) people[key] = await account(key, name);
  // Each person's usual Home view (what they'd pick on the "How are you travelling?" sheet).
  for (const key of ['kasun', 'ruwan', 'sachini', 'tharindu']) {
    await db.query(`UPDATE users SET preferred_mode = 'driver' WHERE id = $1`, [people[key].id]);
  }
  for (const key of ['nimali', 'ishara', 'malith', 'hiruni', 'dulani']) {
    await db.query(`UPDATE users SET preferred_mode = 'passenger' WHERE id = $1`, [people[key].id]);
  }
  console.log(`Accounts ready (${PEOPLE.length}). Admin: admin@demo.greenpath / ${PASSWORD}`);

  // Module 4 safety settings: women-only access approved by the admin for
  // five employees (Sachini drives the women-only trip below), one request
  // still waiting (Dulani, shows on Employees), and Nimali shares her
  // rides with her emergency contacts.
  for (const key of ['nimali', 'ishara', 'hiruni', 'sachini', 'admin']) {
    await db.query(
      `INSERT INTO safety_preferences (user_id, women_only_status, women_only_requested_at, women_only_decided_at, women_only_decided_by)
       VALUES ($1, 'approved', now(), now(), $2)
       ON CONFLICT (user_id) DO UPDATE SET women_only_status = 'approved', women_only_decided_by = $2, women_only_decided_at = now()`,
      [people[key].id, people.admin.id],
    );
  }
  await api('POST', '/api/me/safety-preferences/women-only', people.dulani.token, { action: 'request' });
  await api('PATCH', '/api/me/safety-preferences', people.nimali.token, { shareTripsWithContacts: true });
  console.log('Safety settings ready (women-only: 5 approved, Dulani pending; Nimali shares her trips).');

  // Fuel + size pick each vehicle's emission factor (Module 3 carbon).
  const van = await vehicleFor(people.kasun.token, 'ECO-402', 'Toyota HiAce', 14, 'diesel', 'van');
  const axio = await vehicleFor(people.ruwan.token, 'CAB-2231', 'Toyota Axio', 3, 'hybrid', 'car_medium');
  const wagon = await vehicleFor(people.sachini.token, 'CBC-8812', 'Suzuki Wagon R', 3, 'petrol', 'car_small');
  const bus = await vehicleFor(people.tharindu.token, 'NB-7710', 'Ashok Leyland Shuttle', 28, 'diesel', 'bus_small');
  console.log('Vehicles ready (4, with fuel and size for CO2e).');

  // --- Upcoming trips through the real API ---
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const create = async (token: string, vehicleId: string, from: keyof typeof PLACES, to: keyof typeof PLACES, minutes: number, womenOnly = false) => {
    const r = await api('POST', '/api/trips', token, {
      vehicleId, origin: PLACES[from], destination: PLACES[to], departureTime: inMinutes(minutes), womenOnly,
    });
    if (r.status !== 201) throw new Error(`trip create failed: ${JSON.stringify(r.json)}`);
    return r.json.trip.id as string;
  };
  // Shuttles (8+ seats) are scheduled by the admin; the vehicle's owner drives.
  const createShuttle = async (vehicleId: string, from: keyof typeof PLACES, to: keyof typeof PLACES, minutes: number) => {
    const r = await api('POST', '/api/admin/trips', people.admin.token, {
      vehicleId, origin: PLACES[from], destination: PLACES[to], departureTime: inMinutes(minutes), repeat: 'once',
    });
    if (r.status !== 201) throw new Error(`shuttle create failed: ${JSON.stringify(r.json)}`);
    return r.json.tripIds[0] as string;
  };

  const liveTrip = await createShuttle(van, 'fort', 'rajagiriya', 10);
  const eveningTrip = await create(people.ruwan.token, axio, 'townHall', 'borella', 90);
  const womenTrip = await create(people.sachini.token, wagon, 'maradana', 'rajagiriya', 120, true);
  const shuttle = await createShuttle(bus, 'slaveIsland', 'rajagiriya', 24 * 60);

  const book = (who: string, tripId: string) => api('POST', `/api/trips/${tripId}/book`, people[who].token, {});
  for (const who of ['nimali', 'ishara', 'malith', 'hiruni', 'ruwan']) await book(who, liveTrip);
  for (const who of ['nimali', 'malith', 'hiruni', 'ishara']) await book(who, eveningTrip); // 3 seats -> 1 waitlisted
  for (const who of ['hiruni', 'ishara']) await book(who, womenTrip);
  for (const who of ['kasun', 'nimali', 'malith', 'sachini', 'ruwan', 'hiruni']) await book(who, shuttle);
  console.log('Upcoming trips + bookings ready (4 trips, incl. one full with a waitlist).');

  // --- Wallet: a commute allowance from the employer + one demo top-up ---
  const staff = PEOPLE.map(([key]) => people[key].id).filter((id) => id !== people.admin.id);
  await api('POST', '/api/admin/wallet/credit', people.admin.token, {
    userIds: staff, amountCents: 2_000_00, note: 'December commute allowance',
  });
  await api('POST', '/api/wallet/topup', people.nimali.token, { amountCents: 1_000_00 });
  console.log('Wallets ready (LKR 2,000 employer allowance each; Nimali topped up LKR 1,000).');

  // --- History: completed trips (SQL back-fill) ---
  // The last 6 days, plus a few in each of the previous 4 months so the
  // monthly CO2e charts have something to show. Each trip carries real
  // confirmed bookings (the demo has 8 possible passengers, so a shuttle
  // here is never more than 8 full); the server's fare and carbon sweeps
  // then settle them like any completed trip.
  const history: Array<[string, string, number, number]> = [
    // driverKey, vehicleId, daysAgo, capacity
    ['kasun', van, 1, 14], ['ruwan', axio, 1, 3], ['tharindu', bus, 2, 28], ['sachini', wagon, 2, 3],
    ['kasun', van, 3, 14], ['tharindu', bus, 4, 28], ['ruwan', axio, 4, 3], ['kasun', van, 5, 14],
    ['sachini', wagon, 6, 3], ['tharindu', bus, 6, 28],
    ['kasun', van, 33, 14], ['ruwan', axio, 38, 3], ['tharindu', bus, 45, 28],
    ['kasun', van, 64, 14], ['sachini', wagon, 70, 3], ['tharindu', bus, 76, 28],
    ['ruwan', axio, 95, 3], ['kasun', van, 101, 14], ['tharindu', bus, 108, 28],
    ['kasun', van, 126, 14], ['sachini', wagon, 131, 3], ['ruwan', axio, 140, 3],
  ];
  const riderPool = ['nimali', 'ishara', 'malith', 'hiruni', 'dulani', 'kasun', 'ruwan', 'sachini', 'tharindu'];
  let historyIndex = 0;
  for (const [driverKey, vehicleId, daysAgo, capacity] of history) {
    const departure = new Date();
    departure.setDate(departure.getDate() - daysAgo);
    departure.setHours(daysAgo % 2 ? 7 : 17, 30, 0, 0);
    // A different mix of riders each time; women-only rules don't apply
    // to these past trips (none of them were women-only).
    const others = riderPool.filter((k) => k !== driverKey);
    const wanted = capacity <= 3 ? 2 + (historyIndex % 2) : 5 + (historyIndex % 4);
    const riders = Array.from({ length: Math.min(wanted, capacity, others.length) }, (_, i) => others[(historyIndex + i) % others.length]);
    historyIndex += 1;
    const tripId = randomUUID();
    await db.query(
      `INSERT INTO trips (id, vehicle_id, driver_id, origin_lat, origin_lng, destination_lat, destination_lng,
                          departure_time, seat_capacity, seats_booked, status, started_at, completed_at, stops,
                          route_distance_meters, route_time_seconds)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'completed', $8, $8::timestamptz + interval '35 minutes', '[]', 6689, 742)`,
      [tripId, vehicleId, people[driverKey].id, PLACES.fort.lat, PLACES.fort.lng,
       PLACES.rajagiriya.lat, PLACES.rajagiriya.lng, departure, capacity, riders.length],
    );
    for (const [seat, key] of riders.entries()) {
      await db.query(
        `INSERT INTO bookings (id, trip_id, rider_id, seat_number, status, created_at)
         VALUES ($1, $2, $3, $4, 'confirmed', $5::timestamptz - interval '1 day')`,
        [randomUUID(), tripId, people[key].id, seat + 1, departure],
      );
    }
  }
  // Charge their fares and record their CO2e now (the same code the
  // server's 5-minute sweeps run) instead of waiting for the sweeps.
  const settled = await settleUnsettledTrips();
  const carbon = await recordMissingTripCarbon();
  console.log(`History ready (${history.length} completed trips over the last ~5 months; fares settled for ${settled}, CO2e recorded for ${carbon}).`);

  // --- A live trip, drifting off route ---
  await api('POST', `/api/trips/${liveTrip}/start`, people.kasun.token);
  const live = await api('GET', `/api/trips/${liveTrip}/live`, people.kasun.token);
  const path: Array<{ lat: number; lng: number }> = live.json.trip.routePath;
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?token=${people.kasun.token}`);
  await new Promise((r) => ws.on('open', r));
  const send = (p: { lat: number; lng: number }) =>
    ws.send(JSON.stringify({ type: 'location', tripId: liveTrip, lat: p.lat, lng: p.lng, speedMps: 9 }));
  // A few on-route pings, then two ~400 m off route -> a "warning" alert.
  const mid = path[Math.floor(path.length / 3)] ?? PLACES.townHall;
  for (const p of [path[0], path[1] ?? mid, mid]) {
    send(p);
    await sleep(1200);
  }
  // Push ~600 m sideways, in whichever of 8 directions the backend's own
  // detector measures as farthest from the route (a fixed direction can
  // land near another leg of the route and not count as "off route").
  const candidates = Array.from({ length: 8 }, (_, i) => {
    const angle = (i * Math.PI) / 4;
    return { lat: mid.lat + (600 / 111_320) * Math.cos(angle), lng: mid.lng + (600 / 110_500) * Math.sin(angle) };
  });
  const off = candidates.reduce((best, c) =>
    (distanceToRouteMeters(c, path) ?? 0) > (distanceToRouteMeters(best, path) ?? 0) ? c : best,
  );
  console.log(`Off-route point is ${Math.round(distanceToRouteMeters(off, path) ?? 0)} m from the planned route.`);
  send(off);
  await sleep(1200);
  send(off);
  await sleep(800);
  ws.close();

  // A rider presses SOS on the shuttle (not started yet).
  await api('POST', '/api/me/emergency-contacts', people.hiruni.token, { name: 'Amma', phone: '0771234567' });
  await api('POST', '/api/sos', people.hiruni.token, { tripId: womenTrip, location: PLACES.maradana, message: 'Driver asked me to wait in a dark lane' });

  console.log('Live trip ECO-402 started and drifted off route (warning alert); one manual SOS raised.');
  console.log(`\nDone. Open the dashboard and sign in as admin@demo.greenpath / ${PASSWORD}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([db.end(), appPool.end()]));
