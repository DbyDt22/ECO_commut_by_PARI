// Module 3 wallet, end to end against a RUNNING backend:
//   npm run dev                           (terminal 1)
//   npx tsx scripts/wallet-smoke-test.ts  (terminal 2; BASE_URL=... to override)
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
  const email = `wallet-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `Wallet ${label}`, email, password: 'password123' });
  // Module 4: booking/offering needs a verified work email. Tests skip the
  // OTP email by marking the address verified directly.
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (admin) await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, id: reg.json.user?.id as string };
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const BORELLA = { lat: 6.9061, lng: 79.8737 };
const inHours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();
const balance = async (token: string) => (await api('GET', '/api/wallet', token)).json.balanceCents as number;

async function main() {
  const admin = await signUp('admin', true);
  const driver = await signUp('driver');
  const a = await signUp('a');
  const b = await signUp('b');
  const broke = await signUp('broke');

  // --- empty wallet + top-ups ---
  const empty = await api('GET', '/api/wallet', a.token);
  check('new wallet starts at 0 LKR', empty.status === 200 && empty.json.balanceCents === 0 && empty.json.currency === 'LKR');
  check('wallet needs sign-in (401)', (await api('GET', '/api/wallet')).status === 401);
  check('top-up below LKR 100 rejected (400)', (await api('POST', '/api/wallet/topup', a.token, { amountCents: 50_00 })).status === 400);
  check('top-up above LKR 50,000 rejected (400)', (await api('POST', '/api/wallet/topup', a.token, { amountCents: 50_001_00 })).status === 400);
  check('fractional cents rejected (400)', (await api('POST', '/api/wallet/topup', a.token, { amountCents: 1000.5 })).status === 400);
  const top = await api('POST', '/api/wallet/topup', a.token, { amountCents: 2_000_00 });
  check('top up LKR 2,000 (201)', top.status === 201 && top.json.balanceCents === 2_000_00);
  await api('POST', '/api/wallet/topup', a.token, { amountCents: 50_000_00 });
  const overCap = await api('POST', '/api/wallet/topup', a.token, { amountCents: 50_000_00 });
  check('daily top-up cap (LKR 100,000) enforced', overCap.status === 400 && /Daily/.test(overCap.json.message ?? ''), overCap.json.message);

  // --- employer credit ---
  check('non-admin cannot credit (403)', (await api('POST', '/api/admin/wallet/credit', a.token, { all: true, amountCents: 100 })).status === 403);
  check('credit needs a target (400)', (await api('POST', '/api/admin/wallet/credit', admin.token, { amountCents: 100 })).status === 400);
  const credit = await api('POST', '/api/admin/wallet/credit', admin.token, { userIds: [b.id], amountCents: 1_500_00, note: 'December commute allowance' });
  check('admin credits one employee LKR 1,500', credit.status === 201 && credit.json.credited === 1);
  check("b's balance is LKR 1,500", (await balance(b.token)) === 1_500_00);
  const bWallet = await api('GET', '/api/wallet', b.token);
  check('credit shows in history with the note and who gave it',
    bWallet.json.transactions?.[0]?.kind === 'employer_credit' && bWallet.json.transactions[0].note === 'December commute allowance' &&
    bWallet.json.transactions[0].createdByName === 'Wallet admin');

  // --- a trip with one detouring passenger ---
  const car = await api('POST', '/api/vehicles', driver.token, { plate: `WAL-${stamp % 10000}`, model: 'Toyota Axio', capacity: 3 });
  const trip = await api('POST', '/api/trips', driver.token, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1),
  });
  const tripId = trip.json.trip.id as string;
  check('a books with no custom stops', (await api('POST', `/api/trips/${tripId}/book`, a.token, {})).status === 201);
  const custom = await api('POST', `/api/trips/${tripId}/book`, b.token, {
    pickup: { lat: 6.9125, lng: 79.8665 }, dropoff: BORELLA, detourLimitMeters: 20000,
  });
  check('b books with a custom pickup + drop-off', custom.status === 201, custom.json.message);

  const est = await api('GET', `/api/trips/${tripId}/fare`, a.token);
  check('fare estimate visible to a passenger', est.status === 200 && est.json.estimate === true && est.json.settled === false);
  check('passenger only sees their own share', est.json.fare?.riders?.length === 1 && est.json.fare.passengerCount === 2);
  const driverView = await api('GET', `/api/trips/${tripId}/fare`, driver.token);
  const shares = driverView.json.fare?.riders ?? [];
  check('driver sees both passengers by name', shares.length === 2 && shares.some((r: any) => r.riderName === 'Wallet b'));
  const shareA = shares.find((r: any) => r.riderId === a.id);
  const shareB = shares.find((r: any) => r.riderId === b.id);
  check('the detouring passenger pays more than the one on the normal route', shareB.totalCents > shareA.totalCents,
    `a ${shareA.totalCents} vs b ${shareB.totalCents}`);
  check('base shares are equal (driver included)', Math.abs(shareA.baseCents - shareB.baseCents) <= 1 &&
    Math.abs(shareA.baseCents - driverView.json.fare.driverShareCents) <= 1);
  check('a pays no detour', shareA.detourCents === 0);
  check('split adds up exactly (driver + passengers = total)',
    driverView.json.fare.driverShareCents + shareA.totalCents + shareB.totalCents === driverView.json.fare.totalCents);
  check('Shapley comparison is computed and also adds up',
    driverView.json.fare.shapleyComputed && driverView.json.fare.driverShareCents + shareA.shapleyTotalCents + shareB.shapleyTotalCents === driverView.json.fare.totalCents);
  check('outsider cannot see the fare (403)', (await api('GET', `/api/trips/${tripId}/fare`, broke.token)).status === 403);
  const upcoming = (await api('GET', '/api/wallet', a.token)).json.upcoming ?? [];
  check("upcoming ride estimate appears in a's wallet", upcoming.some((u: any) => u.tripId === tripId && u.estimateCents === shareA.totalCents));

  // --- complete -> settle ---
  const aBefore = await balance(a.token);
  const bBefore = await balance(b.token);
  const dBefore = await balance(driver.token);
  await api('POST', `/api/trips/${tripId}/start`, driver.token);
  // Once started, the fare uses the real planned road route; the earlier
  // number was an estimate. Re-read the actual split before completing.
  const actual = (await api('GET', `/api/trips/${tripId}/fare`, driver.token)).json.fare;
  const estTotal = driverView.json.fare.totalCents;
  check('estimate is close to the actual cost (within 25%)', Math.abs(actual.totalCents - estTotal) / actual.totalCents <= 0.25,
    `estimate ${estTotal}, actual ${actual.totalCents}`);
  const actualA = actual.riders.find((r: any) => r.riderId === a.id);
  const actualB = actual.riders.find((r: any) => r.riderId === b.id);
  shareA.totalCents = actualA.totalCents;
  shareB.totalCents = actualB.totalCents;
  const done = await api('POST', `/api/trips/${tripId}/complete`, driver.token);
  check('completing the trip reports the fare total', done.status === 200 && done.json.fareTotalCents === actual.totalCents);
  check('a charged their share', (await balance(a.token)) === aBefore - shareA.totalCents);
  check('b charged their (bigger) share', (await balance(b.token)) === bBefore - shareB.totalCents);
  check('driver reimbursed both shares', (await balance(driver.token)) === dBefore + shareA.totalCents + shareB.totalCents);
  const settledView = await api('GET', `/api/trips/${tripId}/fare`, a.token);
  check('fare now shows as settled, not an estimate', settledView.json.settled === true && settledView.json.estimate === false);

  // --- idempotency ---
  const retry = await api('POST', `/api/admin/trips/${tripId}/settle`, admin.token);
  check('settling again does nothing (no double charge)', retry.status === 200 && retry.json.alreadySettled === true);
  check("a's balance unchanged after retry", (await balance(a.token)) === aBefore - shareA.totalCents);
  const rows = await db.query(`SELECT kind, count(*) FROM wallet_ledger WHERE trip_id = $1 GROUP BY kind ORDER BY kind`, [tripId]);
  check('exactly 2 fares + 2 earnings in the ledger', JSON.stringify(rows.rows.map((r) => [r.kind, Number(r.count)])) === JSON.stringify([['ride_earning', 2], ['ride_fare', 2]]));

  // --- append-only ledger ---
  let updateBlocked = false;
  let deleteBlocked = false;
  try { await db.query(`UPDATE wallet_ledger SET amount_cents = 1 WHERE trip_id = $1`, [tripId]); } catch { updateBlocked = true; }
  try { await db.query(`DELETE FROM wallet_ledger WHERE trip_id = $1`, [tripId]); } catch { deleteBlocked = true; }
  check('ledger refuses UPDATE (append-only)', updateBlocked);
  check('ledger refuses DELETE (append-only)', deleteBlocked);

  // --- negative balance blocks new bookings ---
  const trip2 = await api('POST', '/api/trips', driver.token, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(2),
  });
  const trip2Id = trip2.json.trip.id as string;
  check('zero balance can still book (charged after the ride)', (await api('POST', `/api/trips/${trip2Id}/book`, broke.token, {})).status === 201);
  await api('POST', `/api/trips/${trip2Id}/start`, driver.token);
  await api('POST', `/api/trips/${trip2Id}/complete`, driver.token);
  const brokeBalance = await balance(broke.token);
  check('after the ride the balance is negative', brokeBalance < 0, `${brokeBalance}`);
  const trip3 = await api('POST', '/api/trips', driver.token, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(3),
  });
  const blocked = await api('POST', `/api/trips/${trip3.json.trip.id}/book`, broke.token, {});
  check('negative balance blocks new bookings (409, code wallet_negative)', blocked.status === 409 && blocked.json.code === 'wallet_negative' && /Top up/.test(blocked.json.message ?? ''), blocked.json.message);
  await api('POST', '/api/wallet/topup', broke.token, { amountCents: 500_00 });
  check('after topping up, booking works again', (await api('POST', `/api/trips/${trip3.json.trip.id}/book`, broke.token, {})).status === 201);

  // --- admin views ---
  const adminWallet = await api('GET', '/api/admin/wallet', admin.token);
  check('admin wallet summary + transactions load', adminWallet.status === 200 &&
    adminWallet.json.summary.thisMonth.faresCents > 0 && adminWallet.json.transactions.length > 0);
  check('non-admin blocked from admin wallet (403)', (await api('GET', '/api/admin/wallet', a.token)).status === 403);
  const emp = await api('GET', `/api/admin/employees?search=wallet-b-${stamp}`, admin.token);
  check('employees list shows wallet balance', emp.json.employees?.[0]?.balanceCents === bBefore - shareB.totalCents);

  await db.end();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
