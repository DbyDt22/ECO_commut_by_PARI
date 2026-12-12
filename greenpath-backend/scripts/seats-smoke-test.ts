// Shuttle seat map + group bookings, end to end against a RUNNING backend:
//   npm run dev                          (terminal 1)
//   npx tsx scripts/seats-smoke-test.ts  (terminal 2; BASE_URL=... to override)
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

async function signUp(label: string, admin = false) {
  const email = `seats-${label}-${stamp}@test.greenpath`;
  await api('POST', '/api/auth/register', undefined, { fullName: `Seats ${label}`, email, password: 'password123' });
  if (admin) {
    const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
    await db.end();
  }
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return login.json.token as string;
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const inHours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();

async function main() {
  const driver = await signUp('driver');
  const admin = await signUp('admin', true);
  const [a, b, c, d, e] = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((label) => signUp(label)));

  // Shuttles are scheduled by an admin; the van's owner drives.
  const van = await api('POST', '/api/vehicles', driver, { plate: `SVN-${stamp % 10000}`, model: 'Toyota HiAce', capacity: 14 });
  const trip = await api('POST', '/api/admin/trips', admin, {
    vehicleId: van.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(2),
  });
  const tripId = trip.json.tripIds[0] as string;

  // --- seat map ---
  const empty = await api('GET', `/api/trips/${tripId}/seats`, a);
  check('seat map loads: 14 seats, none taken',
    empty.status === 200 && empty.json.seats?.seatCapacity === 14 && empty.json.seats?.takenSeats.length === 0);
  check('seat map needs sign-in (401)', (await api('GET', `/api/trips/${tripId}/seats`)).status === 401);
  check('seat map for a bad id (404)', (await api('GET', '/api/trips/nope/seats', a)).status === 404);

  // --- picking seats ---
  const pickTwo = await api('POST', `/api/trips/${tripId}/book`, a, { seats: [6, 5] });
  check('book 2 picked seats (201)', pickTwo.status === 201, `${pickTwo.status}`);
  check('booking holds exactly those seats', JSON.stringify(pickTwo.json.seatNumbers) === '[5,6]', JSON.stringify(pickTwo.json.seatNumbers));

  const afterPick = (await api('GET', `/api/trips/${tripId}/seats`, b)).json.seats;
  check('seat map now shows 5 and 6 taken', JSON.stringify(afterPick?.takenSeats) === '[5,6]' && afterPick?.seatsBooked === 2);

  check('a seat someone already holds -> 409',
    (await api('POST', `/api/trips/${tripId}/book`, b, { seats: [6, 7] })).status === 409);
  check('a seat that does not exist (15 on a 14-seater) -> 400',
    (await api('POST', `/api/trips/${tripId}/book`, b, { seats: [15] })).status === 400);
  check('the same seat twice -> 400',
    (await api('POST', `/api/trips/${tripId}/book`, b, { seats: [3, 3] })).status === 400);
  check('more than 6 seats -> 400',
    (await api('POST', `/api/trips/${tripId}/book`, b, { seatCount: 7 })).status === 400);
  check('seatCount that disagrees with seats -> 400',
    (await api('POST', `/api/trips/${tripId}/book`, b, { seats: [1], seatCount: 2 })).status === 400);

  // --- auto-assigned group ---
  const group = await api('POST', `/api/trips/${tripId}/book`, b, { seatCount: 3 });
  const groupSeats: number[] = group.json.seatNumbers ?? [];
  check('book a group of 3 without picking (201)', group.status === 201 && groupSeats.length === 3, JSON.stringify(groupSeats));
  check('the group is seated together, next to the existing block',
    groupSeats.length === 3 && groupSeats[2] - groupSeats[0] === 2 && !groupSeats.some((s) => s === 5 || s === 6),
    JSON.stringify(groupSeats));
  const counted = (await api('GET', `/api/trips/${tripId}/seats`, c)).json.seats;
  check('seats booked counts every seat in every group (2 + 3 = 5)', counted?.seatsBooked === 5);

  const mine = (await api('GET', '/api/bookings/mine', b)).json.bookings?.find((x: any) => x.trip.id === tripId);
  check('My bookings shows the group seats', mine?.seatCount === 3 && mine?.seatNumbers?.length === 3 && mine?.trip?.seatCapacity === 14);
  const pax = (await api('GET', `/api/trips/${tripId}/passengers`, driver)).json.passengers ?? [];
  check('driver sees each booking with its seats', pax.some((p: any) => p.seatCount === 3 && p.seatNumbers.length === 3));

  // --- waitlisted group on a small car ---
  const car = await api('POST', '/api/vehicles', driver, { plate: `SCR-${stamp % 10000}`, model: 'Toyota Axio', capacity: 3 });
  const small = await api('POST', '/api/trips', driver, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(3),
  });
  const smallId = small.json.trip.id as string;
  const cBooking = await api('POST', `/api/trips/${smallId}/book`, c, { seatCount: 2 });
  check('group of 2 fits in a 3-seat car (201)', cBooking.status === 201);
  const dBooking = await api('POST', `/api/trips/${smallId}/book`, d, { seatCount: 2 });
  check("a group of 2 that doesn't fit is waitlisted whole (202)",
    dBooking.status === 202 && dBooking.json.seatCount === 2);
  check('a single seat still fits in the last seat (201)',
    (await api('POST', `/api/trips/${smallId}/book`, e, {})).status === 201);

  await api('POST', `/api/bookings/${cBooking.json.bookingId}/cancel`, c);
  const dMine = (await api('GET', '/api/bookings/mine', d)).json.bookings?.find((x: any) => x.trip.id === smallId);
  check('cancelling the group of 2 frees both seats and promotes the waiting group',
    dMine?.status === 'confirmed' && dMine?.seatNumbers?.length === 2, `${dMine?.status} ${JSON.stringify(dMine?.seatNumbers)}`);
  const smallSeats = (await api('GET', `/api/trips/${smallId}/seats`, a)).json.seats;
  check('small car is exactly full again (3 of 3)',
    smallSeats?.seatsBooked === 3 && smallSeats?.takenSeats.length === 3);

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
