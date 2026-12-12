// The in-memory road graph used by the /api/route endpoint.
//
// This is a small HAND-BUILT demo network (a handful of junctions around
// Colombo) so the routing API can be built, tested and demoed end-to-end
// right now. Module 1 Step 4 replaces this file's contents with the real
// OpenStreetMap Sri Lanka extract (loaded into PostGIS, with a spatial
// nearest-node index) — nothing outside this file needs to change when that
// happens, because route-service.ts only ever calls getGraph().

import { RoadGraph } from './graph.js';

let graph: RoadGraph | null = null;

function buildDemoGraph(): RoadGraph {
  const g = new RoadGraph();

  // A loose grid of junctions along the Colombo–Rajagiriya corridor, just
  // enough nodes and streets to exercise real routing (multiple paths,
  // a one-way street, dead ends).
  g.addNode(1, 6.9271, 79.8612); // Colombo Fort
  g.addNode(2, 6.9147, 79.8728); // Town Hall
  g.addNode(3, 6.9061, 79.8737); // Borella
  g.addNode(4, 6.9007, 79.8995); // Rajagiriya
  g.addNode(5, 6.8905, 79.8565); // Kirulapone
  g.addNode(6, 6.9344, 79.8428); // Maradana
  g.addNode(7, 6.9219, 79.8561); // Slave Island

  // Two-way main roads.
  g.addEdge(1, 7, { bidirectional: true });
  g.addEdge(7, 2, { bidirectional: true });
  g.addEdge(2, 3, { bidirectional: true });
  g.addEdge(3, 4, { bidirectional: true });
  g.addEdge(2, 5, { bidirectional: true });
  g.addEdge(1, 6, { bidirectional: true });
  g.addEdge(6, 2, { bidirectional: true });

  // A one-way street: Borella -> Kirulapone only (no direct reverse edge),
  // so routing has to detour back through Town Hall on the way back.
  g.addEdge(3, 5, { bidirectional: false });

  return g;
}

// Lazily built, shared for the life of the process.
export function getGraph(): RoadGraph {
  if (!graph) {
    graph = buildDemoGraph();
  }
  return graph;
}
