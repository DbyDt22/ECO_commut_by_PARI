// The real-data counterpart to network.ts's hand-built demo graph.
//
// Two different jobs, deliberately split:
//  - buildGraphFromDb() loads every road_edges row into an in-memory
//    RoadGraph ONCE (cached for the life of the process), because the
//    actual Dijkstra/A* traversal must stay our own TypeScript code, not
//    a database query.
//  - nearestNodeViaPostgis() answers "closest road junction to this GPS
//    point" with a single indexed SQL query instead of a linear scan —
//    this is the "spatial nearest-node index" the proposal calls for,
//    and it matters once the graph has tens of thousands of nodes.

import { pool } from '../db/client.js';
import { RoadGraph, NodeId, GeoPoint } from './graph.js';

let cachedGraph: RoadGraph | null = null;
let cachedHasData: boolean | null = null;

// Cheap existence check so callers (and /api/route) can fall back to the
// small demo graph when no OSM data has been imported yet, instead of
// routing against an empty graph. Must never throw: road_nodes might not
// exist yet at all (migration not run), and that's just another reason to
// fall back to the demo graph, not an error.
export async function hasOsmData(): Promise<boolean> {
  if (cachedHasData !== null) {
    return cachedHasData;
  }
  try {
    const result = await pool.query('SELECT 1 FROM road_nodes LIMIT 1');
    cachedHasData = (result.rowCount ?? 0) > 0;
    return cachedHasData;
  } catch (error) {
    // Deliberately NOT cached: this is likely the migration not having run
    // yet (road_nodes doesn't exist), which is a startup-ordering issue,
    // not a permanent "no data" answer — caching false here would mean a
    // later successful migrate + import still never gets picked up without
    // a restart. Fall back to the demo graph for this call only.
    console.warn(
      'hasOsmData() check failed (road_nodes table may not exist yet) — falling back to the demo graph:',
      error,
    );
    return false;
  }
}

// Rows per round-trip when loading the graph. The whole-Sri-Lanka import
// is ~3.9M nodes and ~7.9M edges; reading that in one query buffers every
// row as a JS object before any of it is used, which alone overflowed the
// default heap. Keyset pagination keeps only one chunk alive at a time.
const LOAD_CHUNK = 250_000;

// Optional geographic bound on the in-memory graph, as
// ROUTING_BBOX=minLat,minLng,maxLat,maxLng (e.g. 6.85,79.82,7.00,79.95).
//
// Chunked loading bounds the *peak* while reading, but the finished graph
// still lives in memory for the life of the process, and that is what a
// small host runs out of: 589k directed edges measured ~344 MB of heap,
// which does not fit a 512 MB instance. This loads only the edges inside
// the box, so a large import can stay in the database while a modest host
// serves the area that is actually used. Unset = load everything.
type BoundingBox = { minLat: number; minLng: number; maxLat: number; maxLng: number };

function parseBoundingBox(raw: string | undefined): BoundingBox | null {
  if (!raw || !raw.trim()) return null;

  const parts = raw.split(',').map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    // Deliberately fatal rather than ignored: silently falling back to a
    // full load is how a typo turns into an out-of-memory kill in
    // production, which is far harder to diagnose than a startup error.
    throw new Error(
      `ROUTING_BBOX must be four numbers "minLat,minLng,maxLat,maxLng", got: ${raw}`,
    );
  }

  const [minLat, minLng, maxLat, maxLng] = parts;
  if (minLat >= maxLat || minLng >= maxLng) {
    throw new Error(
      `ROUTING_BBOX needs minLat < maxLat and minLng < maxLng, got: ${raw}`,
    );
  }

  return { minLat, minLng, maxLat, maxLng };
}

const boundingBox = parseBoundingBox(process.env.ROUTING_BBOX);

// Reused by every query that must respect the box, so the nearest-node
// lookup can never return a junction that was left out of the graph.
// Takes the table alias so both columns stay qualified inside a subquery.
// $1 and $2 are the caller's own parameters in all three uses.
const bboxSql = (alias: string) =>
  `${alias}.lat BETWEEN $3 AND $4 AND ${alias}.lng BETWEEN $5 AND $6`;

const bboxParams = (): number[] =>
  boundingBox
    ? [boundingBox.minLat, boundingBox.maxLat, boundingBox.minLng, boundingBox.maxLng]
    : [];

