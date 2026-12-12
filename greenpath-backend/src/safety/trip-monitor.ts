// Module 4: the detectors that complement the route-deviation ladder
// ("later stall and trip-end detection" in the proposal), plus two
// sweep-time checks that need no GPS ping at all:
//
//  1. Stall: the vehicle has stopped (stays within a small radius) for
//     too long AWAY from any stop. Waiting at a pickup, a drop-off or the
//     destination is normal and never counts. warning, then admin_alert.
//  2. Trip-end (arrival): the vehicle reaches the destination. The app
//     prompts the driver to complete the trip; if nobody does, the server
//     completes it after a grace period (so fares settle and live
//     tracking stops).
//  3. Signal lost: the driver's phone was sharing and then went silent
//     mid-trip (switched off, out of coverage, app killed).
//  4. Overdue: the trip is running far longer than its route should take.
//
// Pure functions with explicit timestamps (no DB, no clock), like the
// anomaly detector, so every rule is unit tested exactly.
import { GeoPoint, haversineMeters } from '../routing/graph.js';

export type MonitorConfig = {
  stallRadiusMeters: number; // movement smaller than this counts as "not moving"
  stallWarningSeconds: number;
  stallAdminSeconds: number;
  stopRadiusMeters: number; // within this of a stop, waiting is normal
  arrivalRadiusMeters: number; // within this of the destination = arrived
  signalLostSeconds: number;
  autoCompleteSeconds: number; // after arrival, if nobody presses Complete
  overdueFactor: number; // overdue after expected * factor ...
  overdueGraceSeconds: number; // ... and at least expected + grace
};

export const DEFAULT_MONITOR_CONFIG: MonitorConfig = {
  stallRadiusMeters: 40,
  stallWarningSeconds: 300,
  stallAdminSeconds: 600,
  stopRadiusMeters: 150,
  arrivalRadiusMeters: 150,
  signalLostSeconds: 120,
  autoCompleteSeconds: 600,
  overdueFactor: 2,
  overdueGraceSeconds: 900,
};

export function monitorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MonitorConfig {
  const read = (name: string, fallback: number) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const d = DEFAULT_MONITOR_CONFIG;
  return {
    stallRadiusMeters: read('SAFETY_STALL_RADIUS_METERS', d.stallRadiusMeters),
    stallWarningSeconds: read('SAFETY_STALL_SECONDS', d.stallWarningSeconds),
    stallAdminSeconds: read('SAFETY_STALL_ADMIN_SECONDS', d.stallAdminSeconds),
    stopRadiusMeters: read('SAFETY_STOP_RADIUS_METERS', d.stopRadiusMeters),
    arrivalRadiusMeters: read('SAFETY_ARRIVAL_METERS', d.arrivalRadiusMeters),
    signalLostSeconds: read('SAFETY_SIGNAL_LOST_SECONDS', d.signalLostSeconds),
    autoCompleteSeconds: read('SAFETY_AUTO_COMPLETE_SECONDS', d.autoCompleteSeconds),
    overdueFactor: read('SAFETY_OVERDUE_FACTOR', d.overdueFactor),
    overdueGraceSeconds: read('SAFETY_OVERDUE_GRACE_SECONDS', d.overdueGraceSeconds),
  };
}

// --- Per-ping: stall + arrival ---

export type StallLevel = 'none' | 'warning' | 'admin_alert';
const STALL_RANK: Record<StallLevel, number> = { none: 0, warning: 1, admin_alert: 2 };

export type MovementState = {
  anchor: GeoPoint | null; // where the vehicle has been sitting
  anchorSinceMs: number | null;
  stallLevel: StallLevel;
  arrived: boolean;
};

export function initialMovementState(arrived = false): MovementState {
  return { anchor: null, anchorSinceMs: null, stallLevel: 'none', arrived };
}

export type MovementEvent =
  | { type: 'stall'; level: 'warning' | 'admin_alert'; stoppedSeconds: number }
  | { type: 'stall_cleared'; previousLevel: 'warning' | 'admin_alert' }
  | { type: 'arrived' };

