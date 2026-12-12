// Module 4 test plan: "PostGIS ST_Distance validation" and "spatial
// indexes and query-plan checks (EXPLAIN ANALYZE)".
//
//   npx tsx scripts/postgis-validate.ts        (needs only the database)
//
// 1. The anomaly detector measures point-to-route distance in TypeScript
//    (local projection + Haversine). Here 400 random GPS points, from on
//    the route to 3 km away, are measured both ways and compared with
//    PostGIS ST_Distance on the WGS84 spheroid. Haversine uses a sphere,
//    so a small difference (well under 1%) is expected and fine for a
//    200 m threshold.
// 2. A 60,000-ping table with a GiST index answers "pings within 300 m of
//    this point" through the index; EXPLAIN ANALYZE shows the plan and
//    the timing against a forced sequential scan.
import pg from 'pg';
import 'dotenv/config';
import { distanceToRouteMeters } from '../src/safety/anomaly-detector.js';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let failures = 0;
function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

// Deterministic pseudo-random numbers, so every run measures the same points.
let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const FALLBACK_ROUTE = [
  { lat: 6.9271, lng: 79.8612 },
  { lat: 6.9175, lng: 79.8685 },
  { lat: 6.9061, lng: 79.8737 },
  { lat: 6.9007, lng: 79.8995 },
];

async function main() {
  // A real road polyline if any trip has been started, else a 3-leg route.
  const real = await db.query<{ route_path: { lat: number; lng: number }[] }>(
    `SELECT route_path FROM trips WHERE jsonb_array_length(route_path) >= 20 ORDER BY started_at DESC NULLS LAST LIMIT 1`,
  );
  const route = real.rows[0]?.route_path ?? FALLBACK_ROUTE;
  console.log(`Route: ${route.length} points (${real.rows[0] ? 'real road route from a started trip' : 'synthetic 3-leg route'})`);

  // --- 1. ST_Distance validation ---
  const points = Array.from({ length: 400 }, () => {
    const a = route[Math.floor(rand() * (route.length - 1))];
    const b = route[route.indexOf(a) + 1];
    const t = rand();
    const offset = rand() < 0.25 ? 0 : rand() * 3000; // a quarter exactly on the route
    const bearing = rand() * 2 * Math.PI;
    const lat = a.lat + (b.lat - a.lat) * t + (offset * Math.cos(bearing)) / 111_320;
    const lng = a.lng + (b.lng - a.lng) * t + (offset * Math.sin(bearing)) / (111_320 * Math.cos((lat * Math.PI) / 180));
    return { lat, lng };
  });
  const wkt = `LINESTRING(${route.map((p) => `${p.lng} ${p.lat}`).join(', ')})`;
  const pgResult = await db.query<{ d: number }>(
    `SELECT ST_Distance(ST_GeogFromText($1), ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography) AS d
     FROM unnest($2::float8[], $3::float8[]) WITH ORDINALITY AS p(lng, lat, i) ORDER BY i`,
    [wkt, points.map((p) => p.lng), points.map((p) => p.lat)],
  );
  let maxAbs = 0;
  let maxRel = 0;
  let sumAbs = 0;
  points.forEach((p, i) => {
    const ours = distanceToRouteMeters(p, route) as number;
    const postgis = Number(pgResult.rows[i].d);
    const diff = Math.abs(ours - postgis);
    maxAbs = Math.max(maxAbs, diff);
    sumAbs += diff;
    if (postgis > 50) maxRel = Math.max(maxRel, diff / postgis);
  });
  console.log(`  ${points.length} points: mean |diff| ${(sumAbs / points.length).toFixed(2)} m, max |diff| ${maxAbs.toFixed(2)} m, max relative ${(maxRel * 100).toFixed(3)}%`);
  check('detector distance agrees with PostGIS ST_Distance (max relative error < 0.8%)', maxRel < 0.008);
  check('...and never more than 20 m apart at up to 3 km', maxAbs < 20);
  const at200 = points
    .map((p, i) => ({ ours: distanceToRouteMeters(p, route) as number, postgis: Number(pgResult.rows[i].d) }))
    .filter((x) => (x.ours > 200) !== (x.postgis > 200) && Math.abs(x.postgis - 200) > 2);
  check('both agree on "off route" (> 200 m) for every point not within 2 m of the line', at200.length === 0, `${at200.length} disagreements`);

  // --- 2. spatial index + EXPLAIN ANALYZE ---
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TEMP TABLE pings_bench ON COMMIT DROP AS
      SELECT i AS id,
             ST_SetSRID(ST_MakePoint(79.82 + (i % 300) * 0.0004 + random() * 0.0002,
                                     6.86 + (i / 300) * 0.0004 + random() * 0.0002), 4326)::geography AS geom
      FROM generate_series(0, 59999) AS i`);
    await client.query(`CREATE INDEX pings_bench_geom_idx ON pings_bench USING GIST (geom)`);
    await client.query(`ANALYZE pings_bench`);
    const query = `SELECT count(*) FROM pings_bench
                   WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint(79.8612, 6.9271), 4326)::geography, 300)`;

    const plan = (await client.query(`EXPLAIN (ANALYZE, BUFFERS) ${query}`)).rows.map((r) => r['QUERY PLAN']);
    console.log('\n  EXPLAIN ANALYZE (with the GiST index):');
    for (const line of plan) console.log(`    ${line}`);
    const usesIndex = plan.some((line) => /Index Scan|Bitmap Index Scan/.test(line) && /pings_bench_geom_idx/.test(line));
    check('"pings within 300 m" uses the GiST spatial index', usesIndex);
    const timeOf = (lines: string[]) => Number(/Execution Time: ([\d.]+)/.exec(lines.join('\n'))?.[1] ?? NaN);
    const indexed = timeOf(plan);

    await client.query('SET LOCAL enable_indexscan = off');
    await client.query('SET LOCAL enable_bitmapscan = off');
    const seqPlan = (await client.query(`EXPLAIN (ANALYZE) ${query}`)).rows.map((r) => r['QUERY PLAN']);
    const sequential = timeOf(seqPlan);
    console.log(`\n  Same query forced to a sequential scan: ${sequential.toFixed(2)} ms vs ${indexed.toFixed(2)} ms with the index`);
    check('the index is faster than scanning all 60,000 pings', indexed < sequential, `${(sequential / indexed).toFixed(1)}x faster`);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }

  const realIndex = await db.query(
    `SELECT indexname FROM pg_indexes WHERE tablename = 'trip_locations' AND indexname = 'trip_locations_geom_idx'`,
  );
  check('trip_locations has its GiST index (trip_locations_geom_idx)', realIndex.rowCount === 1);

  await db.end();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
