// GRI 305-3 (other indirect, Scope 3) report for employee commuting —
// GHG Protocol Scope 3 Category 7 — as CSV and PDF, for one reporting
// year in the company's time zone. The ride-sharing saving against the
// drive-alone baseline is reported separately (GRI 305-5, reduction of
// GHG emissions), never netted off the inventory figure.
import { pool } from '../db/client.js';
import { reportTimezone } from '../admin/activity-log.js';
import { CLASS_LABELS, FUEL_LABELS } from './emissions.js';
import { yearBounds } from './carbon-service.js';
import { PdfDocument, hex } from './pdf.js';

export const GRI_GASES = 'CO2, CH4 and N2O, as CO2e (the Sri Lankan grid factor used for electric vehicles covers CO2 only)';
export const GRI_GWP = 'IPCC Fifth Assessment Report (AR5), 100-year GWP, as used by DESNZ 2026 and NZ MfE';

export function consolidationApproach(env: NodeJS.ProcessEnv = process.env): string {
  return env.GRI_CONSOLIDATION_APPROACH || 'Operational control';
}

export type GriRow = {
  period: string; // 'YYYY-MM' or 'YEAR'
  rideType: 'carpool' | 'shuttle' | 'all';
  trips: number;
  passengers: number;
  vehicleMeters: number;
  passengerMeters: number;
  emissionsGrams: number;
  baselineGrams: number;
  avoidedGrams: number;
  approximateGrams: number;
};

export type GriReport = {
  year: number;
  timezone: string;
  generatedAt: Date;
  company: string | null;
  rows: GriRow[]; // every month x (carpool, shuttle, all), then the YEAR rows
  total: GriRow;
  factors: Array<{ factorSet: string; vehicleClass: string; fuelType: string; kgPerKm: number; source: string; trips: number }>;
  factorSets: string[];
  tripsNotCalculated: number;
};

const emptyRow = (period: string, rideType: GriRow['rideType']): GriRow => ({
  period, rideType, trips: 0, passengers: 0, vehicleMeters: 0, passengerMeters: 0,
  emissionsGrams: 0, baselineGrams: 0, avoidedGrams: 0, approximateGrams: 0,
});

function addInto(target: GriRow, source: GriRow) {
  target.trips += source.trips;
  target.passengers += source.passengers;
  target.vehicleMeters += source.vehicleMeters;
  target.passengerMeters += source.passengerMeters;
  target.emissionsGrams += source.emissionsGrams;
  target.baselineGrams += source.baselineGrams;
  target.avoidedGrams += source.avoidedGrams;
  target.approximateGrams += source.approximateGrams;
}

