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

async function forEachChunk<Row extends { id: string }>(
  sql: (afterId: string) => string,
  onRow: (row: Row) => void,
): Promise<void> {
  let afterId = '0';
  for (;;) {
    const result = await pool.query<Row>(sql(afterId), [afterId, LOAD_CHUNK]);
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
    () => 'SELECT id, lat, lng FROM road_nodes WHERE id > $1 ORDER BY id LIMIT $2',
    (row) => graph.addNode(Number(row.id), row.lat, row.lng),
  );

  await forEachChunk<{
    id: string;
    from_node: string;
    to_node: string;
    distance_meters: number;
    time_seconds: number;
  }>(
    () =>
      `SELECT id, from_node, to_node, distance_meters, time_seconds
       FROM road_edges WHERE id > $1 ORDER BY id LIMIT $2`,
    (row) => {
      // Edges are already directed one-per-row in the table (the importer
      // writes two rows for a two-way street), so never pass
      // bidirectional: true here — that would double every edge.
      graph.addEdge(Number(row.from_node), Number(row.to_node), {
        distanceMeters: row.distance_meters,
        timeSeconds: row.time_seconds,
      });
    },
  );

  console.log(
    `Loaded OSM road graph: ${graph.nodeCount} nodes, ${graph.edgeCount} directed edges.`,
  );

  cachedGraph = graph;
  return graph;
}

// The indexed nearest-node lookup: Postgres uses the GiST index on
// road_nodes.geog to find this without scanning the table, via the
// "<->" K-nearest-neighbour distance operator.
export async function nearestNodeViaPostgis(point: GeoPoint): Promise<NodeId | null> {
  const result = await pool.query<{ id: string }>(
    `SELECT id
     FROM road_nodes
     ORDER BY geog <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
     LIMIT 1`,
    [point.lng, point.lat],
  );

  if (result.rows.length === 0) {
    return null;
  }

  return Number(result.rows[0].id);
}
