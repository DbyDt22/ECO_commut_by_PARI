// A* shortest-path router — same contract as dijkstra(), but guided by a
// heuristic so it typically expands far fewer nodes to reach the same
// provably-optimal answer.
//
// A* is Dijkstra plus a "how far is this node from the goal, at best"
// guess (the heuristic). As long as the guess never OVERESTIMATES the true
// remaining cost (an "admissible" heuristic), A* still finds the optimal
// path — it just explores the graph in a more goal-directed order instead
// of growing a uniform circle outward from the start.
//
// The heuristic here is the haversine (straight-line, great-circle)
// distance to the goal. That's always a lower bound on real road distance
// (no road is shorter than a straight line), which is exactly what
// admissibility requires. For the 'time' weighting, the same straight-line
// distance is converted to a lower-bound travel time by dividing by a
// generous maximum road speed — again guaranteed not to overestimate.

import { RoadGraph, NodeId, haversineMeters } from './graph.js';
import { MinHeap } from './min-heap.js';
import { RouteWeight, RouteResult } from './dijkstra.js';

// 120 km/h in m/s — faster than any real road this app routes on, so
// straight-line-distance / MAX_SPEED_MPS is always <= the true travel time.
const MAX_SPEED_MPS = 33.33;

export function astar(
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

  const goalPoint = graph.getPoint(goal)!;

  function heuristic(node: NodeId): number {
    const straightLine = haversineMeters(graph.getPoint(node)!, goalPoint);
    return weight === 'distance' ? straightLine : straightLine / MAX_SPEED_MPS;
  }

  // gScore[n] = lowest *actual* cost found so far from start to n.
  const gScore = new Map<NodeId, number>();
  // previous[n] = the node we arrived from on the best path to n.
  const previous = new Map<NodeId, NodeId>();
  const settled = new Set<NodeId>();

  // The heap is ordered by gScore + heuristic (estimated total cost via
  // this node), not gScore alone — that's the only difference from
  // Dijkstra's frontier ordering.
  const frontier = new MinHeap<NodeId>();
  gScore.set(start, 0);
  frontier.push(start, heuristic(start));

  let nodesExpanded = 0;

  while (!frontier.isEmpty()) {
    const current = frontier.pop()!;

    if (settled.has(current)) {
      continue;
    }
    settled.add(current);
    nodesExpanded += 1;

    if (current === goal) {
      break;
    }

    const currentCost = gScore.get(current)!;

    for (const edge of graph.neighbors(current)) {
      if (settled.has(edge.to)) {
        continue;
      }

      const step = weight === 'distance' ? edge.distanceMeters : edge.timeSeconds;
      const newCost = currentCost + step;

      if (newCost < (gScore.get(edge.to) ?? Infinity)) {
        gScore.set(edge.to, newCost);
        previous.set(edge.to, current);
        frontier.push(edge.to, newCost + heuristic(edge.to));
      }
    }
  }

  if (!settled.has(goal)) {
    return { ...empty, nodesExpanded };
  }

  const path: NodeId[] = [];
  let step: NodeId | undefined = goal;
  while (step !== undefined) {
    path.push(step);
    step = previous.get(step);
  }
  path.reverse();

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