// `company` (optional) limits the report to trips driven by employees of
// one company (users.company), for a multi-company deployment.
export async function buildGriReport(year: number, company: string | null = null): Promise<GriReport> {
  const tz = reportTimezone();
  const { from, to } = await yearBounds(year);
  const result = await pool.query(
    `SELECT to_char(e.completed_at AT TIME ZONE $3, 'YYYY-MM') AS month, e.ride_type,
            count(*)::int AS trips, sum(e.passengers)::int AS passengers,
            sum(e.distance_m)::bigint AS distance_m, sum(e.passenger_m)::bigint AS passenger_m,
            sum(e.emissions_g)::bigint AS emissions_g, sum(e.baseline_g)::bigint AS baseline_g,
            sum(e.avoided_g)::bigint AS avoided_g,
            coalesce(sum(e.emissions_g) FILTER (WHERE e.factor_match = 'approximate'), 0)::bigint AS approx_g
     FROM trip_emissions e JOIN trips t ON t.id = e.trip_id JOIN users d ON d.id = t.driver_id
     WHERE e.completed_at >= $1 AND e.completed_at < $2 AND ($4::text IS NULL OR d.company = $4)
     GROUP BY 1, 2 ORDER BY 1, 2`,
    [from, to, tz, company],
  );

  const byKey = new Map<string, GriRow>();
  for (const r of result.rows) {
    byKey.set(`${r.month}|${r.ride_type}`, {
      period: r.month,
      rideType: r.ride_type,
      trips: r.trips,
      passengers: r.passengers,
      vehicleMeters: Number(r.distance_m),
      passengerMeters: Number(r.passenger_m),
      emissionsGrams: Number(r.emissions_g),
      baselineGrams: Number(r.baseline_g),
      avoidedGrams: Number(r.avoided_g),
      approximateGrams: Number(r.approx_g),
    });
  }

  const rows: GriRow[] = [];
  const yearRows = { carpool: emptyRow('YEAR', 'carpool'), shuttle: emptyRow('YEAR', 'shuttle'), all: emptyRow('YEAR', 'all') };
  for (let m = 1; m <= 12; m += 1) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    const all = emptyRow(month, 'all');
    for (const type of ['carpool', 'shuttle'] as const) {
      const row = byKey.get(`${month}|${type}`) ?? emptyRow(month, type);
      rows.push(row);
      addInto(all, row);
      addInto(yearRows[type], row);
    }
    rows.push(all);
    addInto(yearRows.all, all);
  }
  rows.push(yearRows.carpool, yearRows.shuttle, yearRows.all);

  const factors = await pool.query(
    `SELECT e.factor_set, e.vehicle_class, e.fuel_type, e.factor_kg_per_km, count(*)::int AS trips,
            max(f.source) AS source
     FROM trip_emissions e JOIN trips t ON t.id = e.trip_id JOIN users d ON d.id = t.driver_id
     LEFT JOIN emission_factors f ON f.id = e.factor_id
     WHERE e.completed_at >= $1 AND e.completed_at < $2 AND ($3::text IS NULL OR d.company = $3)
     GROUP BY 1, 2, 3, 4 ORDER BY count(*) DESC`,
    [from, to, company],
  );
  const baseline = await pool.query(
    `SELECT factor_set, kg_co2e_per_km, source FROM emission_factors
     WHERE vehicle_class = 'car_average' AND fuel_type = 'unknown' AND year <= $1
     ORDER BY year DESC LIMIT 1`,
    [year],
  );
  const missing = await pool.query(
    `SELECT count(*)::int AS n FROM trips t JOIN users d ON d.id = t.driver_id
     WHERE t.status = 'completed' AND coalesce(t.completed_at, t.departure_time) >= $1
       AND coalesce(t.completed_at, t.departure_time) < $2 AND ($3::text IS NULL OR d.company = $3)
       AND NOT EXISTS (SELECT 1 FROM trip_emissions e WHERE e.trip_id = t.id)`,
    [from, to, company],
  );

  const factorList = factors.rows.map((r) => ({
    factorSet: r.factor_set as string,
    vehicleClass: r.vehicle_class as string,
    fuelType: r.fuel_type as string,
    kgPerKm: Number(r.factor_kg_per_km),
    source: (r.source as string | null) ?? 'Factor since edited or removed (value as recorded)',
    trips: r.trips as number,
  }));
  const sets = new Set(factorList.map((f) => f.factorSet));
  if (baseline.rows[0]) sets.add(baseline.rows[0].factor_set);
  return {
    year,
    timezone: tz,
    generatedAt: new Date(),
    company,
    rows,
    total: yearRows.all,
    factors: factorList,
    factorSets: [...sets].sort(),
    tripsNotCalculated: missing.rows[0].n,
  };
}

// --- CSV ---------------------------------------------------------------------

const kgText = (grams: number) => (grams / 1000).toFixed(3);
const tText = (grams: number) => (grams / 1_000_000).toFixed(6);
const kmText = (meters: number) => (meters / 1000).toFixed(1);

