// Correctness tests for A* — it must agree with Dijkstra on every answer
// (same optimal cost, same respect for one-way edges), on the same graphs
// used to validate Dijkstra. Only the number of nodes expanded to get
// there is allowed to differ.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RoadGraph } from './graph.js';
import { dijkstra } from './dijkstra.js';
import { astar } from './astar.js';

function buildTestGraph(): RoadGraph {
  const g = new RoadGraph();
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

test('finds the same optimal path as Dijkstra, not just a locally cheap one', () => {
  const g = buildTestGraph();
  const result = astar(g, 1, 5, 'distance');

  assert.equal(result.found, true);
  assert.deepEqual(result.path, [1, 2, 3, 4, 5]);
  assert.equal(result.distanceMeters, 400);
  assert.equal(result.timeSeconds, 40);
});

test('directed edges: forward route exists, reverse does not', () => {
  const g = buildTestGraph();
  assert.equal(astar(g, 1, 5, 'distance').found, true);
  assert.equal(astar(g, 5, 1, 'distance').found, false);
});

test('bidirectional edge is traversable both ways', () => {
  const g = new RoadGraph();
  g.addNode(10, 6.9, 79.86);
  g.addNode(11, 6.91, 79.87);
  g.addEdge(10, 11, { distanceMeters: 250, timeSeconds: 25, bidirectional: true });

  assert.equal(astar(g, 10, 11, 'distance').distanceMeters, 250);
  assert.equal(astar(g, 11, 10, 'distance').distanceMeters, 250);
});

test('start equals goal is a zero-length path', () => {
  const g = buildTestGraph();
  const result = astar(g, 3, 3, 'distance');

  assert.equal(result.found, true);
  assert.deepEqual(result.path, [3]);
  assert.equal(result.distanceMeters, 0);
});

test('unknown node is reported as not found, never crashes', () => {
  const g = buildTestGraph();
  assert.equal(astar(g, 1, 999, 'distance').found, false);
  assert.equal(astar(g, 999, 1, 'distance').found, false);
});

test('fastest route can differ from shortest route, same as Dijkstra', () => {
  const g = new RoadGraph();
  g.addNode(1, 6.9, 79.86);
  g.addNode(2, 6.92, 79.88);
  g.addNode(3, 6.91, 79.87);

  g.addEdge(1, 2, { distanceMeters: 3000, timeSeconds: 120 });
  g.addEdge(1, 3, { distanceMeters: 1000, timeSeconds: 200 });
  g.addEdge(3, 2, { distanceMeters: 1000, timeSeconds: 200 });

  const byDistance = astar(g, 1, 2, 'distance');
  const byTime = astar(g, 1, 2, 'time');

  assert.deepEqual(byDistance.path, [1, 3, 2]);
  assert.deepEqual(byTime.path, [1, 2]);
});

test('agrees with Dijkstra exactly on a larger grid graph (cost, not necessarily nodesExpanded)', () => {
  // 10x10 grid, 4-connected, bidirectional, haversine-derived edge costs.
  const g = new RoadGraph();
  const size = 10;
  const step = 0.002;

  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const id = row * size + col + 1;
      g.addNode(id, 6.9 + row * step, 79.86 + col * step);
    }
  }

  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const id = row * size + col + 1;
      if (col < size - 1) {
        g.addEdge(id, id + 1, { bidirectional: true });
      }
      if (row < size - 1) {
        g.addEdge(id, id + size, { bidirectional: true });
      }
    }
  }

  const start = 1;
  const goal = size * size;

  const dijkstraResult = dijkstra(g, start, goal, 'time');
  const astarResult = astar(g, start, goal, 'time');

  assert.equal(astarResult.found, true);
  assert.equal(dijkstraResult.found, true);
  // Same optimal cost — this is the property that actually matters.
  assert.ok(Math.abs(astarResult.timeSeconds - dijkstraResult.timeSeconds) < 1e-6);
  assert.ok(
    Math.abs(astarResult.distanceMeters - dijkstraResult.distanceMeters) < 1e-6,
  );
  // A* is goal-directed, so on a graph this size it should settle no more
  // nodes than Dijkstra (usually noticeably fewer).
  assert.ok(astarResult.nodesExpanded <= dijkstraResult.nodesExpanded);
});
