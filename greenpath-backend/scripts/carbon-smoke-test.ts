// Module 3 carbon, end to end against a RUNNING backend:
//   npm run dev                           (terminal 1)
//   npx tsx scripts/carbon-smoke-test.ts  (terminal 2; BASE_URL=... to override)
//
// Checks: vehicle fuel/size validation, CO2e recorded at trip completion
// with the right DESNZ factor (hand-computed here), shares adding up,
// the employee summary, the admin summary, the GRI CSV/PDF export
// (columns, totals that reconcile with the database, a valid PDF),
// recalculation after a vehicle fix, and access control.
import pg from 'pg';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const stamp = Date.now();
let failures = 0;
let passes = 0;

function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (condition) passes += 1;
  else failures += 1;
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

async function raw(path: string, token: string) {
  const response = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: response.status, type: response.headers.get('content-type') ?? '', disposition: response.headers.get('content-disposition') ?? '', body: Buffer.from(await response.arrayBuffer()) };
}

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function signUp(label: string, admin = false) {
  const email = `carbon-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `Carbon ${label}`, email, password: 'password123' });
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (admin) await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, id: reg.json.user?.id as string };
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };
const BORELLA = { lat: 6.9061, lng: 79.8737 };
const inHours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

async function emissionRow(tripId: string) {
  const r = await db.query(`SELECT * FROM trip_emissions WHERE trip_id = $1`, [tripId]);
  return r.rows[0];
}

async function main() {
  const admin = await signUp('admin', true);
  const driver = await signUp('driver');
  const a = await signUp('a');
  const b = await signUp('b');
  const outsider = await signUp('outsider');

  // --- vehicle fuel / size ---
  const badFuel = await api('POST', '/api/vehicles', driver.token, { plate: 'BAD-1', capacity: 3, fuelType: 'coal' });
  check('unknown fuel type rejected (400)', badFuel.status === 400, badFuel.json.message);
  const badClass = await api('POST', '/api/vehicles', driver.token, { plate: 'BAD-2', capacity: 3, vehicleClass: 'tank' });
  check('unknown vehicle class rejected (400)', badClass.status === 400, badClass.json.message);
  const plain = await api('POST', '/api/vehicles', driver.token, { plate: `CO2-${stamp % 10000}`, model: 'Toyota Axio', capacity: 3 });
  check('vehicle without fuel defaults to unknown / auto',
    plain.status === 201 && plain.json.vehicle.fuel_type === 'unknown' && plain.json.vehicle.vehicle_class === 'auto');
  const carId = plain.json.vehicle.id as string;
  check('someone else cannot change it (403)',
    (await api('PATCH', `/api/vehicles/${carId}`, outsider.token, { fuelType: 'petrol' })).status === 403);
  check('PATCH needs a field (400)', (await api('PATCH', `/api/vehicles/${carId}`, driver.token, {})).status === 400);
  const fixed = await api('PATCH', `/api/vehicles/${carId}`, driver.token, { fuelType: 'hybrid', vehicleClass: 'car_medium' });
  check('owner sets hybrid / medium car', fixed.status === 200 && fixed.json.vehicle.fuel_type === 'hybrid' && fixed.json.vehicle.vehicle_class === 'car_medium');

  // --- a carpool trip, completed ---
  const trip = await api('POST', '/api/trips', driver.token, { vehicleId: carId, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(1) });
  const tripId = trip.json.trip.id as string;
  await api('POST', `/api/trips/${tripId}/book`, a.token, {});
  const bBook = await api('POST', `/api/trips/${tripId}/book`, b.token, { pickup: { lat: 6.9125, lng: 79.8665 }, dropoff: BORELLA, detourLimitMeters: 20000 });
  check('two passengers booked (one with custom stops)', bBook.status === 201, bBook.json.message);
  await api('POST', `/api/trips/${tripId}/start`, driver.token);
  check('no CO2e row before completion', !(await emissionRow(tripId)));
  const done = await api('POST', `/api/trips/${tripId}/complete`, driver.token);
  check('trip completed', done.status === 200, String(done.status));

  const row = await emissionRow(tripId);
  check('CO2e recorded at completion', Boolean(row));
  check('medium hybrid -> DESNZ 2026 factor 0.11678, exact', Number(row.factor_kg_per_km) === 0.11678 && row.factor_match === 'exact' && row.factor_year === 2026);
  check('emissions = road km x factor (to the gram)', Number(row.emissions_g) === Math.round((row.distance_m / 1000) * 0.11678 * 1000),
    `${row.emissions_g} g for ${row.distance_m} m`);
  check('baseline factor is the average car, unknown fuel (0.16591)', Number(row.baseline_kg_per_km) === 0.16591);
  check('ride type carpool, 2 passengers', row.ride_type === 'carpool' && row.passengers === 2);
  const fare = (await api('GET', `/api/trips/${tripId}/fare`, driver.token)).json.fare;
  check('CO2e uses the same road distance as the fare', near(row.distance_m, fare.routeMeters, 1), `${row.distance_m} vs ${fare.routeMeters}`);

  const shares = (await db.query(`SELECT * FROM trip_emission_shares WHERE trip_id = $1`, [tripId])).rows;
  check('three shares: driver + 2 passengers', shares.length === 3 && shares.filter((s) => s.role === 'driver').length === 1);
  const sum = (key: string) => shares.reduce((t, s) => t + Number(s[key]), 0);
  check('shares add up to the trip exactly', sum('allocated_g') === Number(row.emissions_g) && sum('avoided_g') === Number(row.avoided_g));
  const shareA = shares.find((s) => s.user_id === a.id);
  const shareB = shares.find((s) => s.user_id === b.id);
  const driverShare = shares.find((s) => s.role === 'driver');
  const fareA = fare.riders.find((r: any) => r.riderId === a.id).totalCents;
  const fareB = fare.riders.find((r: any) => r.riderId === b.id).totalCents;
  check('the detouring passenger carries more CO2e (follows the fare)', Number(shareB.allocated_g) > Number(shareA.allocated_g));
  check('CO2e split follows the fare split', near(Number(shareA.allocated_g) / Number(row.emissions_g), fareA / fare.totalCents, 0.01)
    && near(Number(shareB.allocated_g) / Number(row.emissions_g), fareB / fare.totalCents, 0.01));
  check("a's solo baseline = a's road distance x 0.16591", Number(shareA.baseline_g) === Math.round((shareA.solo_m / 1000) * 0.16591 * 1000));
  check("b's own trip is shorter than a's (part of the route)", shareB.solo_m < shareA.solo_m);
  check("the carpool driver's baseline is driving alone in their own car",
    Number(driverShare.baseline_g) === Math.round((driverShare.solo_m / 1000) * 0.11678 * 1000));
  check('sharing avoided CO2e (avoided > 0)', Number(row.avoided_g) > 0 && Number(row.avoided_g) === Number(row.baseline_g) - Number(row.emissions_g));

  // --- employee summary ---
  const mine = await api('GET', '/api/carbon/summary', a.token);
  check('summary needs sign-in (401)', (await api('GET', '/api/carbon/summary')).status === 401);
  check("a's summary: 1 trip, footprint and avoided match the share",
    mine.status === 200 && mine.json.totals.trips === 1 && mine.json.totals.footprintKg === Number(shareA.allocated_g) / 1000 &&
    mine.json.totals.avoidedKg === Number(shareA.avoided_g) / 1000);
  check('6 months in the chart, this month included', mine.json.monthly?.length === 6 && mine.json.thisMonth.trips === 1);
  check('recent trip lists the vehicle and fuel', mine.json.recent?.[0]?.tripId === tripId && mine.json.recent[0].fuelType === 'hybrid');
  check('reduction % is (baseline - footprint) / baseline',
    mine.json.totals.reductionPercent === Math.round(((Number(shareA.baseline_g) - Number(shareA.allocated_g)) / Number(shareA.baseline_g)) * 100));
  check('method names the factor set', /DESNZ/.test(mine.json.method?.factorSet ?? ''));

  // --- admin summary ---
  check('employees cannot open admin carbon (403)', (await api('GET', '/api/admin/carbon', a.token)).status === 403);
  check('bad date range rejected (400)', (await api('GET', '/api/admin/carbon?from=2026-13-01&to=x', admin.token)).status === 400);
  const summary = await api('GET', '/api/admin/carbon', admin.token);
  check('admin summary loads with 21 factors', summary.status === 200 && summary.json.factors.length >= 21);
  const dbTotal = await db.query(
    `SELECT coalesce(sum(emissions_g),0)::bigint AS g, count(*)::int AS n FROM trip_emissions
     WHERE completed_at >= $1 AND completed_at < $2`, [summary.json.range.from, summary.json.range.to]);
  check('admin totals reconcile with the database', summary.json.totals.trips === dbTotal.rows[0].n &&
    summary.json.totals.emissionsKg === Number(dbTotal.rows[0].g) / 1000);
  check('monthly series adds up to the total', near(summary.json.monthly.reduce((t: number, m: any) => t + m.emissionsKg, 0), summary.json.totals.emissionsKg, 0.01));
  check('by-vehicle includes the hybrid medium car', summary.json.byVehicle.some((v: any) => v.vehicleClass === 'car_medium' && v.fuelType === 'hybrid'));

  // --- GRI export ---
  const year = summary.json.currentYear as number;
  check('employees cannot export (403)', (await raw(`/api/admin/carbon/gri.csv?year=${year}`, a.token)).status === 403);
  check('bad year rejected (400)', (await raw(`/api/admin/carbon/gri.csv?year=1800`, admin.token)).status === 400);
  const csv = await raw(`/api/admin/carbon/gri.csv?year=${year}`, admin.token);
  check('CSV download with a file name', csv.status === 200 && /text\/csv/.test(csv.type) && /attachment; filename=".+\.csv"/.test(csv.disposition));
  const lines = csv.body.toString('utf8').trim().split(/\r\n/);
  const header = lines[0].split(',');
  const required = ['reporting_year', 'period', 'gri_disclosure', 'scope', 'scope3_category', 'ride_type', 'emissions_kg_co2e', 'emissions_t_co2e', 'avoided_kg_co2e', 'factor_sets', 'gwp'];
  check('CSV has the GRI columns', required.every((c) => header.includes(c)));
  check('CSV has 12 months x 3 + 3 year rows', lines.length === 1 + 39, String(lines.length - 1));
  const parse = (line: string) => {
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    for (const ch of line) {
      if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return Object.fromEntries(header.map((h, i) => [h, out[i]]));
  };
  const rows = lines.slice(1).map(parse);
  check('every row is 305-3 / Scope 3 / Category 7', rows.every((r) => r.gri_disclosure === '305-3' && r.scope === 'Scope 3' && /^7 /.test(r.scope3_category)));
  const grams = (v: string) => Math.round(Number(v) * 1000);
  const monthAll = rows.filter((r) => r.period !== 'YEAR' && r.ride_type === 'all');
  const yearAll = rows.find((r) => r.period === 'YEAR' && r.ride_type === 'all')!;
  check('months add up to the year (to the gram)', monthAll.reduce((t, r) => t + grams(r.emissions_kg_co2e), 0) === grams(yearAll.emissions_kg_co2e));
  const carpoolYear = rows.find((r) => r.period === 'YEAR' && r.ride_type === 'carpool')!;
  const shuttleYear = rows.find((r) => r.period === 'YEAR' && r.ride_type === 'shuttle')!;
  check('carpool + shuttle = all', grams(carpoolYear.emissions_kg_co2e) + grams(shuttleYear.emissions_kg_co2e) === grams(yearAll.emissions_kg_co2e));
  const yearDb = await db.query(
    `SELECT coalesce(sum(emissions_g),0)::bigint AS g, coalesce(sum(avoided_g),0)::bigint AS av FROM trip_emissions
     WHERE extract(year FROM completed_at AT TIME ZONE $2) = $1`, [year, process.env.REPORT_TIMEZONE || 'Asia/Colombo']);
  check('CSV year total reconciles with the database', grams(yearAll.emissions_kg_co2e) === Number(yearDb.rows[0].g) &&
    grams(yearAll.avoided_kg_co2e) === Number(yearDb.rows[0].av));
  check('tonnes column = kg / 1000', near(Number(yearAll.emissions_t_co2e) * 1000, Number(yearAll.emissions_kg_co2e), 0.001));
  check('factor sets and GWP stated', /DESNZ 2026/.test(yearAll.factor_sets) && yearAll.gwp === 'AR5 GWP100');

  const pdf = await raw(`/api/admin/carbon/gri.pdf?year=${year}`, admin.token);
  const pdfText = pdf.body.toString('latin1');
  check('PDF download', pdf.status === 200 && pdf.type === 'application/pdf' && pdfText.startsWith('%PDF-1.4') && pdfText.trimEnd().endsWith('%%EOF'));
  const startxref = Number(/startxref\n(\d+)/.exec(pdfText)?.[1] ?? -1);
  check('PDF cross-reference table points at "xref"', pdfText.slice(startxref).startsWith('xref'));
  check('PDF states the 305-3 total in tonnes', pdfText.includes(`${(Number(yearDb.rows[0].g) / 1_000_000).toFixed(3)} t CO2e`));
  check('PDF covers disclosures a-h', ['a. Gross other indirect', 'b. Gases included', 'f. Emission factor sources', 'g. Consolidation approach', 'h. Standards'].every((s) => pdfText.includes(s)));
  const json = await api('GET', `/api/admin/carbon/gri.json?year=${year}`, admin.token);
  check('JSON preview matches the CSV', json.status === 200 && json.json.total.emissionsGrams === grams(yearAll.emissions_kg_co2e));
  const exported = await db.query(`SELECT count(*)::int AS n FROM activity_log WHERE action = 'admin.carbon_export' AND actor_id = $1`, [admin.id]);
  check('exports are written to the activity log (CSV + PDF)', exported.rows[0].n === 2, String(exported.rows[0].n));

  // --- recalculation after a correction ---
  await api('PATCH', `/api/vehicles/${carId}`, driver.token, { fuelType: 'petrol', vehicleClass: 'car_large' });
  check('editing the vehicle does not silently change a recorded trip', Number((await emissionRow(tripId)).factor_kg_per_km) === 0.11678);
  check('employees cannot recalculate (403)', (await api('POST', '/api/admin/carbon/recalculate', a.token, {})).status === 403);
  // Today in the report time zone (Colombo), not UTC.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.REPORT_TIMEZONE || 'Asia/Colombo' }).format(new Date());
  const recalc = await api('POST', '/api/admin/carbon/recalculate', admin.token, { from: today, to: today });
  check('admin recalculates today', recalc.status === 200 && recalc.json.trips >= 1 && recalc.json.failed === 0, recalc.json.message);
  const after = await emissionRow(tripId);
  check('trip now uses large petrol car 0.26606', Number(after.factor_kg_per_km) === 0.26606 && Number(after.emissions_g) > Number(row.emissions_g));
  const logged = await db.query(`SELECT count(*)::int AS n FROM activity_log WHERE action = 'admin.carbon_recalculate' AND actor_id = $1`, [admin.id]);
  check('recalculation is in the activity log', logged.rows[0].n === 1);

  // --- an empty shuttle (no passengers) ---
  const van = await api('POST', '/api/vehicles', driver.token, { plate: `CO2V-${stamp % 10000}`, capacity: 14, fuelType: 'diesel', vehicleClass: 'van' });
  const shuttle = await api('POST', '/api/trips', driver.token, { vehicleId: van.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: inHours(2) });
  const shuttleId = shuttle.json.trip.id as string;
  await api('POST', `/api/trips/${shuttleId}/start`, driver.token);
  await api('POST', `/api/trips/${shuttleId}/complete`, driver.token);
  const empty = await emissionRow(shuttleId);
  check('empty shuttle: diesel van factor 0.28046', Number(empty?.factor_kg_per_km) === 0.28046 && empty.ride_type === 'shuttle');
  check('empty shuttle: emissions stay unallocated, avoided is negative',
    Number(empty.unallocated_g) === Number(empty.emissions_g) && Number(empty.avoided_g) === -Number(empty.emissions_g));
  const driverAfter = await api('GET', '/api/carbon/summary', driver.token);
  check('a shuttle driver carries no share of it', driverAfter.json.recent.every((r: any) => r.tripId !== shuttleId));

  console.log(failures === 0 ? `\nALL CHECKS PASSED (${passes})` : `\n${failures} CHECK(S) FAILED (${passes} passed)`);
  process.exitCode = failures === 0 ? 0 : 1;
  await db.end();
}

main().catch(async (error) => {
  console.error(error);
  process.exitCode = 1;
  await db.end();
});
