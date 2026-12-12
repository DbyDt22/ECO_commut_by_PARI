import test from 'node:test';
import assert from 'node:assert/strict';
import { bestInsertion, matchRideToRoutes, greedyAssignRides, RideRequest, CandidateRoute } from './route-matching.js';
import { GeoPoint, haversineMeters } from './graph.js';

test('bestInsertion finds the cheap on-the-way insertion over a costly detour', () => {
  // A straight route from (0,0) to (0, 0.02). A pickup/dropoff pair that
  // sits almost exactly on that line should cost very little to insert.
  const routeStops: GeoPoint[] = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.02 },
  ];
  const pickup: GeoPoint = { lat: 0.0001, lng: 0.01 }; // basically on the line
  const dropoff: GeoPoint = { lat: 0.0001, lng: 0.015 };

  const result = bestInsertion(routeStops, pickup, dropoff);

  // The direct route is roughly 2.2km (0.02 deg of longitude near the
  // equator); a near-on-the-line insertion should add well under 1km.
  assert.ok(result.extraDistanceMeters < 1000);
  assert.ok(result.stopsWithInsertion.includes(pickup));
  assert.ok(result.stopsWithInsertion.includes(dropoff));
  // Pickup must come before dropoff in the resulting order.
  assert.ok(
    result.stopsWithInsertion.indexOf(pickup) < result.stopsWithInsertion.indexOf(dropoff),
  );
});

test('bestInsertion costs much more for a pickup far off the route', () => {
  const routeStops: GeoPoint[] = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.02 },
  ];
  // Near the line.
  const onRoute = bestInsertion(routeStops, { lat: 0.0001, lng: 0.01 }, { lat: 0.0001, lng: 0.015 });
  // Far away in a different direction entirely.
  const offRoute = bestInsertion(routeStops, { lat: 0.5, lng: 0.5 }, { lat: 0.51, lng: 0.52 });

  assert.ok(offRoute.extraDistanceMeters > onRoute.extraDistanceMeters);
});

test('matchRideToRoutes rejects a route beyond the detour limit, accepts one within it', () => {
  const nearRoute: CandidateRoute = {
    id: 'near',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.02 }],
  };
  const farRoute: CandidateRoute = {
    id: 'far',
    stops: [{ lat: 1, lng: 1 }, { lat: 1, lng: 1.02 }],
  };

  const request: RideRequest = {
    id: 'r1',
    pickup: { lat: 0.0001, lng: 0.01 },
    dropoff: { lat: 0.0001, lng: 0.015 },
  };

  const matches = matchRideToRoutes(request, [nearRoute, farRoute], 1000);

  assert.equal(matches.length, 1);
  assert.equal(matches[0].routeId, 'near');
});

test('matchRideToRoutes excludes women-only routes for non-eligible riders', () => {
  const womenOnlyRoute: CandidateRoute = {
    id: 'w',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.02 }],
    womenOnly: true,
  };
  const openRoute: CandidateRoute = {
    id: 'open',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.02 }],
  };

  const requestNotEligible: RideRequest = {
    id: 'r1',
    pickup: { lat: 0.0001, lng: 0.01 },
    dropoff: { lat: 0.0001, lng: 0.015 },
    eligibleForWomenOnly: false,
  };
  const requestEligible: RideRequest = { ...requestNotEligible, id: 'r2', eligibleForWomenOnly: true };

  const matchesNotEligible = matchRideToRoutes(requestNotEligible, [womenOnlyRoute, openRoute], 1000);
  const matchesEligible = matchRideToRoutes(requestEligible, [womenOnlyRoute, openRoute], 1000);

  assert.ok(matchesNotEligible.every((m) => m.routeId !== 'w'));
  assert.ok(matchesEligible.some((m) => m.routeId === 'w'));
});

test('greedyAssignRides assigns cheapest matches first and updates routes incrementally', () => {
  const route: CandidateRoute = {
    id: 'shuttle-1',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.05 }],
  };

  // Two requests, both near the route, one clearly cheaper to insert
  // than the other.
  const cheapRequest: RideRequest = {
    id: 'cheap',
    pickup: { lat: 0.00005, lng: 0.01 },
    dropoff: { lat: 0.00005, lng: 0.015 },
  };
  const pricierRequest: RideRequest = {
    id: 'pricier',
    pickup: { lat: 0.002, lng: 0.03 },
    dropoff: { lat: 0.002, lng: 0.035 },
  };

  const result = greedyAssignRides([pricierRequest, cheapRequest], [route], 5000);

  assert.equal(result.assignments.length, 2);
  assert.equal(result.unassignedRequestIds.length, 0);
  // The cheaper request should have been committed first (lower detour).
  assert.equal(result.assignments[0].requestId, 'cheap');
  assert.ok(result.assignments[0].extraDistanceMeters <= result.assignments[1].extraDistanceMeters);
});

test('greedyAssignRides leaves a request unassigned when no route fits the detour limit', () => {
  const route: CandidateRoute = {
    id: 'shuttle-1',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.02 }],
  };

  const farRequest: RideRequest = {
    id: 'far',
    pickup: { lat: 5, lng: 5 },
    dropoff: { lat: 5.01, lng: 5.02 },
  };

  const result = greedyAssignRides([farRequest], [route], 1000);

  assert.equal(result.assignments.length, 0);
  assert.deepEqual(result.unassignedRequestIds, ['far']);
});

test('greedyAssignRides never produces a match beyond the detour limit', () => {
  const route: CandidateRoute = {
    id: 'shuttle-1',
    stops: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.05 }],
  };
  const requests: RideRequest[] = [
    { id: 'a', pickup: { lat: 0.0001, lng: 0.01 }, dropoff: { lat: 0.0001, lng: 0.012 } },
    { id: 'b', pickup: { lat: 0.0002, lng: 0.02 }, dropoff: { lat: 0.0002, lng: 0.022 } },
    { id: 'c', pickup: { lat: 10, lng: 10 }, dropoff: { lat: 10.01, lng: 10.01 } },
  ];

  const detourLimit = 2000;
  const result = greedyAssignRides(requests, [route], detourLimit);

  for (const assignment of result.assignments) {
    assert.ok(assignment.extraDistanceMeters <= detourLimit);
  }
  // The far request ('c') should be the one left unassigned.
  assert.deepEqual(result.unassignedRequestIds, ['c']);
});
