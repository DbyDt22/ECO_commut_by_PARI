// Admin dashboard API, end to end against a RUNNING backend:
//   npm run dev                          (terminal 1)
//   npx tsx scripts/admin-smoke-test.ts  (terminal 2; BASE_URL=... to override)
import WebSocket from 'ws';
import pg from 'pg';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const stamp = Date.now();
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
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json };
}

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function signUp(label: string, admin = false) {
  const email = `admin-test-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `Admin Test ${label}`, email, password: 'password123' });
  // Module 4: booking/offering needs a verified work email. Tests skip the
  // OTP email by marking the address verified directly.
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (admin) await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, id: reg.json.user?.id as string };
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const admin = await signUp('admin', true);
  const driver = await signUp('driver');
  const rider = await signUp('rider');

  // Everything admin-only.
  for (const path of ['/api/admin/overview', '/api/admin/trips', '/api/admin/live', '/api/admin/vehicles', '/api/admin/employees']) {
    check(`non-admin blocked from ${path} (403)`, (await api('GET', path, rider.token)).status === 403);
  }
  check('no token -> 401', (await api('GET', '/api/admin/overview')).status === 401);

  const before = (await api('GET', '/api/admin/overview', admin.token)).json.overview;
  check('overview loads', !!before && Array.isArray(before.last7Days) && before.last7Days.length === 7);

  // Set up a trip today with a booking.
  const vehicle = await api('POST', '/api/vehicles', driver.token, { plate: `ADM-${stamp % 10000}`, model: 'Toyota HiAce', capacity: 4 });
  const vehicleId = vehicle.json.vehicle.id as string;
  const departure = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const trip = await api('POST', '/api/trips', driver.token, { vehicleId, origin: FORT, destination: RAJAGIRIYA, departureTime: departure });
  const tripId = trip.json.trip.id as string;
  await api('POST', `/api/trips/${tripId}/book`, rider.token, {});

  const after = (await api('GET', '/api/admin/overview', admin.token)).json.overview;
  const sameDay = new Date(departure).toDateString() === new Date().toDateString();
  if (sameDay) {
    check('overview: today trips +1', after.today.trips === before.today.trips + 1, `${before.today.trips} -> ${after.today.trips}`);
    check('overview: today seats booked +1', after.today.seatsBooked === before.today.seatsBooked + 1);
  }
  check('overview: bookings today +1', after.bookingsToday === before.bookingsToday + 1);
  check('overview: active vehicles +1', after.activeVehicles === before.activeVehicles + 1);

  // Trips list + filters + detail.
  const all = await api('GET', '/api/admin/trips', admin.token);
  check('trips list includes the trip', all.json.trips?.some((t: any) => t.id === tripId));
  const bySearch = await api('GET', `/api/admin/trips?search=ADM-${stamp % 10000}`, admin.token);
  check('search by plate finds exactly it', bySearch.json.trips?.length === 1 && bySearch.json.trips[0].id === tripId);
  const byStatus = await api('GET', '/api/admin/trips?status=completed', admin.token);
  check('status filter excludes it', !byStatus.json.trips?.some((t: any) => t.id === tripId));
  const detail = await api('GET', `/api/admin/trips/${tripId}`, admin.token);
  check('trip detail has passenger + driver', detail.json.passengers?.length === 1 && detail.json.trip?.driverName === 'Admin Test driver');
  check('bad trip id -> 404', (await api('GET', '/api/admin/trips/nope', admin.token)).status === 404);

  // Live map: start + one ping.
  await api('POST', `/api/trips/${tripId}/start`, driver.token);
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?token=${driver.token}`);
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'location', tripId, ...FORT }));
  await sleep(600);
  const live = await api('GET', '/api/admin/live', admin.token);
  const liveTrip = live.json.trips?.find((t: any) => t.id === tripId);
  check('live map lists the running trip with a position', !!liveTrip?.lastLocation && liveTrip.routePath.length >= 2);
  ws.close();
  check("a running trip can't be cancelled (409)", (await api('POST', `/api/admin/trips/${tripId}/cancel`, admin.token)).status === 409);

  // Cancel a scheduled trip: bookings cancelled too.
  const trip2 = await api('POST', '/api/trips', driver.token, {
    vehicleId, origin: FORT, destination: RAJAGIRIYA, departureTime: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
  });
  const trip2Id = trip2.json.trip.id as string;
  await api('POST', `/api/trips/${trip2Id}/book`, rider.token, {});
  const cancel = await api('POST', `/api/admin/trips/${trip2Id}/cancel`, admin.token);
  check('admin cancels a scheduled trip', cancel.status === 200 && cancel.json.cancelledBookings === 1);
  const riderBookings = await api('GET', '/api/bookings/mine', rider.token);
  check("rider's booking on it is now cancelled",
    riderBookings.json.bookings?.find((b: any) => b.trip.id === trip2Id)?.status === 'cancelled');
  check('cancelling twice (409)', (await api('POST', `/api/admin/trips/${trip2Id}/cancel`, admin.token)).status === 409);

  // Fleet.
  const vehicles = await api('GET', '/api/admin/vehicles', admin.token);
  const v = vehicles.json.vehicles?.find((x: any) => x.id === vehicleId);
  check('fleet lists the vehicle with owner + trip counts', v?.ownerName === 'Admin Test driver' && v?.tripsTotal === 2);
  check('isActive must be boolean (400)', (await api('POST', `/api/admin/vehicles/${vehicleId}/active`, admin.token, { isActive: 'no' })).status === 400);
  check('deactivate vehicle', (await api('POST', `/api/admin/vehicles/${vehicleId}/active`, admin.token, { isActive: false })).status === 200);
  const blocked = await api('POST', '/api/trips', driver.token, {
    vehicleId, origin: FORT, destination: RAJAGIRIYA, departureTime: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
  });
  check('deactivated vehicle cannot publish new trips', blocked.status === 400 || blocked.status === 403, `${blocked.status}`);
  await api('POST', `/api/admin/vehicles/${vehicleId}/active`, admin.token, { isActive: true });

  // Employees.
  const emp = await api('GET', `/api/admin/employees?search=admin-test-driver-${stamp}`, admin.token);
  const e = emp.json.employees?.[0];
  check('employee search finds the driver with counts', emp.json.employees?.length === 1 && e.vehicles === 1 && e.tripsDriven >= 1);
  check("can't change own role (409)", (await api('POST', `/api/admin/employees/${admin.id}/role`, admin.token, { role: 'rider' })).status === 409);
  check('invalid role (400)', (await api('POST', `/api/admin/employees/${rider.id}/role`, admin.token, { role: 'driver' })).status === 400);
  check('promote rider to admin', (await api('POST', `/api/admin/employees/${rider.id}/role`, admin.token, { role: 'admin' })).status === 200);
  check('new admin can now open the dashboard', (await api('GET', '/api/admin/overview', rider.token)).status === 200);
  check('demote them back', (await api('POST', `/api/admin/employees/${rider.id}/role`, admin.token, { role: 'rider' })).status === 200);
  check('demoted user is blocked again (403)', (await api('GET', '/api/admin/overview', rider.token)).status === 403);

  // Scheduling shuttles (admins only; the vehicle's owner drives).
  const busOwner = await signUp('busowner');
  const bus = await api('POST', '/api/vehicles', busOwner.token, { plate: `BUS-${stamp % 10000}`, model: 'Ashok Leyland', capacity: 20 });
  const busId = bus.json.vehicle.id as string;
  const inDays = (days: number) => new Date(Date.now() + days * 24 * 3600 * 1000 + 3600 * 1000).toISOString();
  const shuttleBody = (extra: Record<string, unknown> = {}) => ({
    vehicleId: busId, origin: FORT, destination: RAJAGIRIYA, departureTime: inDays(0), utcOffsetMinutes: 330, ...extra,
  });
  check("the bus owner can't schedule a shuttle in the app (403)",
    (await api('POST', '/api/trips', busOwner.token, shuttleBody())).status === 403);
  check('non-admin blocked from scheduling shuttles (403)',
    (await api('POST', '/api/admin/trips', busOwner.token, shuttleBody())).status === 403);
  check('a 4-seat car is not a shuttle (400)',
    (await api('POST', '/api/admin/trips', admin.token, shuttleBody({ vehicleId }))).status === 400);
  check('a departure in the past is refused (400)',
    (await api('POST', '/api/admin/trips', admin.token, shuttleBody({ departureTime: new Date(Date.now() - 60_000).toISOString() }))).status === 400);
  const once = await api('POST', '/api/admin/trips', admin.token, shuttleBody());
  check('admin schedules a one-off shuttle (201, 1 trip, owner drives)',
    once.status === 201 && once.json.created === 1 && /Admin Test busowner/.test(once.json.message), once.json.message);
  const weekdays = await api('POST', '/api/admin/trips', admin.token, shuttleBody({ departureTime: inDays(1), repeat: 'weekdays' }));
  check('weekdays repeat creates the 10 weekdays in the next 2 weeks', weekdays.json.created === 10, `${weekdays.json.created}`);
  const daily = await api('POST', '/api/admin/trips', admin.token, shuttleBody({ departureTime: inDays(2), repeat: 'daily' }));
  check('daily repeat creates 14 trips', daily.json.created === 14, `${daily.json.created}`);
  check('invalid repeat (400)', (await api('POST', '/api/admin/trips', admin.token, shuttleBody({ repeat: 'monthly' }))).status === 400);
  const ownerTrips = (await api('GET', '/api/trips/mine', busOwner.token)).json.trips ?? [];
  check("the driver sees all 25 scheduled shuttles in My trips", ownerTrips.length === 25, `${ownerTrips.length}`);
  const seatMap = (await api('GET', `/api/trips/${once.json.tripIds[0]}/seats`, rider.token)).json.seats;
  check('the shuttle uses the bus capacity (20 seats)', seatMap?.seatCapacity === 20);
  // Keep the dashboard tidy: these test shuttles have no bookings.
  await db.query('DELETE FROM trips WHERE vehicle_id = $1', [busId]);

  await api('POST', `/api/trips/${tripId}/complete`, driver.token);
  await db.end();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
