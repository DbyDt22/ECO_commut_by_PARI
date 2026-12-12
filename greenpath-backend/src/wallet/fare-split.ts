// Module 3: fair fuel-cost split for one completed trip.
//
// The idea in plain words: everyone in the car shares the cost of the
// driver's normal route equally (driver included — they'd have driven it
// anyway). Riders who made the car go OUT OF ITS WAY (a custom pickup or
// drop-off) also pay for that extra distance, in proportion to how much
// extra distance each of them caused. The driver is reimbursed every
// rider's share through the wallet.
//
// Two ways of splitting the detour are computed:
//  - CHARGED:  detour-weighted marginal cost. Rider i's marginal detour
//              m_i = cost(everyone) - cost(everyone except i). The total
//              detour D is shared in proportion to m_i. Cheap: n+1 route
//              evaluations.
//  - COMPARED: the Shapley value of the detour game — the textbook "fair"
//              answer (each rider pays their average marginal cost over
//              every order the riders could have joined). Exact, but needs
//              2^n route evaluations, so it's only computed for n <= 10.
// Both always add up exactly to the trip cost (to the cent).
//
// Distances: the order of stops is the trip's real stop list (built by
// M1's bestInsertion / 2-opt). Sub-routes for "everyone except i" keep
// that order and measure straight-line (haversine) legs, then everything
// is scaled so the full route equals the real road distance driven. This
// is the same "haversine for comparisons, road distance for the final
// number" trade-off used in M1 Step 5.
import { GeoPoint, haversineMeters } from '../routing/graph.js';

export type FareRider = {
  bookingId: string;
  riderId: string;
  // Custom pickup/dropoff, or null when riding the trip's own endpoints.
  pickup: GeoPoint | null;
  dropoff: GeoPoint | null;
};

export type FareInput = {
  stops: GeoPoint[]; // full ordered stop list, first = origin, last = destination
  riders: FareRider[];
  ratePerKmCents: number; // fuel cost per km, in cents
  // Real road distance of the FULL route (the planned road polyline,
  // known once the trip has started). Preferred when present.
  roadDistanceMeters: number | null;
  // Real road distance of the DIRECT origin->destination route (stored at
  // trip creation). Used before the trip starts: its road/straight-line
  // ratio is applied to the whole route, so detours are priced at
  // road-like distances too.
  directRoadDistanceMeters?: number | null;
};

export type RiderShare = {
  bookingId: string;
  riderId: string;
  baseCents: number; // equal share of the driver's normal route
  detourCents: number; // share of the extra distance (charged rule)
  totalCents: number; // what this rider pays
  marginalDetourMeters: number;
  shapleyDetourCents: number | null; // comparison rule (null if too many riders)
  shapleyTotalCents: number | null;
};

export type FareBreakdown = {
  totalCents: number; // whole trip fuel cost
  directCents: number; // cost of the driver's normal route (no detours)
  detourCents: number; // extra cost caused by custom stops
  driverShareCents: number; // what the driver bears themselves
  riders: RiderShare[];
  routeMeters: number; // distance the cost is based on
  ratePerKmCents: number;
  shapleyComputed: boolean;
};

export const MAX_SHAPLEY_RIDERS = 10;

const samePoint = (a: GeoPoint, b: GeoPoint) => Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lng - b.lng) < 1e-9;

function pathMeters(points: GeoPoint[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) total += haversineMeters(points[i], points[i + 1]);
  return total;
}

// Splits `total` cents into whole cents proportional to `weights`, so the
// parts always add up to exactly `total` (largest-remainder method).
export function allocateCents(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  const safe = sum > 0 ? weights : weights.map(() => 1);
  const safeSum = sum > 0 ? sum : weights.length;
  const exact = safe.map((w) => (total * w) / safeSum);
  const parts = exact.map((x) => Math.floor(x));
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left -= 1) parts[order[k].i] += 1;
  return parts;
}

