// Turns a pair of raw GPS coordinates into a routed path. This is the one
// place /api/route (and later, other modules' internal calls) goes
// through — the "route-cost oracle" the proposal describes.
//
// Two data sources, chosen automatically:
//  - No OSM data imported yet -> the small hand-built demo graph
//    (network.ts), with its own in-memory nearest-node scan. Good enough
//    to develop and test against without any extra setup.
//  - OSM data imported (Module 1 Step 4) -> the real road graph loaded
//    from road_nodes/road_edges (osm-network.ts), with the GPS-to-
//    junction snap done via PostGIS's indexed nearest-neighbour query
//    instead of scanning every node.
//
// The router itself is always our own A* (haversine heuristic over the
// custom Dijkstra base) — PostGIS supplies data and the spatial index,
// never the route-finding itself.

import { RoadGraph, GeoPoint, NodeId } from './graph.js';
import { astar } from './astar.js';
import { RouteWeight } from './dijkstra.js';
import { getGraph } from './network.js';
import { hasOsmData, getOsmGraph, nearestNodeViaPostgis } from './osm-network.js';

export type RouteServiceResult =
  | {
      found: true;
      distanceMeters: number;
      timeSeconds: number;
      nodesExpanded: number;
      source: 'demo' | 'osm';
      // The path as coordinates, ready for the mobile app to draw as a
      // polyline — callers never see raw graph node ids.
      path: GeoPoint[];
    }
  | {
      found: false;
    };

async function resolveNetwork(): Promise<{
  graph: RoadGraph;
  nearestNode: (point: GeoPoint) => Promise<NodeId | null> | NodeId | null;
  source: 'demo' | 'osm';
}> {
  if (await hasOsmData()) {
    const graph = await getOsmGraph();
    return { graph, nearestNode: nearestNodeViaPostgis, source: 'osm' };
  }

  const graph = getGraph();
  return { graph, nearestNode: (point) => graph.nearestNode(point), source: 'demo' };
}

export async function computeRoute(
  origin: GeoPoint,
  destination: GeoPoint,
  weight: RouteWeight = 'time',
): Promise<RouteServiceResult> {
  const { graph, nearestNode, source } = await resolveNetwork();

  const startNode = await nearestNode(origin);
  const goalNode = await nearestNode(destination);

  if (startNode === null || goalNode === null) {
    return { found: false };
  }

  const result = astar(graph, startNode, goalNode, weight);

  if (!result.found) {
    return { found: false };
  }

  const path = result.path.map((nodeId) => graph.getPoint(nodeId)!);

  return {
    found: true,
    distanceMeters: result.distanceMeters,
    timeSeconds: result.timeSeconds,
    nodesExpanded: result.nodesExpanded,
    source,
    path,
  };
}
