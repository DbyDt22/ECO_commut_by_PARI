// Module 1 Step 4 — loads a real OpenStreetMap road network into
// road_nodes / road_edges.
//
// This does NOT touch the .osm.pbf file directly — that needs the
// `osmium` CLI tool (not a Node library), run once on your machine to
// turn the raw OSM extract into a GeoJSON file of road LineStrings. This
// script then reads that GeoJSON and does the rest.
//
// --- One-time setup on your Mac (not in here) ---
//
// 1. Install osmium (if you don't already have it):
//      brew install osmium-tool
//
// 2. You should already have a Sri Lanka extract, e.g.:
//      sri-lanka-latest.osm.pbf
//    (from https://download.geofabrik.de/asia/sri-lanka-latest.osm.pbf)
//
// 3. Keep only roads (anything tagged highway=*):
//      osmium tags-filter sri-lanka-latest.osm.pbf w/highway \
//        -o sri-lanka-roads.osm.pbf --overwrite
//
// 4. Clip to the Colombo metro area, so the graph is a manageable size for
//    a demo/review instead of the whole country (bbox: left,bottom,right,top):
//      osmium extract -b 79.75,6.78,80.05,7.05 sri-lanka-roads.osm.pbf \
//        -o colombo-roads.osm.pbf --overwrite
//
// 5. Export to GeoJSON, which this script can read directly:
//      osmium export colombo-roads.osm.pbf -o colombo-roads.geojson --overwrite
//
// --- Then run this script ---
//
//      npx tsx scripts/import-osm-roads.ts colombo-roads.geojson
//
// It TRUNCATEs road_nodes/road_edges first, so re-running is always safe —
// it's a full reload, not an append.

import { readFileSync } from 'node:fs';
import { pool } from '../src/db/client.js';
import { haversineMeters, GeoPoint } from '../src/routing/graph.js';

type GeoJsonFeature = {
  geometry?: { type: string; coordinates: unknown };
  properties?: Record<string, unknown>;
};

type GeoJsonFeatureCollection = {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
};

// Rough free-flow speed by road class, km/h -> m/s. Used only to derive a
// travel-time estimate from distance; real-time traffic is out of scope.
const SPEED_BY_HIGHWAY_KMH: Record<string, number> = {
  motorway: 90,
  motorway_link: 60,
  trunk: 70,
  trunk_link: 50,
  primary: 55,
  primary_link: 40,
  secondary: 45,
  secondary_link: 35,
  tertiary: 35,
  tertiary_link: 30,
  residential: 25,
  living_street: 15,
  unclassified: 30,
  service: 15,
  road: 25,
};
const DEFAULT_SPEED_KMH = 25;

function speedMetersPerSecond(highway: string | undefined): number {
  const kmh = (highway && SPEED_BY_HIGHWAY_KMH[highway]) || DEFAULT_SPEED_KMH;
  return kmh / 3.6;
}

// Round to ~1cm so the same real-world junction (shared by several ways)
// collapses onto one node id instead of one per way endpoint.
function nodeKey(lng: number, lat: number): string {
  return `${lat.toFixed(7)},${lng.toFixed(7)}`;
}