function csvCell(value: string | number): string {
  const text = String(value);
  // Leading = + - @ would be run as a formula by spreadsheet apps.
  const safe = /^[=+\-@]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const GRI_CSV_COLUMNS = [
  'reporting_year', 'period', 'gri_disclosure', 'scope', 'scope3_category', 'ride_type', 'trips', 'passengers',
  'vehicle_km', 'passenger_km', 'emissions_kg_co2e', 'emissions_t_co2e', 'solo_baseline_kg_co2e',
  'avoided_kg_co2e', 'approximate_factor_kg_co2e', 'factor_sets', 'gwp', 'gases', 'consolidation_approach', 'timezone',
] as const;

export function griCsv(report: GriReport): string {
  const lines = [GRI_CSV_COLUMNS.join(',')];
  const sets = report.factorSets.join('; ') || 'none';
  for (const row of report.rows) {
    lines.push(
      [
        report.year, row.period, '305-3', 'Scope 3', '7 - Employee commuting', row.rideType, row.trips, row.passengers,
        kmText(row.vehicleMeters), kmText(row.passengerMeters), kgText(row.emissionsGrams), tText(row.emissionsGrams),
        kgText(row.baselineGrams), kgText(row.avoidedGrams), kgText(row.approximateGrams), sets, 'AR5 GWP100',
        'CO2e (CO2, CH4, N2O)', consolidationApproach(), report.timezone,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

// --- PDF ---------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const num = (n: number, digits = 1) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function griPdf(report: GriReport): Buffer {
  const t = report.total;
  const doc = new PdfDocument(
    `GreenPath - GRI 305-3 employee commuting ${report.year} - generated ${report.generatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
  );

  // Title band
  doc.rect(0, doc.height - 118, doc.width, 118, hex('#00443e'));
  doc.text(doc.margin, doc.height - 62, 'Employee commuting emissions', 22, { bold: true, color: [1, 1, 1] });
  doc.text(
    doc.margin,
    doc.height - 84,
    `GRI 305-3 Other indirect (Scope 3) GHG emissions - Category 7 - reporting year ${report.year}`,
    11,
    { color: hex('#bfd9cf') },
  );
  doc.text(doc.margin, doc.height - 102, report.company ? `Company: ${report.company}` : 'All companies on this GreenPath server', 10, {
    color: hex('#8cf000'),
  });
  doc.y = doc.height - 140;

  // Headline numbers
  const boxes: Array<[string, string]> = [
    ['Scope 3 Cat. 7 emissions', `${num(t.emissionsGrams / 1_000_000, 3)} t CO2e`],
    ['Avoided vs driving alone', `${num(t.avoidedGrams / 1_000_000, 3)} t CO2e`],
    ['Shared trips', `${t.trips.toLocaleString('en-US')}`],
    ['Passenger-km', `${num(t.passengerMeters / 1000)} km`],
  ];
  const boxWidth = (doc.width - 2 * doc.margin - 3 * 10) / 4;
  boxes.forEach(([label, value], i) => {
    const x = doc.margin + i * (boxWidth + 10);
    doc.rect(x, doc.y - 54, boxWidth, 54, hex('#e7f6f1'));
    doc.text(x + 10, doc.y - 20, label, 8.5, { color: hex('#566b64') });
    doc.text(x + 10, doc.y - 40, value, 12.5, { bold: true, color: hex('#00443e') });
  });
  doc.y -= 66;

  doc.heading('GRI 305-3 disclosure');
  doc.definitionList([
    ['a. Gross other indirect (Scope 3) GHG emissions', `${num(t.emissionsGrams / 1_000_000, 3)} metric tons CO2e (employee commuting on GreenPath shared rides).`],
    ['b. Gases included', GRI_GASES + '.'],
    ['c. Biogenic CO2 emissions', 'Not calculated separately. Distance-based factors include any biofuel blend within the fuel factor.'],
    ['d. Categories and activities', 'Scope 3 Category 7, employee commuting: every completed carpool and shuttle trip booked through GreenPath. Commutes made outside GreenPath are not included.'],
    ['e. Base year', 'Not set. Each year is reported on its own; restate if factors are recalculated.'],
    ['f. Emission factor sources and GWP', `${report.factorSets.join('; ') || 'No factors used'}. GWP: ${GRI_GWP}.`],
    ['g. Consolidation approach', `${consolidationApproach()}. If the organisation owns or controls the shuttle vehicles, their fuel belongs in Scope 1 instead: the shuttle rows below can be moved.`],
    ['h. Standards, methods and assumptions', 'GHG Protocol Corporate Value Chain (Scope 3) Standard, Category 7, distance-based method: road distance driven x vehicle factor (kg CO2e per vehicle-km, by vehicle size and fuel). A trip\'s emissions are shared among its occupants in proportion to their fare share; shuttle drivers carry no share (working, not commuting); an empty shuttle\'s emissions stay in the total. Distances are the planned road route. Months use the ' + report.timezone + ' time zone.'],
  ]);

  if (report.tripsNotCalculated > 0) {
    doc.paragraph(
      `Note: ${report.tripsNotCalculated} completed trip(s) in ${report.year} have no carbon calculation yet and are not included. Run Recalculate on the Carbon page before filing.`,
      { size: 9.5, bold: true, color: hex('#b83a27') },
    );
  }
  if (t.emissionsGrams > 0 && t.approximateGrams > 0) {
    doc.paragraph(
      `Data quality: ${Math.round((t.approximateGrams / t.emissionsGrams) * 100)}% of the emissions use an approximate factor (the vehicle's fuel or size was not given, so a class or average-car factor was used).`,
      { size: 9.5 },
    );
  }

  doc.heading('By month');
  const monthRows = report.rows.filter((r) => r.period !== 'YEAR' && r.rideType === 'all');
  doc.table(
    [
      { label: 'Month', width: 60 },
      { label: 'Trips', width: 45, align: 'right' },
      { label: 'Passengers', width: 65, align: 'right' },
      { label: 'Vehicle-km', width: 70, align: 'right' },
      { label: 'Passenger-km', width: 75, align: 'right' },
      { label: 'Emissions kg CO2e', width: 95, align: 'right' },
      { label: 'Avoided kg CO2e', width: 90, align: 'right' },
    ],
    [
      ...monthRows.map((r) => [
        `${MONTHS[Number(r.period.slice(5)) - 1]} ${report.year}`,
        String(r.trips),
        String(r.passengers),
        num(r.vehicleMeters / 1000),
        num(r.passengerMeters / 1000),
        num(r.emissionsGrams / 1000),
        num(r.avoidedGrams / 1000),
      ]),
      ['Year', String(t.trips), String(t.passengers), num(t.vehicleMeters / 1000), num(t.passengerMeters / 1000),
        num(t.emissionsGrams / 1000), num(t.avoidedGrams / 1000)],
    ],
    { boldLastRow: true },
  );

  doc.heading('By ride type');
  const typeRows = report.rows.filter((r) => r.period === 'YEAR');
  doc.table(
    [
      { label: 'Ride type', width: 80 },
      { label: 'Trips', width: 50, align: 'right' },
      { label: 'Passenger-km', width: 80, align: 'right' },
      { label: 'Emissions kg CO2e', width: 100, align: 'right' },
      { label: 'g CO2e / passenger-km', width: 110, align: 'right' },
      { label: 'Avoided kg CO2e', width: 90, align: 'right' },
    ],
    typeRows.map((r) => [
      r.rideType === 'all' ? 'All' : r.rideType === 'carpool' ? 'Carpool' : 'Shuttle',
      String(r.trips),
      num(r.passengerMeters / 1000),
      num(r.emissionsGrams / 1000),
      r.passengerMeters > 0 ? num((r.emissionsGrams / r.passengerMeters) * 1000, 0) : '-',
      num(r.avoidedGrams / 1000),
    ]),
    { boldLastRow: true },
  );

  doc.heading('GRI 305-5 Reduction from ride sharing');
  doc.paragraph(
    `Against a drive-alone baseline (every passenger driving their own pickup to drop-off distance in an average car, fuel unknown, and every carpool driver driving their direct route alone), sharing rides in ${report.year} avoided ${num(t.avoidedGrams / 1_000_000, 3)} t CO2e: baseline ${num(t.baselineGrams / 1_000_000, 3)} t, actual ${num(t.emissionsGrams / 1_000_000, 3)} t. This reduction is reported separately and is not subtracted from the 305-3 figure.`,
    { size: 9.5 },
  );

  doc.heading('Emission factors used');
  const sources = [...new Set(report.factors.map((f) => f.source))];
  doc.table(
    [
      { label: 'Vehicle', width: 150 },
      { label: 'Fuel', width: 60 },
      { label: 'kg CO2e per km', width: 80, align: 'right' },
      { label: 'Trips', width: 45, align: 'right' },
      { label: 'Factor set', width: 125 },
      { label: 'Source', width: 50, align: 'right' },
    ],
    report.factors.length > 0
      ? report.factors.map((f) => [
          CLASS_LABELS[f.vehicleClass as keyof typeof CLASS_LABELS] ?? f.vehicleClass,
          f.fuelType === 'unknown' ? 'Unknown' : FUEL_LABELS[f.fuelType as keyof typeof FUEL_LABELS] ?? f.fuelType,
          f.kgPerKm.toFixed(5),
          String(f.trips),
          f.factorSet,
          `[${sources.indexOf(f.source) + 1}]`,
        ])
      : [['No trips in this year', '', '', '', '', '']],
  );
  sources.forEach((source, i) => doc.paragraph(`[${i + 1}] ${source}`, { size: 8.5, gap: 1 }));

  return doc.toBuffer();
}
