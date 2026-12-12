// Module 4 route-deviation anomaly detector.
//
// Two parts:
//  1. Geometry: how far is a GPS point from the planned route polyline?
//     For each segment we find the closest point on it (a projection in a
//     small local flat plane around the GPS point, accurate to well under
//     a metre at city scale), then take the Haversine distance from the
//     GPS point to that closest point. The route distance is the minimum
//     over all segments.
//  2. Escalation: a pure state machine that turns a stream of deviations
//     into the proposal's ladder: warning -> admin alert -> auto-SOS.
//     A single off-route ping never escalates (GPS glitches happen); the
//     level rises with how LONG the vehicle stays off route, with a
//     shortcut to admin_alert for a very large jump.
//
// Everything here is pure (no DB, no clock reads) so it can be unit
// tested with exact timestamps. The WebSocket server owns the state.

import { GeoPoint, haversineMeters } from '../routing/graph.js';

const METERS_PER_DEGREE_LAT = 111_320;

// Closest point to `p` on segment a-b, computed in a local equirectangular
// plane centred on p (x = east metres, y = north metres).
function closestPointOnSegment(p: GeoPoint, a: GeoPoint, b: GeoPoint): GeoPoint {
  const cosLat = Math.cos((p.lat * Math.PI) / 180);
  const toXY = (q: GeoPoint) => ({
    x: (q.lng - p.lng) * METERS_PER_DEGREE_LAT * cosLat,
    y: (q.lat - p.lat) * METERS_PER_DEGREE_LAT,
  });

  const A = toXY(a);
  const B = toXY(b);
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const lengthSquared = dx * dx + dy * dy;

  // Degenerate segment (a == b): the closest point is a itself.
  if (lengthSquared === 0) {
    return a;
  }

  // Projection of the origin (p) onto the line through A,B, clamped to the
  // segment so we never pick a point beyond either end.
  const t = Math.max(0, Math.min(1, -(A.x * dx + A.y * dy) / lengthSquared));

  return {
    lat: a.lat + t * (b.lat - a.lat),
    lng: a.lng + t * (b.lng - a.lng),
  };
}

export function pointToSegmentMeters(p: GeoPoint, a: GeoPoint, b: GeoPoint): number {
  return haversineMeters(p, closestPointOnSegment(p, a, b));
}

// Minimum distance from p to any segment of the route polyline.
// Returns null when there is no route to measure against.
export function distanceToRouteMeters(p: GeoPoint, route: GeoPoint[]): number | null {
  if (route.length === 0) {
    return null;
  }

  if (route.length === 1) {
    return haversineMeters(p, route[0]);
  }

  let best = Infinity;
  for (let i = 0; i < route.length - 1; i += 1) {
    const d = pointToSegmentMeters(p, route[i], route[i + 1]);
    if (d < best) {
      best = d;
    }
  }
  return best;
}

// --- Escalation state machine ---

export type AlertLevel = 'warning' | 'admin_alert' | 'sos';
export type Stage = 'normal' | AlertLevel;

const STAGE_RANK: Record<Stage, number> = {
  normal: 0,
  warning: 1,
  admin_alert: 2,
  sos: 3,
};

export type DetectorConfig = {
  // Distance from the route beyond which a ping counts as "off route".
  offRouteMeters: number;
  // Consecutive off-route pings needed before the first warning.
  warningAfterPings: number;
  // Continuous off-route time before escalating to an admin alert.
  adminAlertAfterSeconds: number;
  // Continuous off-route time before an automatic SOS.
  sosAfterSeconds: number;
  // A single deviation this large jumps straight to admin_alert.
  severeDeviationMeters: number;
  // Consecutive on-route pings needed to declare "back on route".
  backOnRouteAfterPings: number;
};

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  offRouteMeters: 200,
  warningAfterPings: 2,
  adminAlertAfterSeconds: 60,
  sosAfterSeconds: 180,
  severeDeviationMeters: 1000,
  backOnRouteAfterPings: 2,
};

