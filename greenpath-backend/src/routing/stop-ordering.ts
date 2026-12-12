// Multi-stop ordering: given a fixed start and end (the shuttle's own
// origin and final destination) and a set of pickup/dropoff stops that
// must happen somewhere in between, find a good visiting order.
//
// This is an open-path Travelling Salesman Problem (start and end are
// fixed, only the middle stops can be reordered). Exact TSP is
// NP-hard, so — as is standard practice — this uses a classic two-stage
// heuristic:
//   1. Nearest-neighbour construction: a fast, greedy starting tour.
//   2. 2-opt local search: repeatedly uncrosses the tour by reversing
//      segments whenever that shortens the total distance, until no
//      single reversal helps any more.
//
// Distances here are straight-line (haversine), not routed through
// astar/computeRoute. That's deliberate: ordering many stops needs many
// pairwise distances, and the real road distance is only needed once the
// final order is fixed (the caller can then call computeRoute() leg by
// leg for the actual polyline/time). Using haversine for the ordering
// heuristic itself is standard practice in ride-pooling systems.

import { GeoPoint, haversineMeters } from './graph.js';

export type StopOrderResult = {
  order: GeoPoint[];
  totalDistanceMeters: number;
};

function tourDistance(start: GeoPoint, order: GeoPoint[], end: GeoPoint): number {
  let total = 0;
  let previous = start;
  for (const stop of order) {
    total += haversineMeters(previous, stop);
    previous = stop;
  }
  total += haversineMeters(previous, end);
  return total;
}

// Stage 1: always jump to whichever remaining stop is closest to wherever
// we currently are. Fast (O(n^2)) and a reasonable starting point, but can
// leave obviously-crossing routes behind (e.g. zig-zagging back over
// ground already covered) — that's what 2-opt fixes next.
function nearestNeighborOrder(start: GeoPoint, stops: GeoPoint[]): GeoPoint[] {
  const remaining = [...stops];
  const order: GeoPoint[] = [];
  let current = start;

  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const distance = haversineMeters(current, remaining[i]);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }

    const [next] = remaining.splice(bestIndex, 1);
    order.push(next);
    current = next;
  }

  return order;
}

// Stage 2: classic 2-opt. For every pair of edges in the tour, check
// whether reversing the stretch of stops between them shortens the total
// distance; if so, keep the reversal. Repeat until a full pass finds no
// improvement. This is the step that untangles routes that double back
// on themselves — the textbook failure mode of nearest-neighbour alone.
function twoOptImprove(start: GeoPoint, initialOrder: GeoPoint[], end: GeoPoint): GeoPoint[] {
  let order = [...initialOrder];
  if (order.length < 2) {
    return order;
  }

  let improved = true;
  while (improved) {
    improved = false;

    for (let i = 0; i < order.length - 1; i += 1) {
      for (let k = i + 1; k < order.length; k += 1) {
        // 'prevPoint' is the stop just before position i (or `start` if i
        // is the first stop); 'afterPoint' is the stop just after
        // position k (or `end` if k is the last stop).
        const prevPoint = i === 0 ? start : order[i - 1];
        const afterPoint = k === order.length - 1 ? end : order[k + 1];

        const currentCost =
          haversineMeters(prevPoint, order[i]) + haversineMeters(order[k], afterPoint);
        const swappedCost =
          haversineMeters(prevPoint, order[k]) + haversineMeters(order[i], afterPoint);

        if (swappedCost < currentCost - 1e-9) {
          // Reverse the segment order[i..k] in place.
          const segment = order.slice(i, k + 1).reverse();
          order = [...order.slice(0, i), ...segment, ...order.slice(k + 1)];
          improved = true;
        }
      }
    }
  }

  return order;
}

export function orderStops(start: GeoPoint, stops: GeoPoint[], end: GeoPoint): StopOrderResult {
  if (stops.length === 0) {
    return { order: [], totalDistanceMeters: haversineMeters(start, end) };
  }

  const initial = nearestNeighborOrder(start, stops);
  const improved = twoOptImprove(start, initial, end);

  return {
    order: improved,
    totalDistanceMeters: tourDistance(start, improved, end),
  };
}