async function forEachChunk<Row extends { id: string }>(
  sql: (afterId: string) => string,
  onRow: (row: Row) => void,
  extraParams: unknown[] = [],
): Promise<void> {
  let afterId = '0';
  for (;;) {
    const result = await pool.query<Row>(sql(afterId), [afterId, LOAD_CHUNK, ...extraParams]);
    if (result.rows.length === 0) return;
    for (const row of result.rows) onRow(row);
    afterId = result.rows[result.rows.length - 1].id;
    if (result.rows.length < LOAD_CHUNK) return;
  }
}

export async function getOsmGraph(): Promise<RoadGraph> {
  if (cachedGraph) {
    return cachedGraph;
  }

  const graph = new RoadGraph();

  await forEachChunk<{ id: string; lat: number; lng: number }>(
    () =>
      `SELECT n.id, n.lat, n.lng FROM road_nodes n
       WHERE n.id > $1 ${boundingBox ? `AND ${bboxSql('n')}` : ''}
       ORDER BY n.id LIMIT $2`,
    (row) => graph.addNode(Number(row.id), row.lat, row.lng),
    bboxParams(),
  );

  let skippedOutsideBox = 0;

  await forEachChunk<{
    id: string;
    from_node: string;
    to_node: string;
    distance_meters: number;
    time_seconds: number;
  }>(
    () =>
      // The box is applied in SQL as well as in the check below. Filtering
      // only in JS still transfers and buffers every discarded row — on a
      // host that reloads the graph after each idle spin-down that is a
      // repeated cost in bandwidth and database compute, for rows that are
      // thrown away. Both endpoint tests are primary-key lookups.
      `SELECT e.id, e.from_node, e.to_node, e.distance_meters, e.time_seconds
       FROM road_edges e
       WHERE e.id > $1
       ${
         boundingBox
           ? `AND EXISTS (SELECT 1 FROM road_nodes a WHERE a.id = e.from_node AND ${bboxSql('a')})
              AND EXISTS (SELECT 1 FROM road_nodes b WHERE b.id = e.to_node AND ${bboxSql('b')})`
           : ''
       }
       ORDER BY e.id LIMIT $2`,
    (row) => {
      const from = Number(row.from_node);
      const to = Number(row.to_node);

      // With a bounding box, an edge is only usable when both of its
      // endpoints were loaded. Checking graph membership rather than
      // repeating the box test in SQL keeps the edge set consistent with
      // the node set by construction, and avoids a join over every row.
      if (boundingBox && !(graph.hasNode(from) && graph.hasNode(to))) {
        skippedOutsideBox += 1;
        return;
      }

      // Edges are already directed one-per-row in the table (the importer
      // writes two rows for a two-way street), so never pass
      // bidirectional: true here — that would double every edge.
      graph.addEdge(from, to, {
        distanceMeters: row.distance_meters,
        timeSeconds: row.time_seconds,
      });
    },
    bboxParams(),
  );

  console.log(
    `Loaded OSM road graph: ${graph.nodeCount} nodes, ${graph.edgeCount} directed edges` +
      (boundingBox
        ? ` (ROUTING_BBOX ${process.env.ROUTING_BBOX}; ${skippedOutsideBox} edges outside it skipped).`
        : '.'),
  );

  cachedGraph = graph;
  return graph;
}

// The indexed nearest-node lookup: Postgres uses the GiST index on
// road_nodes.geog to find this without scanning the table, via the
// "<->" K-nearest-neighbour distance operator.
export async function nearestNodeViaPostgis(point: GeoPoint): Promise<NodeId | null> {
  // The box must constrain this too. The database can hold a wider import
  // than the graph loaded under ROUTING_BBOX, and returning a junction that
  // is not in the graph would hand A* a start node with no neighbours — the
  // route would come back "not found" for a point that is perfectly
  // routable, which looks like a routing bug rather than a bounds setting.
  const result = await pool.query<{ id: string }>(
    `SELECT id
     FROM road_nodes
     ${boundingBox ? `WHERE ${bboxSql('road_nodes')}` : ''}
     ORDER BY geog <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
     LIMIT 1`,
    [point.lng, point.lat, ...bboxParams()],
  );

  if (result.rows.length === 0) {
    return null;
  }

  return Number(result.rows[0].id);
}
