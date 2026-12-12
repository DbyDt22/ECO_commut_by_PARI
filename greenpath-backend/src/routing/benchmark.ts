// Dijkstra vs A* benchmark — Module 1 Step 3's deliverable.
//
// Builds a city-sized synthetic road grid (not the tiny 7-node demo graph
// used by /api/route) and times both routers finding the same corner-to-
// corner route, reporting latency and nodes expanded for each. The point
// isn't that either is "slow" at this size — it's to show the heuristic
// measurably cuts down the search, the way it will matter once the graph
// is the full OpenStreetMap Sri Lanka extract (Step 4).
//
// Run: npx tsx src/routing/benchmark.ts

import { RoadGraph } from './graph.js';
import { dijkstra } from './dijkstra.js';
import { astar } from './astar.js';

// A perfectly uniform grid is the WORST case for A*: every monotone
// staircase path from corner to corner has exactly the same cost, so
// nothing can be pruned — thousands of nodes tie for "on some shortest
// path." Real streets aren't uniform (some are faster than others), so a
// seeded per-edge speed variation is added here to make the benchmark
// represent an actual road network instead of this degenerate case.
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function buildGridGraph(size: number): RoadGraph {
  const g = new RoadGraph();
  const step = 0.002; // ~220m between adjacent junctions
  const random = seededRandom(42);

  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const id = row * size + col + 1;
      g.addNode(id, 6.9 + row * step, 79.86 + col * step);
    }
  }

  // Speed varies per edge between ~25 km/h (back street) and ~55 km/h
  // (main road) — still always <= the benchmark's own admissible-heuristic
  // assumption inside astar.ts (120 km/h), so A* stays correct.
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const id = row * size + col + 1;
      if (col < size - 1) {
        g.addEdge(id, id + 1, {
          bidirectional: true,
          speedMetersPerSecond: 7 + random() * 8,
        });
      }
      if (row < size - 1) {
        g.addEdge(id, id + size, {
          bidirectional: true,
          speedMetersPerSecond: 7 + random() * 8,
        });
      }
    }
  }

  return g;
}

function timeIt<T>(fn: () => T): { result: T; ms: number } {
  const started = performance.now();
  const result = fn();
  const ms = performance.now() - started;
  return { result, ms };
}

function runBenchmark(
  size: number,
  runs: number,
  goalFraction: number,
  label: string,
): void {
  const graph = buildGridGraph(size);
  const start = 1;
  // goalFraction=1.0 is the opposite corner (longest possible route);
  // smaller fractions simulate a shorter, more typical trip within a big
  // map — the case A*'s pruning actually matters for in practice.
  const goalRow = Math.round((size - 1) * goalFraction);
  const goalCol = Math.round((size - 1) * goalFraction);
  const goal = goalRow * size + goalCol + 1;

  console.log(
    `\n--- Grid ${size}x${size} (${graph.nodeCount} nodes, ${graph.edgeCount} directed edges) — ${label}, ${runs} run(s) ---`,
  );

  let dijkstraMsTotal = 0;
  let astarMsTotal = 0;
  let dijkstraNodes = 0;
  let astarNodes = 0;
  let agreed = true;

  for (let i = 0; i < runs; i += 1) {
    const { result: d, ms: dMs } = timeIt(() => dijkstra(graph, start, goal, 'time'));
    const { result: a, ms: aMs } = timeIt(() => astar(graph, start, goal, 'time'));

    dijkstraMsTotal += dMs;
    astarMsTotal += aMs;
    dijkstraNodes = d.nodesExpanded;
    astarNodes = a.nodesExpanded;

    if (
      !d.found ||
      !a.found ||
      Math.abs(d.timeSeconds - a.timeSeconds) > 1e-6 ||
      Math.abs(d.distanceMeters - a.distanceMeters) > 1e-6
    ) {
      agreed = false;
    }
  }

  const reduction = ((1 - astarNodes / dijkstraNodes) * 100).toFixed(1);

  console.log(`Dijkstra: nodesExpanded=${dijkstraNodes}  avg=${(dijkstraMsTotal / runs).toFixed(3)}ms`);
  console.log(`A*:       nodesExpanded=${astarNodes}  avg=${(astarMsTotal / runs).toFixed(3)}ms`);
  console.log(`A* expanded ${reduction}% fewer nodes than Dijkstra for the same optimal route.`);
  console.log(`Same optimal cost on every run: ${agreed ? 'YES' : 'NO (BUG)'}`);
}

runBenchmark(30, 10, 1.0, 'corner-to-corner (worst case for A*)');
runBenchmark(30, 10, 0.25, 'short local trip');
runBenchmark(80, 5, 1.0, 'corner-to-corner (worst case for A*)');
runBenchmark(80, 5, 0.2, 'short local trip');