export type MovementContext = {
  stops: GeoPoint[]; // origin, pickups, drop-offs, destination
  destination: GeoPoint;
};

export function evaluateMovement(
  state: MovementState,
  point: GeoPoint,
  timestampMs: number,
  context: MovementContext,
  config: MonitorConfig = DEFAULT_MONITOR_CONFIG,
): { state: MovementState; events: MovementEvent[] } {
  const events: MovementEvent[] = [];
  let arrived = state.arrived;

  if (!arrived && haversineMeters(point, context.destination) <= config.arrivalRadiusMeters) {
    arrived = true;
    events.push({ type: 'arrived' });
  }

  // Moved away from where it was sitting: start a new anchor here.
  if (!state.anchor || state.anchorSinceMs === null || haversineMeters(point, state.anchor) > config.stallRadiusMeters) {
    if (state.stallLevel !== 'none') {
      events.push({ type: 'stall_cleared', previousLevel: state.stallLevel });
    }
    return {
      state: { anchor: point, anchorSinceMs: timestampMs, stallLevel: 'none', arrived },
      events,
    };
  }

  // Still sitting at the anchor.
  const stoppedSeconds = (timestampMs - state.anchorSinceMs) / 1000;
  const atStop =
    arrived ||
    [...context.stops, context.destination].some(
      (stop) => haversineMeters(state.anchor as GeoPoint, stop) <= config.stopRadiusMeters,
    );

  let target: StallLevel = 'none';
  if (!atStop) {
    if (stoppedSeconds >= config.stallAdminSeconds) target = 'admin_alert';
    else if (stoppedSeconds >= config.stallWarningSeconds) target = 'warning';
  }

  if (STALL_RANK[target] > STALL_RANK[state.stallLevel]) {
    events.push({ type: 'stall', level: target as 'warning' | 'admin_alert', stoppedSeconds: Math.round(stoppedSeconds) });
    return { state: { ...state, stallLevel: target, arrived }, events };
  }
  return { state: { ...state, arrived }, events };
}

// --- Periodic sweep: signal lost, overdue, auto-complete ---

export type SweepInput = {
  nowMs: number;
  startedAtMs: number;
  expectedSeconds: number | null; // routed travel time, if known
  lastPingMs: number | null; // null = the driver never shared a position
  arrivedAtMs: number | null;
  lastPingNearDestination: boolean;
};

export type SweepDecision = {
  signalLost: boolean;
  silentSeconds: number | null;
  overdue: boolean;
  autoComplete: boolean;
};

export function overdueAfterSeconds(expectedSeconds: number, config: MonitorConfig = DEFAULT_MONITOR_CONFIG): number {
  return Math.max(expectedSeconds * config.overdueFactor, expectedSeconds + config.overdueGraceSeconds);
}

export function evaluateSweep(input: SweepInput, config: MonitorConfig = DEFAULT_MONITOR_CONFIG): SweepDecision {
  const silentSeconds = input.lastPingMs === null ? null : (input.nowMs - input.lastPingMs) / 1000;
  const notArrived = input.arrivedAtMs === null;

  // Only once sharing has started: a driver who never turned sharing on is
  // not "lost". After arrival the driver may stop sharing; that's fine.
  const signalLost = notArrived && silentSeconds !== null && silentSeconds >= config.signalLostSeconds;

  const elapsed = (input.nowMs - input.startedAtMs) / 1000;
  const overdue =
    notArrived && input.expectedSeconds !== null && input.expectedSeconds > 0 &&
    elapsed >= overdueAfterSeconds(input.expectedSeconds, config);

  const autoComplete =
    !notArrived &&
    input.lastPingNearDestination &&
    (input.nowMs - (input.arrivedAtMs as number)) / 1000 >= config.autoCompleteSeconds;

  return {
    signalLost,
    silentSeconds: silentSeconds === null ? null : Math.round(silentSeconds),
    overdue,
    autoComplete,
  };
}
