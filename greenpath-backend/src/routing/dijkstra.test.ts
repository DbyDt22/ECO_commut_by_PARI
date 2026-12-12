// Correctness tests for the custom Dijkstra router.
//
// Run: npx tsx --test src/routing/dijkstra.test.ts
//
// These use a small hand-built graph whose shortest paths are known by
// inspection, so the router's answers can be checked exactly — this is the
// Module 1 "computed paths against manually verified routes" + "one-way
// (directed graph) checks" deliverable, in miniature.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RoadGraph } from './graph.js';
import { dijkstra } from './dijkstra.js';

// Builds this directed graph (edge labels are distances in metres):
//
//        100        100        100        100
//   (1) -----> (2) -----> (3) -----> (4) -----> (5)
//     \          \                  ^
//      \ 500      \ 500             | (all edges point forward only)
//       v          v                |
//       (3) <------+----------------+
//
// Concretely the edges are:
//   1->2 (100), 1->3 (500), 2->3 (100), 2->4 (500), 3->4 (100), 4->5 (100)
// Shortest 1->5 by distance is 1->2->3->4->5 = 400, beating the two
// 700-metre alternatives, so a correct router must NOT just take the first
// cheap edge — it has to weigh the whole path.
function buildTestGraph(): RoadGraph {
  const g = new RoadGraph();
  // Coordinates are placeholders here; these tests weight by explicit
  // distances, not geography.
  for (let id = 1; id <= 5; id += 1) {
    g.addNode(id, 6.9 + id * 0.001, 79.86 + id * 0.001);
  }
  g.addEdge(1, 2, { distanceMeters: 100, timeSeconds: 10 });
  g.addEdge(1, 3, { distanceMeters: 500, timeSeconds: 50 });
  g.addEdge(2, 3, { distanceMeters: 100, timeSeconds: 10 });
  g.addEdge(2, 4, { distanceMeters: 500, timeSeconds: 50 });
  g.addEdge(3, 4, { distanceMeters: 100, timeSeconds: 10 });
  g.addEdge(4, 5, { distanceMeters: 100, timeSeconds: 10 });
  return g;
}

test('finds the optimal path, not just a locally cheap one', () => {
  const g = buildTestGraph();
  const result = dijkstra(g, 1, 5, 'distance');

  assert.equal(result.found, true);
  assert.deepEqual(result.path, [1, 2, 3, 4, 5]);
  assert.equal(result.distanceMeters, 400);
  assert.equal(result.timeSeconds, 40);
});

test('directed edges: forward route exists, reverse does not', () => {
  const g = buildTestGraph();

  // All edges point forward, so 1 can reach 5...
  assert.equal(dijkstra(g, 1, 5, 'distance').found, true);
  // ...but 5 can reach nothing (no reverse edges) — the directed graph is
  // respected, which is what one-way streets require.
  assert.equal(dijkstra(g, 5, 1, 'distance').found, false);
});

test('bidirectional edge is traversable both ways', () => {
  const g = new RoadGraph();
  g.addNode(10, 6.90, 79.86);
  g.addNode(11, 6.91, 79.87);
  g.addEdge(10, 11, { distanceMeters: 250, timeSeconds: 25, bidirectional: true });

  assert.equal(dijkstra(g, 10, 11, 'distance').distanceMeters, 250);
  assert.equal(dijkstra(g, 11, 10, 'distance').distanceMeters, 250);
});

test('start equals goal is a zero-length path', () => {
  const g = buildTestGraph();
  const result = dijkstra(g, 3, 3, 'distance');

  assert.equal(result.found, true);
  assert.deepEqual(result.path, [3]);
  assert.equal(result.distanceMeters, 0);
});

test('unknown node is reported as not found, never crashes', () => {
  const g = buildTestGraph();
  assert.equal(dijkstra(g, 1, 999, 'distance').found, false);
  assert.equal(dijkstra(g, 999, 1, 'distance').found, false);
});

test('fastest route can differ from shortest route', () => {
  // 1->2 is long but fast (motorway); 1->3->2 is short but slow (back
  // streets). Distance picks one, time picks the other.
  const g = new RoadGraph();
  g.addNode(1, 6.90, 79.86);
  g.addNode(2, 6.92, 79.88);
  g.addNode(3, 6.91, 79.87);

  g.addEdge(1, 2, { distanceMeters: 3000, timeSeconds: 120 }); // direct, fast
  g.addEdge(1, 3, { distanceMeters: 1000, timeSeconds: 200 });
  g.addEdge(3, 2, { distanceMeters: 1000, timeSeconds: 200 }); // 2000 m / 400 s

  const byDistance = dijkstra(g, 1, 2, 'distance');
  const byTime = dijkstra(g, 1, 2, 'time');

  assert.deepEqual(byDistance.path, [1, 3, 2]); // 2000 m < 3000 m
  assert.deepEqual(byTime.path, [1, 2]); // 120 s < 400 s
});