// Reads overrides from the environment so thresholds can be shortened for
// a live demo (e.g. SAFETY_SOS_AFTER_SECONDS=20) without code changes.
export function detectorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DetectorConfig {
  const read = (name: string, fallback: number) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };

  return {
    offRouteMeters: read('SAFETY_OFF_ROUTE_METERS', DEFAULT_DETECTOR_CONFIG.offRouteMeters),
    warningAfterPings: read('SAFETY_WARNING_AFTER_PINGS', DEFAULT_DETECTOR_CONFIG.warningAfterPings),
    adminAlertAfterSeconds: read('SAFETY_ADMIN_AFTER_SECONDS', DEFAULT_DETECTOR_CONFIG.adminAlertAfterSeconds),
    sosAfterSeconds: read('SAFETY_SOS_AFTER_SECONDS', DEFAULT_DETECTOR_CONFIG.sosAfterSeconds),
    severeDeviationMeters: read('SAFETY_SEVERE_METERS', DEFAULT_DETECTOR_CONFIG.severeDeviationMeters),
    backOnRouteAfterPings: read('SAFETY_BACK_ON_ROUTE_PINGS', DEFAULT_DETECTOR_CONFIG.backOnRouteAfterPings),
  };
}

export type DetectorState = {
  stage: Stage;
  offRouteSinceMs: number | null;
  consecutiveOffRoute: number;
  consecutiveOnRoute: number;
};

export function initialDetectorState(): DetectorState {
  return { stage: 'normal', offRouteSinceMs: null, consecutiveOffRoute: 0, consecutiveOnRoute: 0 };
}

export type DetectorEvent =
  | { type: 'escalated'; level: AlertLevel }
  | { type: 'back_on_route'; previousStage: AlertLevel };

export type DetectorResult = {
  state: DetectorState;
  deviationMeters: number | null;
  event: DetectorEvent | null;
};

// Feeds one GPS ping through the state machine. Returns the new state,
// the measured deviation, and at most one event to act on.
export function evaluatePing(
  state: DetectorState,
  point: GeoPoint,
  timestampMs: number,
  route: GeoPoint[],
  config: DetectorConfig = DEFAULT_DETECTOR_CONFIG,
): DetectorResult {
  const deviationMeters = distanceToRouteMeters(point, route);

  // No route to compare against: nothing to detect.
  if (deviationMeters === null) {
    return { state, deviationMeters: null, event: null };
  }

  const offRoute = deviationMeters > config.offRouteMeters;

  if (!offRoute) {
    const consecutiveOnRoute = state.consecutiveOnRoute + 1;

    if (state.stage !== 'normal' && consecutiveOnRoute >= config.backOnRouteAfterPings) {
      return {
        state: initialDetectorState(),
        deviationMeters,
        event: { type: 'back_on_route', previousStage: state.stage },
      };
    }

    // Still escalated but not yet confirmed back (or already normal):
    // keep the stage, reset the off-route streak only once normal.
    return {
      state: {
        ...state,
        consecutiveOnRoute,
        consecutiveOffRoute: state.stage === 'normal' ? 0 : state.consecutiveOffRoute,
        offRouteSinceMs: state.stage === 'normal' ? null : state.offRouteSinceMs,
      },
      deviationMeters,
      event: null,
    };
  }

  // Off route.
  const offRouteSinceMs = state.offRouteSinceMs ?? timestampMs;
  const consecutiveOffRoute = state.consecutiveOffRoute + 1;
  const offRouteSeconds = (timestampMs - offRouteSinceMs) / 1000;

  let target: Stage = 'normal';
  if (consecutiveOffRoute >= config.warningAfterPings) {
    target = 'warning';
  }
  if (offRouteSeconds >= config.adminAlertAfterSeconds || deviationMeters >= config.severeDeviationMeters) {
    target = 'admin_alert';
  }
  if (offRouteSeconds >= config.sosAfterSeconds) {
    target = 'sos';
  }

  // Never step DOWN while still off route — only "back on route" resets.
  const nextStage: Stage = STAGE_RANK[target] > STAGE_RANK[state.stage] ? target : state.stage;

  const nextState: DetectorState = {
    stage: nextStage,
    offRouteSinceMs,
    consecutiveOffRoute,
    consecutiveOnRoute: 0,
  };

  const event: DetectorEvent | null =
    nextStage !== state.stage && nextStage !== 'normal'
      ? { type: 'escalated', level: nextStage }
      : null;

  return { state: nextState, deviationMeters, event };
}