type DirectedEdge = {
  from: number;
  to: number;
  distanceMeters: number;
  timeSeconds: number;
};

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npx tsx scripts/import-osm-roads.ts <roads.geojson>');
    process.exit(1);
  }

  console.log(`Reading ${inputPath}...`);
  const raw = readFileSync(inputPath, 'utf8');
  const data = JSON.parse(raw) as GeoJsonFeatureCollection;

  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    console.error('Expected a GeoJSON FeatureCollection (osmium export output).');
    process.exit(1);
  }

  const nodeIdByKey = new Map<string, number>();
  const nodePoints = new Map<number, GeoPoint>();
  const edges: DirectedEdge[] = [];
  let nextNodeId = 1;
  let waysUsed = 0;
  let waysSkipped = 0;

  function getOrCreateNode(lng: number, lat: number): number {
    const key = nodeKey(lng, lat);
    const existing = nodeIdByKey.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const id = nextNodeId;
    nextNodeId += 1;
    nodeIdByKey.set(key, id);
    nodePoints.set(id, { lat, lng });
    return id;
  }

  for (const feature of data.features) {
    const geometry = feature.geometry;
    const props = feature.properties ?? {};
    const highway = typeof props.highway === 'string' ? props.highway : undefined;

    if (!geometry || geometry.type !== 'LineString' || !highway) {
      waysSkipped += 1;
      continue;
    }

    const coords = geometry.coordinates as [number, number][];
    if (!Array.isArray(coords) || coords.length < 2) {
      waysSkipped += 1;
      continue;
    }

    const onewayRaw = props.oneway;
    const oneway =
      onewayRaw === 'yes' || onewayRaw === 'true' || onewayRaw === '1'
        ? 'forward'
        : onewayRaw === '-1'
          ? 'reverse'
          : 'both';

    const speed = speedMetersPerSecond(highway);

    for (let i = 0; i < coords.length - 1; i += 1) {
      const [lngA, latA] = coords[i];
      const [lngB, latB] = coords[i + 1];

      const nodeA = getOrCreateNode(lngA, latA);
      const nodeB = getOrCreateNode(lngB, latB);
      if (nodeA === nodeB) {
        continue;
      }

      const distanceMeters = haversineMeters({ lat: latA, lng: lngA }, { lat: latB, lng: lngB });
      const timeSeconds = distanceMeters / speed;

      if (oneway !== 'reverse') {
        edges.push({ from: nodeA, to: nodeB, distanceMeters, timeSeconds });
      }
      if (oneway !== 'forward') {
        edges.push({ from: nodeB, to: nodeA, distanceMeters, timeSeconds });
      }
    }

    waysUsed += 1;
  }

  console.log(
    `Parsed ${waysUsed} road ways (skipped ${waysSkipped} non-road features) ` +
      `-> ${nodePoints.size} nodes, ${edges.length} directed edges.`,
  );

  if (nodePoints.size === 0) {
    console.error('No road nodes found — check the GeoJSON file and bbox.');
    process.exit(1);
  }

  const client = await pool.connect();
  try {
    console.log('Clearing any previously imported road network...');
    await client.query('TRUNCATE road_edges, road_nodes CASCADE');

    console.log(`Inserting ${nodePoints.size} nodes...`);
    const nodeEntries = [...nodePoints.entries()];
    const NODE_BATCH = 2000;
    for (let i = 0; i < nodeEntries.length; i += NODE_BATCH) {
      const batch = nodeEntries.slice(i, i + NODE_BATCH);
      const values: unknown[] = [];
      const rows = batch.map(([id, point], index) => {
        const base = index * 3;
        values.push(id, point.lat, point.lng);
        return `($${base + 1}, $${base + 2}, $${base + 3}, ST_SetSRID(ST_MakePoint($${base + 3}, $${base + 2}), 4326)::geography)`;
      });
      await client.query(
        `INSERT INTO road_nodes (id, lat, lng, geog) VALUES ${rows.join(', ')}
         ON CONFLICT (id) DO NOTHING`,
        values,
      );
      process.stdout.write(`  ${Math.min(i + NODE_BATCH, nodeEntries.length)}/${nodeEntries.length}\r`);
    }
    console.log('\nNodes inserted.');

    console.log(`Inserting ${edges.length} directed edges...`);
    const EDGE_BATCH = 2000;
    for (let i = 0; i < edges.length; i += EDGE_BATCH) {
      const batch = edges.slice(i, i + EDGE_BATCH);
      const values: unknown[] = [];
      const rows = batch.map((edge, index) => {
        const base = index * 4;
        values.push(edge.from, edge.to, edge.distanceMeters, edge.timeSeconds);
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`;
      });
      await client.query(
        `INSERT INTO road_edges (from_node, to_node, distance_meters, time_seconds)
         VALUES ${rows.join(', ')}`,
        values,
      );
      process.stdout.write(`  ${Math.min(i + EDGE_BATCH, edges.length)}/${edges.length}\r`);
    }
    console.log('\nEdges inserted.');
  } finally {
    client.release();
  }

  console.log('OSM road network import complete.');
  await pool.end();
}

main().catch((error) => {
  console.error('Import failed:', error);
  process.exit(1);
});
