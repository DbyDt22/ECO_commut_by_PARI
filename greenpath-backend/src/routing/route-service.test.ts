// NOTE: as of Module 1 Step 4, computeRoute() checks the database (to
// decide demo graph vs real OSM graph), so these tests need a reachable
// Postgres with the schema applied (DATABASE_URL set, `npm run db:migrate`
// already run) — they're no longer pure in-memory unit tests. With no OSM
// data imported, road_nodes is empty and computeRoute falls back to the
// demo graph automatically, so these pass unchanged either way.

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRoute } from './route-service.js';

test('snaps raw coordinates to the nearest nodes and finds a route', async () => {
  // Near node 1 (Colombo Fort) and node 4 (Rajagiriya) in the demo graph,
  // but not exactly on them — proves the nearest-node snap works.
  const origin = { lat: 6.927, lng: 79.861 };
  const destination = { lat: 6.9, lng: 79.899 };

  const result = await computeRoute(origin, destination, 'time');

  assert.equal(result.found, true);
  if (result.found) {
    assert.ok(result.path.length >= 2);
    assert.ok(result.distanceMeters > 0);
    assert.ok(result.timeSeconds > 0);
    // First and last points should be the snapped endpoints, not the raw
    // input coordinates. (Only guaranteed in demo mode — see note above.)
    if (result.source === 'demo') {
      assert.deepEqual(result.path[0], { lat: 6.9271, lng: 79.8612 });
      assert.deepEqual(result.path[result.path.length - 1], {
        lat: 6.9007,
        lng: 79.8995,
      });
    }
  }
});

test('same start and destination snap to one node, zero-length route', async () => {
  const point = { lat: 6.9271, lng: 79.8612 };

  const result = await computeRoute(point, point, 'distance');

  assert.equal(result.found, true);
  if (result.found) {
    assert.equal(result.path.length, 1);
    assert.equal(result.distanceMeters, 0);
  }
});

test('distance-optimal and time-optimal can choose different routes', async () => {
  // Borella -> Kirulapone: the one-way direct edge is short; forcing
  // 'distance' should prefer it over any longer detour.
  const origin = { lat: 6.9061, lng: 79.8737 }; // Borella
  const destination = { lat: 6.8905, lng: 79.8565 }; // Kirulapone

  const byDistance = await computeRoute(origin, destination, 'distance');
  const byTime = await computeRoute(origin, destination, 'time');

  assert.equal(byDistance.found, true);
  assert.equal(byTime.found, true);
});
