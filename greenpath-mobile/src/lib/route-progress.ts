// Module 4: geometry helpers for the map-free live-trip view (Expo Go has
// no native maps here, so the trip is drawn as a progress strip along the
// planned route instead). Also powers the driver's "Simulate drive" demo.
import type { GeoPoint } from './api';
import { COLOMBO_LANDMARKS } from './landmarks';

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function routeLengthMeters(path: GeoPoint[]): number {
  let total = 0;
  for (let i = 0; i < path.length - 1; i += 1) total += haversineMeters(path[i], path[i + 1]);
  return total;
}

// How far along the route (metres from the start) the point closest to
// `p` is. Uses the same local flat projection idea as the backend detector.
export function progressAlongRoute(
  p: GeoPoint,
  path: GeoPoint[],
): { travelledMeters: number; totalMeters: number; fraction: number; distanceFromRoute: number } {
  const totalMeters = routeLengthMeters(path);
  if (path.length < 2 || totalMeters === 0) {
    return {
      travelledMeters: 0,
      totalMeters,
      fraction: 0,
      distanceFromRoute: path.length === 1 ? haversineMeters(p, path[0]) : 0,
    };
  }

  const cosLat = Math.cos((p.lat * Math.PI) / 180);
  const toXY = (q: GeoPoint) => ({
    x: (q.lng - p.lng) * 111_320 * cosLat,
    y: (q.lat - p.lat) * 111_320,
  });

  let best = { distance: Infinity, along: 0 };
  let cumulative = 0;

  for (let i = 0; i < path.length - 1; i += 1) {
    const a = path[i];
    const b = path[i + 1];
    const segment = haversineMeters(a, b);
    const A = toXY(a);
    const B = toXY(b);
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(A.x * dx + A.y * dy) / len2));
    const foot = { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) };
    const distance = haversineMeters(p, foot);
    if (distance < best.distance) best = { distance, along: cumulative + t * segment };
    cumulative += segment;
  }

  return {
    travelledMeters: best.along,
    totalMeters,
    fraction: Math.max(0, Math.min(1, best.along / totalMeters)),
    distanceFromRoute: best.distance,
  };
}

// The point `meters` along the route from its start (clamped to the end).
export function pointAlongRoute(path: GeoPoint[], meters: number): GeoPoint {
  if (path.length === 0) return { lat: 0, lng: 0 };
  let remaining = Math.max(0, meters);
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = haversineMeters(path[i], path[i + 1]);
    if (remaining <= segment && segment > 0) {
      const t = remaining / segment;
      return {
        lat: path[i].lat + t * (path[i + 1].lat - path[i].lat),
        lng: path[i].lng + t * (path[i + 1].lng - path[i].lng),
      };
    }
    remaining -= segment;
  }
  return path[path.length - 1];
}

// The point `alongMeters` along the route, pushed `offsetMeters` sideways
// (perpendicular to the route's direction there). Used by the demo
// "Simulate detour" so the vehicle really leaves the route whichever way
// the route happens to run.
export function offsetFromRoute(path: GeoPoint[], alongMeters: number, offsetMeters: number): GeoPoint {
  const here = pointAlongRoute(path, alongMeters);
  const ahead = pointAlongRoute(path, alongMeters + 25);
  const behind = pointAlongRoute(path, Math.max(0, alongMeters - 25));
  const cosLat = Math.cos((here.lat * Math.PI) / 180);

  // Direction of travel in local metres.
  let dx = (ahead.lng - behind.lng) * 111_320 * cosLat;
  let dy = (ahead.lat - behind.lat) * 111_320;
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    dx = 1;
    dy = 0;
  } else {
    dx /= len;
    dy /= len;
  }

  // Try both perpendiculars (left: (-dy, dx), right: (dy, -dx)). On the
  // inside of a sharp turn one side can land right on the NEXT leg of the
  // route, so pick whichever side really ends up farther from the route.
  const left = {
    lat: here.lat + (dx * offsetMeters) / 111_320,
    lng: here.lng + (-dy * offsetMeters) / (111_320 * cosLat),
  };
  const right = {
    lat: here.lat - (dx * offsetMeters) / 111_320,
    lng: here.lng - (-dy * offsetMeters) / (111_320 * cosLat),
  };
  return progressAlongRoute(left, path).distanceFromRoute >= progressAlongRoute(right, path).distanceFromRoute
    ? left
    : right;
}

// Friendly label for a point: the nearest known landmark if it's within
// ~600 m, otherwise rounded coordinates.

export function describePoint(p: GeoPoint): string {
  let best: { name: string; meters: number } | null = null;
  for (const landmark of COLOMBO_LANDMARKS) {
    const meters = haversineMeters(p, landmark.point);
    if (!best || meters < best.meters) best = { name: landmark.name, meters };
  }
  if (best && best.meters <= 600) return best.name;
  return `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
}
