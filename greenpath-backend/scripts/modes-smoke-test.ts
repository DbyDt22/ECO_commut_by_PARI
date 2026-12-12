// Passenger / Driver travel modes, end to end against a RUNNING backend:
//   npm run dev                          (terminal 1)
//   npx tsx scripts/modes-smoke-test.ts  (terminal 2; BASE_URL=... to override)
//
// Model: there is no rider/driver choice at sign-up any more. Every
// employee can both book seats and offer seats; "preferred mode" is only
// the Home screen's default view. Admin is still never self-selectable.
// Shuttle trips (8+ seats) are scheduled only by admins.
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
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json };
}

async function signUp(label: string, extra: Record<string, unknown> = {}) {
  const email = `modes-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, {
    fullName: `Modes ${label}`,
    email,
    password: 'password123',
    ...extra,
  });
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  // Module 4: booking/offering needs a verified work email. Tests skip the
  // OTP email by marking the address verified directly.
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  await db.end();
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, user: reg.json.user };
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const inHours = (h: number) => new Date(Date.now() + h * 60 * 60 * 1000).toISOString();

async function main() {
  const amal = await signUp('amal'); // will drive
  const nimali = await signUp('nimali'); // will ride
  const kasun = await signUp('kasun'); // also drives
  const ruwan = await signUp('ruwan'); // joins the waitlist
  const sneaky = await signUp('sneaky', { role: 'admin' });

  // --- sign-up + mode ---
  check('new sign-up is a normal employee (not admin)', amal.user?.role !== 'admin', amal.user?.role);
  check('admin cannot be self-selected', sneaky.user?.role !== 'admin', sneaky.user?.role);
  check('new account has no travel mode yet (app shows the chooser)', amal.user?.preferredMode === null);

  check('invalid mode rejected (400)', (await api('PATCH', '/api/auth/me/mode', amal.token, { mode: 'pilot' })).status === 400);
  const setDriver = await api('PATCH', '/api/auth/me/mode', amal.token, { mode: 'driver' });
  check('choose Driver mode (200)', setDriver.status === 200 && setDriver.json.user?.preferredMode === 'driver');
  await api('PATCH', '/api/auth/me/mode', nimali.token, { mode: 'passenger' });
  const me = await api('GET', '/api/auth/me', nimali.token);
  check('mode is remembered on /api/auth/me', me.json.user?.preferredMode === 'passenger');
  check('mode needs sign-in (401)', (await api('PATCH', '/api/auth/me/mode', undefined, { mode: 'driver' })).status === 401);

  // --- any employee can drive ---
  check('capacity 61 rejected (400)', (await api('POST', '/api/vehicles', amal.token, { plate: 'A', capacity: 61 })).status === 400);
  const car = await api('POST', '/api/vehicles', amal.token, { plate: `CAA-${stamp % 10000}`, model: 'Toyota HiAce', capacity: 2 });
  check('any employee can add a vehicle (201)', car.status === 201);
  // Nimali chose Passenger, but she can still drive if she wants to.
  const nimaliCar = await api('POST', '/api/vehicles', nimali.token, { plate: `CAN-${stamp % 10000}`, capacity: 3 });
  check('passenger-mode employee can ALSO add a vehicle (201)', nimaliCar.status === 201);
  const kasunCar = await api('POST', '/api/vehicles', kasun.token, { plate: `CAK-${stamp % 10000}`, capacity: 3 });

  const trip = await api('POST', '/api/trips', amal.token, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1),
  });
  check('publish a trip (201)', trip.status === 201);
  const tripId = trip.json.trip.id as string;
  const kasunTrip = await api('POST', '/api/trips', kasun.token, {
    vehicleId: kasunCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(2),
  });
  const kasunTripId = kasunTrip.json.trip.id as string;

  check("can't publish with someone else's vehicle (403)",
    (await api('POST', '/api/trips', amal.token, {
      vehicleId: kasunCar.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1),
    })).status === 403);
  check('published trip in My trips', (await api('GET', '/api/trips/mine', amal.token)).json.trips?.some((t: any) => t.id === tripId));

  // --- booking ---
  const q = `originLat=${FORT.lat}&originLng=${FORT.lng}&destinationLat=${RAJAGIRIYA.lat}&destinationLng=${RAJAGIRIYA.lng}`;
  check('others find the trip', (await api('GET', `/api/trips/search?${q}`, nimali.token)).json.trips?.some((t: any) => t.id === tripId));
  check("driver's own trip hidden from their search",
    !(await api('GET', `/api/trips/search?${q}`, amal.token)).json.trips?.some((t: any) => t.id === tripId));
  check("can't book own trip (409)", (await api('POST', `/api/trips/${tripId}/book`, amal.token, {})).status === 409);

  // --- Passenger ride type: Carpool vs Shuttle ---
  check('new account has no ride type yet (app shows the sheet)', nimali.user?.preferredRideType === null);
  check('invalid ride type rejected (400)',
    (await api('PATCH', '/api/auth/me/ride-type', nimali.token, { rideType: 'bike' })).status === 400);
  const setShuttle = await api('PATCH', '/api/auth/me/ride-type', nimali.token, { rideType: 'shuttle' });
  check('choose Shuttle (200)', setShuttle.status === 200 && setShuttle.json.user?.preferredRideType === 'shuttle');
  check('ride type remembered on /api/auth/me',
    (await api('GET', '/api/auth/me', nimali.token)).json.user?.preferredRideType === 'shuttle');

  const van = await api('POST', '/api/vehicles', kasun.token, { plate: `VAN-${stamp % 10000}`, model: 'Toyota HiAce', capacity: 14 });
  const selfShuttle = await api('POST', '/api/trips', kasun.token, {
    vehicleId: van.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1.5),
  });
  check("an employee can't publish a shuttle trip themselves (403)", selfShuttle.status === 403, `${selfShuttle.status}`);

  // The admin schedules it instead; Kasun (the van's owner) drives.
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [`modes-sneaky-${stamp}@test.greenpath`]);
  await db.end();
  const shuttleTrip = await api('POST', '/api/admin/trips', sneaky.token, {
    vehicleId: van.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1.5),
  });
  const shuttleId = shuttleTrip.json.tripIds?.[0] as string;
  const onlyShuttles = (await api('GET', `/api/trips/search?${q}&rideType=shuttle`, nimali.token)).json.trips ?? [];
  const onlyCarpools = (await api('GET', `/api/trips/search?${q}&rideType=carpool`, nimali.token)).json.trips ?? [];
  const both = (await api('GET', `/api/trips/search?${q}`, nimali.token)).json.trips ?? [];
  check('rideType=shuttle finds the 14-seat van, not the 2-seat car',
    onlyShuttles.some((t: any) => t.id === shuttleId) && !onlyShuttles.some((t: any) => t.id === tripId));
  check('rideType=carpool finds the car, not the van',
    onlyCarpools.some((t: any) => t.id === tripId) && !onlyCarpools.some((t: any) => t.id === shuttleId));
  check('every result is labelled with the right ride type',
    onlyShuttles.every((t: any) => t.rideType === 'shuttle' && t.seatCapacity >= 8) &&
    onlyCarpools.every((t: any) => t.rideType === 'carpool' && t.seatCapacity < 8));
  check('no rideType = both kinds', both.some((t: any) => t.id === tripId) && both.some((t: any) => t.id === shuttleId));
  check('invalid rideType in search (400)', (await api('GET', `/api/trips/search?${q}&rideType=bike`, nimali.token)).status === 400);
  check("driver books someone else's trip (201)", (await api('POST', `/api/trips/${kasunTripId}/book`, amal.token, {})).status === 201);

  check('passenger 1 booked (201)', (await api('POST', `/api/trips/${tripId}/book`, nimali.token, {})).status === 201);
  check('passenger 2 booked (201)', (await api('POST', `/api/trips/${tripId}/book`, kasun.token, {})).status === 201);
  check('3rd person on a 2-seat trip is waitlisted (202)', (await api('POST', `/api/trips/${tripId}/book`, ruwan.token, {})).status === 202);

  // --- driver Home: requests + summary ---
  const passengers = await api('GET', `/api/trips/${tripId}/passengers`, amal.token);
  const list = passengers.json.passengers ?? [];
  check('driver sees 2 confirmed + 1 waiting', list.filter((p: any) => p.status === 'confirmed').length === 2 &&
    list.filter((p: any) => p.status === 'waitlisted').length === 1, `${list.length} rows`);
  check('waiting passenger has position 1', list.find((p: any) => p.status === 'waitlisted')?.waitlistPosition === 1);
  check('passenger names shown', list.some((p: any) => p.riderName === 'Modes nimali'));
  check("a passenger can't see the passenger list (403)", (await api('GET', `/api/trips/${tripId}/passengers`, nimali.token)).status === 403);

  const summary = await api('GET', '/api/driver/summary', amal.token);
  const s = summary.json.summary;
  check('weekly summary counts the trip', s?.trips >= 1 && s?.seatCapacity >= 2, JSON.stringify(s));
  check('weekly summary shows the waiting request', s?.waitingRequests === 1);
  check('fill percent is real (2 of 2 seats = 100%)', s?.fillPercent === 100 || s?.trips > 1, `${s?.fillPercent}%`);
  const empty = await api('GET', '/api/driver/summary', ruwan.token);
  check('someone who never drove gets an empty summary, not an error',
    empty.status === 200 && empty.json.summary?.trips === 0 && empty.json.summary?.fillPercent === null);

  const live = await api('GET', `/api/trips/${tripId}/live`, nimali.token);
  check('live snapshot has seat counts', live.json.trip?.seatsBooked === 2 && live.json.trip?.seatCapacity === 2);

  // --- full drive still works for a "rider"-role account ---
  const start = await api('POST', `/api/trips/${tripId}/start`, amal.token);
  check('employee starts their trip (no driver role needed)', start.status === 200);
  check('someone else cannot complete it (403)', (await api('POST', `/api/trips/${tripId}/complete`, kasun.token)).status === 403);
  check('driver completes it', (await api('POST', `/api/trips/${tripId}/complete`, amal.token)).status === 200);

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
