import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  baselineFactor,
  classFromSeats,
  computeTripCarbon,
  FactorRow,
  gramsFor,
  resolveFactor,
  resolveVehicleClass,
} from './emissions.js';
import { textWidth, pdfSafe, PdfDocument } from './pdf.js';

// The factor rows exactly as schema.sql seeds them, so these tests check
// the real seed against the published reference values below.
function seededFactors(): FactorRow[] {
  const sql = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
  const rows: FactorRow[] = [];
  const re = /\('([^']+)', (\d{4}), '([a-z_]+)',\s+'([a-z]+)',\s+([\d.]+), '([^']*)'/g;
  for (const m of sql.matchAll(re)) {
    rows.push({
      id: `${m[3]}/${m[4]}`,
      factorSet: m[1],
      year: Number(m[2]),
      vehicleClass: m[3] as FactorRow['vehicleClass'],
      fuelType: m[4] as FactorRow['fuelType'],
      kgPerKm: Number(m[5]),
      source: m[6],
      isLocal: m[1].includes('SLSEA'),
    });
  }
  return rows;
}

// Reference values, kg CO2e per vehicle-km, from the UK Government GHG
// conversion factors for company reporting 2026 (DESNZ), "Passenger
// vehicles" (cars by size) and "Delivery vehicles" (vans).
const DESNZ_2026: Array<[string, string, number]> = [
  ['car_small', 'petrol', 0.14257],
  ['car_small', 'diesel', 0.14327],
  ['car_small', 'hybrid', 0.1138],
  ['car_medium', 'petrol', 0.17411],
  ['car_medium', 'diesel', 0.17209],
  ['car_medium', 'hybrid', 0.11678],
  ['car_large', 'petrol', 0.26606],
  ['car_large', 'diesel', 0.20905],
  ['car_large', 'hybrid', 0.15846],
  ['car_average', 'petrol', 0.16152],
  ['car_average', 'diesel', 0.17265],
  ['car_average', 'hybrid', 0.12961],
  ['car_average', 'unknown', 0.16591],
  ['van', 'diesel', 0.28046],
];
// DESNZ 2026 SECR energy use for battery EVs, kWh per km.
const BEV_KWH_PER_KM: Array<[string, number]> = [
  ['car_small', 0.18744],
  ['car_medium', 0.19422],
  ['car_large', 0.21119],
  ['car_average', 0.20358],
  ['van', 0.34451],
];
const SRI_LANKA_GRID_KG_PER_KWH = 0.4242; // SLSEA Energy Balance 2023

const factors = seededFactors();
const factor = (cls: string, fuel: string) => factors.find((f) => f.vehicleClass === cls && f.fuelType === fuel)!;

test('the seeded factors match the DESNZ 2026 reference values', () => {
  assert.equal(factors.length, 21);
  for (const [cls, fuel, value] of DESNZ_2026) {
    const row = factor(cls, fuel);
    assert.ok(row, `missing ${cls}/${fuel}`);
    assert.equal(row.kgPerKm, value, `${cls}/${fuel}`);
    assert.equal(row.year, 2026);
    assert.match(row.source, /DESNZ/);
  }
  // Sanity: cars sit in the published 0.1-0.3 kg/km band, buses above vans.
  for (const f of factors.filter((x) => x.vehicleClass.startsWith('car_') && x.fuelType !== 'electric')) {
    assert.ok(f.kgPerKm > 0.1 && f.kgPerKm < 0.3, `${f.vehicleClass}/${f.fuelType}`);
  }
  assert.ok(factor('bus', 'diesel').kgPerKm > factor('bus_small', 'diesel').kgPerKm);
  assert.ok(factor('bus_small', 'diesel').kgPerKm > factor('van', 'diesel').kgPerKm);
});

test('electric factors are DESNZ kWh/km x the Sri Lankan grid, to 5 decimals', () => {
  for (const [cls, kwh] of BEV_KWH_PER_KM) {
    const expected = Math.round(kwh * SRI_LANKA_GRID_KG_PER_KWH * 100_000) / 100_000;
    assert.equal(factor(cls, 'electric').kgPerKm, expected, cls);
    assert.equal(factor(cls, 'electric').isLocal, true);
  }
});

test('vehicle class: declared wins, auto follows the seat count', () => {
  assert.equal(classFromSeats(3), 'car_average');
  assert.equal(classFromSeats(4), 'car_average');
  assert.equal(classFromSeats(6), 'car_large');
  assert.equal(classFromSeats(8), 'van'); // the shuttle threshold
  assert.equal(classFromSeats(14), 'van');
  assert.equal(classFromSeats(28), 'bus_small');
  assert.equal(classFromSeats(45), 'bus');
  assert.equal(resolveVehicleClass('car_small', 14), 'car_small');
  assert.equal(resolveVehicleClass('auto', 14), 'van');
  assert.equal(resolveVehicleClass(null, 3), 'car_average');
  assert.equal(resolveVehicleClass('nonsense', 3), 'car_average');
});

test('factor lookup: exact first, flagged approximate otherwise', () => {
  assert.deepEqual(resolveFactor(factors, 'car_medium', 'hybrid'), { factor: factor('car_medium', 'hybrid'), match: 'exact' });
  // Small car, fuel unknown -> average car, unknown fuel.
  assert.deepEqual(resolveFactor(factors, 'car_small', 'unknown'), { factor: factor('car_average', 'unknown'), match: 'approximate' });
  // Average car (auto) petrol is exact; fuel unknown is always approximate.
  assert.equal(resolveFactor(factors, 'car_average', 'petrol')!.match, 'exact');
  assert.deepEqual(resolveFactor(factors, 'car_average', 'unknown'), { factor: factor('car_average', 'unknown'), match: 'approximate' });
  // Van, petrol (no petrol van row) -> the diesel van.
  assert.deepEqual(resolveFactor(factors, 'van', 'petrol'), { factor: factor('van', 'diesel'), match: 'approximate' });
  // Small bus, fuel unknown -> diesel bus.
  assert.equal(resolveFactor(factors, 'bus_small', 'unknown')!.factor.kgPerKm, 0.56687);
  assert.equal(resolveFactor([], 'van', 'diesel'), null);
  assert.equal(baselineFactor(factors)!.kgPerKm, 0.16591);
});

test('grams: distance x factor, rounded to the gram', () => {
  // 10 km in an average unknown-fuel car = 1.6591 kg.
  assert.equal(gramsFor(10_000, 0.16591), 1659);
  // 6.689 km in a diesel HiAce (Class III van) = 1.876 kg.
  assert.equal(gramsFor(6689, 0.28046), 1876);
  assert.equal(gramsFor(0, 0.28046), 0);
});

// A straight 10 km commute (road distance = 10 km).
const ORIGIN = { lat: 6.9, lng: 79.85 };
const DEST = { lat: 6.9, lng: 79.85 + 10_000 / (111_320 * Math.cos((6.9 * Math.PI) / 180)) };
const rider = (id: string, weight: number) => ({ bookingId: `b-${id}`, riderId: `r-${id}`, pickup: null, dropoff: null, fareWeight: weight });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

test('carpool: 4 people in a medium petrol car vs 4 solo drives', () => {
  const car = factor('car_medium', 'petrol').kgPerKm;
  const solo = factor('car_average', 'unknown').kgPerKm;
  const result = computeTripCarbon({
    rideType: 'carpool',
    driverId: 'driver',
    stops: [ORIGIN, DEST],
    routeMeters: 10_000,
    driverFareWeight: 1,
    riders: [rider('a', 1), rider('b', 1), rider('c', 1)],
    vehicleKgPerKm: car,
    baselineKgPerKm: solo,
  });
  assert.equal(result.distanceMeters, 10_000);
  assert.equal(result.emissionsGrams, 1741); // 10 km x 0.17411
  // Baseline: driver alone in their own car (1741 g) + 3 x 1659 g.
  assert.equal(result.baselineGrams, 1741 + 3 * 1659);
  assert.equal(result.avoidedGrams, 3 * 1659);
  // Equal fare -> equal footprint, adding up to the trip exactly.
  assert.deepEqual(result.shares.map((s) => s.allocatedGrams), [436, 435, 435, 435]);
  assert.equal(sum(result.shares.map((s) => s.allocatedGrams)), result.emissionsGrams);
  assert.equal(sum(result.shares.map((s) => s.avoidedGrams)), result.avoidedGrams);
  assert.equal(result.unallocatedGrams, 0);
  assert.equal(result.shares[0].role, 'driver');
  assert.equal(result.passengerMeters, 30_000);
});

test('shuttle: driver carries nothing; a part-way rider has a shorter baseline', () => {
  const van = factor('van', 'diesel').kgPerKm;
  const solo = factor('car_average', 'unknown').kgPerKm;
  const halfway = { lat: 6.9, lng: (ORIGIN.lng + DEST.lng) / 2 };
  const result = computeTripCarbon({
    rideType: 'shuttle',
    driverId: 'driver',
    stops: [ORIGIN, halfway, DEST],
    routeMeters: 10_000,
    driverFareWeight: 100,
    riders: [
      rider('a', 300),
      { ...rider('b', 100), pickup: halfway },
      ...Array.from({ length: 8 }, (_, i) => rider(`x${i}`, 300)),
    ],
    vehicleKgPerKm: van,
    baselineKgPerKm: solo,
  });
  assert.equal(result.emissionsGrams, 2805); // 10 km x 0.28046
  assert.equal(result.shares.length, 10);
  assert.ok(result.shares.every((s) => s.role === 'passenger'));
  const b = result.shares.find((s) => s.userId === 'r-b')!;
  assert.equal(b.soloMeters, 5000);
  assert.equal(b.baselineGrams, 830); // 5 km x 0.16591
  assert.equal(result.baselineGrams, 9 * 1659 + 830);
  assert.equal(result.avoidedGrams, result.baselineGrams - 2805);
  assert.equal(sum(result.shares.map((s) => s.allocatedGrams)), 2805);
  // Rider b paid a third of the others' fare -> a third of the CO2e.
  const a = result.shares.find((s) => s.userId === 'r-a')!;
  assert.ok(Math.abs(a.allocatedGrams - 3 * b.allocatedGrams) <= 3);
  // g CO2e per passenger-km is far below driving alone (165.9 g/km).
  assert.ok((result.emissionsGrams / result.passengerMeters) * 1000 < 40);
});

test('an empty shuttle: all emissions unallocated, avoided is negative', () => {
  const result = computeTripCarbon({
    rideType: 'shuttle',
    driverId: 'driver',
    stops: [ORIGIN, DEST],
    routeMeters: 10_000,
    driverFareWeight: 0,
    riders: [],
    vehicleKgPerKm: factor('bus_small', 'diesel').kgPerKm,
    baselineKgPerKm: 0.16591,
  });
  assert.equal(result.emissionsGrams, 5669);
  assert.equal(result.unallocatedGrams, 5669);
  assert.equal(result.baselineGrams, 0);
  assert.equal(result.avoidedGrams, -5669);
  assert.deepEqual(result.shares, []);
});

test('road scaling: solo distances use the trip road/straight ratio', () => {
  const result = computeTripCarbon({
    rideType: 'carpool',
    driverId: 'driver',
    stops: [ORIGIN, DEST],
    routeMeters: 13_000, // the road is 30% longer than the straight line
    driverFareWeight: 1,
    riders: [rider('a', 1)],
    vehicleKgPerKm: 0.16591,
    baselineKgPerKm: 0.16591,
  });
  assert.equal(result.shares[1].soloMeters, 13_000);
  // Same car as the baseline: the saving is exactly one solo drive.
  assert.equal(result.avoidedGrams, gramsFor(13_000, 0.16591));
});

test('PDF writer: valid structure, xref offsets point at the objects', () => {
  const doc = new PdfDocument('footer (test)');
  doc.heading('Heading – with a dash');
  doc.paragraph('CO₂e (Scope 3) \\ back-slash ' + 'word '.repeat(200));
  doc.table([{ label: 'A', width: 1 }, { label: 'B', width: 1, align: 'right' }], Array.from({ length: 80 }, (_, i) => [`row ${i}`, String(i)]));
  const pdf = doc.toBuffer();
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);
  assert.ok(text.slice(startxref).startsWith('xref'));
  const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((offset, i) => assert.ok(text.slice(offset).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));
  assert.ok(/\/Count ([2-9]|\d\d)/.test(text), 'long content spills onto more pages');
  assert.ok(!/[^\x00-\xff]/.test(text));
  assert.equal(pdfSafe('CO₂ – 5 → 6'), 'CO2 - 5 -> 6');
  assert.ok(Math.abs(textWidth('Hello', 10) - 22.78) < 0.01);
});
