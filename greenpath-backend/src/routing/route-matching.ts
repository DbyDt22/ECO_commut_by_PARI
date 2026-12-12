// Route-overlap matching: decides whether a rider's requested trip is a
// good fit for an existing shuttle/driver route, and — given many riders
// and many candidate routes — greedily assigns riders to routes.
//
// The core question for one rider + one candidate route is: "how much
// extra distance would the candidate have to drive to also pick this
// rider up and drop them off?" That's the "cheapest insertion" heuristic
// used in real ride-pooling systems: try inserting the rider's pickup and
// dropoff at every possible position in the candidate's existing stop
// sequence, and keep whichever position adds the least distance. If that
// minimum extra distance is within the allowed detour limit, it's a match
// — a request that would force a huge detour is correctly rejected even
// if the pickup point itself is geographically close to the route.
//
// Distances here are straight-line (haversine), same rationale as
// stop-ordering.ts: cheap enough to try many insertion positions across
// many candidate routes, with the real routed distance/time computed
// afterward (via computeRoute) only for whichever match is actually taken.

import { GeoPoint, haversineMeters } from './graph.js';

export type RideRequest = {
  id: string;
  pickup: GeoPoint;
  dropoff: GeoPoint;
  // Whether this rider is eligible to book a women-only route. A request
  // with this false can still match an ordinary (non-women-only) route —
  // it only matters when the candidate route itself is women-only.
  eligibleForWomenOnly?: boolean;
};

export type CandidateRoute = {
  id: string;
  // The route's current ordered stops, start to end. Starts as just
  // [origin, destination] for an empty shuttle; grows as riders are
  // assigned to it via insertion.
  stops: GeoPoint[];
  womenOnly?: boolean;
};

export type InsertionResult = {
  // The route's stops with the pickup/dropoff inserted at their best
  // (cheapest) position, pickup always before dropoff.
  stopsWithInsertion: GeoPoint[];
  extraDistanceMeters: number;
};

// Tries every pickup position i and every dropoff position j >= i among
// the route's existing stops, and returns whichever (i, j) adds the least
// total distance to the route. O(n^2) in the number of existing stops,
// which is fine — a single shuttle's stop list is small (tens, not
// thousands).
export function bestInsertion(routeStops: GeoPoint[], pickup: GeoPoint, dropoff: GeoPoint): InsertionResult {
  const n = routeStops.length;
  let best: InsertionResult | null = null;

  function segmentCost(stops: GeoPoint[]): number {
    let total = 0;
    for (let i = 0; i < stops.length - 1; i += 1) {
      total += haversineMeters(stops[i], stops[i + 1]);
    }
    return total;
  }

  const baseCost = segmentCost(routeStops);

  for (let i = 0; i <= n; i += 1) {
    for (let j = i; j <= n; j += 1) {
      const withPickup = [...routeStops.slice(0, i), pickup, ...routeStops.slice(i)];
      // dropoff goes after pickup, so its insertion index shifts by 1
      // once we've already inserted pickup at i.
      const dropoffIndex = j + 1;
      const withBoth = [
        ...withPickup.slice(0, dropoffIndex),
        dropoff,
        ...withPickup.slice(dropoffIndex),
      ];

      const extra = segmentCost(withBoth) - baseCost;

      if (!best || extra < best.extraDistanceMeters) {
        best = { stopsWithInsertion: withBoth, extraDistanceMeters: extra };
      }
    }
  }

  // n=0 case (brand-new route with no stops yet) is handled by the loops
  // above (i=0, j=0 is the only option), but guard anyway for clarity.
  return best ?? { stopsWithInsertion: [pickup, dropoff], extraDistanceMeters: haversineMeters(pickup, dropoff) };
}

export type RouteMatch = {
  routeId: string;
  extraDistanceMeters: number;
  stopsWithInsertion: GeoPoint[];
};

// Ranks every candidate route that's actually eligible for this request
// (women-only rule respected) and within the detour limit, cheapest
// (least extra distance) first.
export function matchRideToRoutes(
  request: RideRequest,
  candidates: CandidateRoute[],
  detourLimitMeters: number,
): RouteMatch[] {
  const matches: RouteMatch[] = [];

  for (const candidate of candidates) {
    if (candidate.womenOnly && !request.eligibleForWomenOnly) {
      continue;
    }

    const insertion = bestInsertion(candidate.stops, request.pickup, request.dropoff);
    if (insertion.extraDistanceMeters <= detourLimitMeters) {
      matches.push({
        routeId: candidate.id,
        extraDistanceMeters: insertion.extraDistanceMeters,
        stopsWithInsertion: insertion.stopsWithInsertion,
      });
    }
  }

  matches.sort((a, b) => a.extraDistanceMeters - b.extraDistanceMeters);
  return matches;
}

export type Assignment = {
  requestId: string;
  routeId: string;
  extraDistanceMeters: number;
};

export type GreedyAssignmentResult = {
  assignments: Assignment[];
  unassignedRequestIds: string[];
};

// Greedily assigns every request to a route: repeatedly finds the
// single cheapest (request, route) pairing across everything still
// unassigned, commits it (updating that route's stops in place, so the
// NEXT cheapest pairing is evaluated against the route as it will
// actually look after this rider is added), and repeats until nothing
// more can be matched within the detour limit. This models several
// riders sharing one shuttle: the route's stop list genuinely grows one
// rider at a time, in the order that keeps everyone's total detour as
// small as possible.
export function greedyAssignRides(
  requests: RideRequest[],
  candidates: CandidateRoute[],
  detourLimitMeters: number,
): GreedyAssignmentResult {
  // Work on our own copies so the caller's input isn't mutated.
  const routesById = new Map<string, CandidateRoute>(
    candidates.map((route) => [route.id, { ...route, stops: [...route.stops] }]),
  );
  const pendingRequests = new Map<string, RideRequest>(requests.map((r) => [r.id, r]));

  const assignments: Assignment[] = [];

  while (pendingRequests.size > 0) {
    let best: { requestId: string; routeId: string; match: RouteMatch } | null = null;

    for (const request of pendingRequests.values()) {
      const liveCandidates = [...routesById.values()];
      const matches = matchRideToRoutes(request, liveCandidates, detourLimitMeters);
      if (matches.length === 0) {
        continue;
      }
      const top = matches[0];
      if (!best || top.extraDistanceMeters < best.match.extraDistanceMeters) {
        best = { requestId: request.id, routeId: top.routeId, match: top };
      }
    }

    if (!best) {
      // Nothing left can be matched to anything within the detour limit.
      break;
    }

    const route = routesById.get(best.routeId)!;
    route.stops = best.match.stopsWithInsertion;

    assignments.push({
      requestId: best.requestId,
      routeId: best.routeId,
      extraDistanceMeters: best.match.extraDistanceMeters,
    });
    pendingRequests.delete(best.requestId);
  }

  return {
    assignments,
    unassignedRequestIds: [...pendingRequests.keys()],
  };
}
