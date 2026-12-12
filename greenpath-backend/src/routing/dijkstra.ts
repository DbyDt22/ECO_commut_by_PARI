// Custom Dijkstra shortest-path router over the directed RoadGraph.
//
// Dijkstra finds the lowest-cost path from one node to another when every
// edge cost is non-negative (always true for distance or travel time). It
// settles nodes in increasing order of cost, which is why the first time it
// pops the goal, that cost is provably optimal.
//
// The edge cost can be either metres or seconds (the `weight` option), so the
// same router answers both "shortest" and "fastest" route — the proposal
// needs both. `nodesExpanded` is returned so Module 1's benchmark can compare
// Dijkstra against A* on how much of the graph each one explores.

import { RoadGraph, NodeId } from './graph.js';
import { MinHeap } from './min-heap.js';

export type RouteWeight = 'distance' | 'time';

export type RouteResult = {
  found: boolean;
  // Ordered list of node ids from start to goal (empty if unreachable).
  path: NodeId[];
  distanceMeters: number;
  timeSeconds: number;
  // How many nodes were settled — a measure of work done, used in benchmarks.
  nodesExpanded: number;
};

export function dijkstra(
  graph: RoadGraph,
  start: NodeId,
  goal: NodeId,
  weight: RouteWeight = 'time',
): RouteResult {
  const empty: RouteResult = {
    found: false,
    path: [],
    distanceMeters: 0,
    timeSeconds: 0,
    nodesExpanded: 0,
  };

  if (!graph.hasNode(start) || !graph.hasNode(goal)) {
    return empty;
  }

  // best[n] = lowest cost found so far from start to n (in the chosen unit).
  const best = new Map<NodeId, number>();
  // previous[n] = the node we arrived from on the best path to n, for
  // reconstructing the route once we reach the goal.
  const previous = new Map<NodeId, NodeId>();
  const settled = new Set<NodeId>();

  const frontier = new MinHeap<NodeId>();
  best.set(start, 0);
  frontier.push(start, 0);

  let nodesExpanded = 0;

  while (!frontier.isEmpty()) {
    const current = frontier.pop()!;

    // A node can sit in the heap more than once (we push on every
    // improvement rather than doing a decrease-key). Skip stale copies: the
    // first time we settle a node is its optimal cost.
    if (settled.has(current)) {
      continue;
    }
    settled.add(current);
    nodesExpanded += 1;

    if (current === goal) {
      break;
    }

    const currentCost = best.get(current)!;

    for (const edge of graph.neighbors(current)) {
      if (settled.has(edge.to)) {
        continue;
      }

      const step = weight === 'distance' ? edge.distanceMeters : edge.timeSeconds;
      const newCost = currentCost + step;

      if (newCost < (best.get(edge.to) ?? Infinity)) {
        best.set(edge.to, newCost);
        previous.set(edge.to, current);
        frontier.push(edge.to, newCost);
      }
    }
  }

  if (!settled.has(goal)) {
    return { ...empty, nodesExpanded };
  }

  // Walk the previous-pointers back from the goal, then reverse.
  const path: NodeId[] = [];
  let step: NodeId | undefined = goal;
  while (step !== undefined) {
    path.push(step);
    step = previous.get(step);
  }
  path.reverse();

  // Sum both metrics along the final path, so the caller gets distance AND
  // time regardless of which one was optimised.
  let distanceMeters = 0;
  let timeSeconds = 0;
  for (let i = 0; i < path.length - 1; i += 1) {
    for (const edge of graph.neighbors(path[i])) {
      if (edge.to === path[i + 1]) {
        distanceMeters += edge.distanceMeters;
        timeSeconds += edge.timeSeconds;
        break;
      }
    }
  }

  return {
    found: true,
    path,
    distanceMeters,
    timeSeconds,
    nodesExpanded,
  };
}
