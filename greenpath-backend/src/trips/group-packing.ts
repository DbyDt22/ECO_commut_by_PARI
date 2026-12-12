// First-Fit/Best-Fit-Decreasing group packing.
//
// Separate concern from seat-allocation.ts: that module picks ONE seat
// for ONE rider within a single trip's layout. This module decides which
// TRIP a whole group should go on in the first place, when several
// trips have spare capacity and several groups (parties who must stay
// together on one shuttle) need assigning. It's classic bin packing:
// bins = trips (capacity = seats remaining), items = groups (each
// needing its full size in one bin, since a group can't be split across
// two shuttles).
//
// Both variants sort groups largest-first ("decreasing") before placing
// them — the standard bin-packing heuristic: placing big items while
// bins are still mostly empty avoids the common failure mode of placing
// lots of small items first and then having no single bin left with
// enough room for a late-arriving large group.
//
// - First-Fit-Decreasing (FFD): each group goes into the FIRST bin (in
//   original order) that has enough room. Cheap to compute, keeps early
//   trips as full as possible.
// - Best-Fit-Decreasing (BFD): each group goes into whichever bin has
//   the LEAST room that still fits it (the tightest fit). This tends to
//   leave less unusable leftover capacity scattered across many trips —
//   "pack onto the fewest trips/seats" — at the cost of a slightly more
//   expensive scan per group.
//
// Neither variant splits a group, and neither is guaranteed optimal
// (general bin packing is NP-hard); both are the standard, well-known
// approximation heuristics, same spirit as M1 Step 5's "cheapest
// insertion" and nearest-neighbour+2-opt heuristics.
//
// Deliberately a pure, DB-free algorithm (same reasoning as M1 Step 5):
// there's no "pending group signup" concept in the schema yet, so this
// is exposed as a planning tool (POST /api/trips/pack) that computes an
// assignment without creating bookings — a human (or a future caller)
// still issues the individual bookTrip() calls Step 3 already built.

export type PackingAssignment = {
  groupIndex: number;
  binIndex: number;
};

export type PackingResult = {
  assignments: PackingAssignment[];
  unassignedGroupIndexes: number[];
};

function packDecreasing(
  groupSizes: number[],
  binCapacities: number[],
  chooseBin: (remaining: number[], groupSize: number) => number | null,
): PackingResult {
  const groupOrder = groupSizes
    .map((size, index) => ({ size, index }))
    .sort((a, b) => b.size - a.size)
    .map((entry) => entry.index);

  const remaining = [...binCapacities];
  const assignments: PackingAssignment[] = [];
  const unassignedGroupIndexes: number[] = [];

  for (const groupIndex of groupOrder) {
    const size = groupSizes[groupIndex];
    const binIndex = chooseBin(remaining, size);

    if (binIndex === null) {
      unassignedGroupIndexes.push(groupIndex);
      continue;
    }

    remaining[binIndex] -= size;
    assignments.push({ groupIndex, binIndex });
  }

  assignments.sort((a, b) => a.groupIndex - b.groupIndex);
  unassignedGroupIndexes.sort((a, b) => a - b);

  return { assignments, unassignedGroupIndexes };
}

export function firstFitDecreasing(
  groupSizes: number[],
  binCapacities: number[],
): PackingResult {
  return packDecreasing(groupSizes, binCapacities, (remaining, size) => {
    for (let i = 0; i < remaining.length; i += 1) {
      if (remaining[i] >= size) {
        return i;
      }
    }
    return null;
  });
}

export function bestFitDecreasing(
  groupSizes: number[],
  binCapacities: number[],
): PackingResult {
  return packDecreasing(groupSizes, binCapacities, (remaining, size) => {
    let best: number | null = null;

    for (let i = 0; i < remaining.length; i += 1) {
      if (remaining[i] >= size) {
        if (best === null || remaining[i] < remaining[best]) {
          best = i;
        }
      }
    }

    return best;
  });
}