export function computeFareSplit(input: FareInput): FareBreakdown {
  const { stops, riders, ratePerKmCents } = input;
  if (stops.length < 2) throw new Error('A trip needs at least an origin and a destination.');

  const origin = stops[0];
  const destination = stops[stops.length - 1];

  // Which intermediate stops belong to which rider.
  const ownerOf = (p: GeoPoint): number[] =>
    riders.flatMap((r, i) => ((r.pickup && samePoint(r.pickup, p)) || (r.dropoff && samePoint(r.dropoff, p)) ? [i] : []));

  // Haversine length of the route that serves only the riders in `set`
  // (stops in the trip's real order; endpoints always kept).
  const middle = stops.slice(1, -1).map((p) => ({ p, owners: ownerOf(p) }));
  const lengthFor = (set: Set<number>): number => {
    const kept = middle.filter((m) => m.owners.length === 0 || m.owners.some((o) => set.has(o))).map((m) => m.p);
    return pathMeters([origin, ...kept, destination]);
  };

  const all = new Set(riders.map((_, i) => i));
  const fullHaversine = lengthFor(all);
  const directHaversine = pathMeters([origin, destination]);

  // Scale straight-line lengths to real road distance: by the full route if
  // its road length is known, else by the direct route's road/straight ratio.
  let scale = 1;
  if (input.roadDistanceMeters && input.roadDistanceMeters > 0 && fullHaversine > 0) {
    scale = input.roadDistanceMeters / fullHaversine;
  } else if (input.directRoadDistanceMeters && input.directRoadDistanceMeters > 0 && directHaversine > 0) {
    scale = input.directRoadDistanceMeters / directHaversine;
  }
  const roadMeters = fullHaversine * scale;
  const costOf = (meters: number) => (meters * scale * ratePerKmCents) / 1000;

  const totalCents = Math.round(costOf(fullHaversine));
  const directCents = Math.min(totalCents, Math.round(costOf(directHaversine)));
  const detourCents = totalCents - directCents;

  // Base: the direct route split equally among riders + driver.
  const occupants = riders.length + 1;
  const baseParts = allocateCents(directCents, Array.from({ length: occupants }, () => 1));
  const driverBase = baseParts[0];

  // Charged rule: detour in proportion to each rider's marginal detour.
  const marginal = riders.map((_, i) => {
    const without = new Set(all);
    without.delete(i);
    return Math.max(0, fullHaversine - lengthFor(without)) * scale;
  });
  const anyMarginal = marginal.some((m) => m > 0.5);
  const detourParts =
    riders.length === 0
      ? []
      : allocateCents(detourCents, anyMarginal ? marginal : riders.map(() => 1));

  // Comparison rule: exact Shapley value of the detour game
  // d(S) = length(S) - length(no riders), over all subsets S of riders.
  let shapley: number[] | null = null;
  if (riders.length > 0 && riders.length <= MAX_SHAPLEY_RIDERS) {
    const n = riders.length;
    const base = lengthFor(new Set());
    const memo = new Map<number, number>();
    const d = (mask: number) => {
      if (!memo.has(mask)) {
        const set = new Set<number>();
        for (let i = 0; i < n; i += 1) if (mask & (1 << i)) set.add(i);
        memo.set(mask, lengthFor(set) - base);
      }
      return memo.get(mask)!;
    };
    const fact = (k: number): number => (k <= 1 ? 1 : k * fact(k - 1));
    const values = riders.map((_, i) => {
      let value = 0;
      for (let mask = 0; mask < 1 << n; mask += 1) {
        if (mask & (1 << i)) continue;
        const size = mask.toString(2).replace(/0/g, '').length;
        const weight = (fact(size) * fact(n - size - 1)) / fact(n);
        value += weight * (d(mask | (1 << i)) - d(mask));
      }
      return Math.max(0, value);
    });
    shapley = allocateCents(detourCents, values.some((v) => v > 1e-6) ? values : riders.map(() => 1));
  }

  return {
    totalCents,
    directCents,
    detourCents,
    driverShareCents: driverBase,
    routeMeters: Math.round(roadMeters),
    ratePerKmCents,
    shapleyComputed: shapley !== null,
    riders: riders.map((r, i) => ({
      bookingId: r.bookingId,
      riderId: r.riderId,
      baseCents: baseParts[i + 1],
      detourCents: detourParts[i],
      totalCents: baseParts[i + 1] + detourParts[i],
      marginalDetourMeters: Math.round(marginal[i]),
      shapleyDetourCents: shapley ? shapley[i] : null,
      shapleyTotalCents: shapley ? baseParts[i + 1] + shapley[i] : null,
    })),
  };
}
