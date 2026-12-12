import test from 'node:test';
import assert from 'node:assert/strict';
import { firstFitDecreasing, bestFitDecreasing } from './group-packing.js';

test('first-fit-decreasing places the largest group first, then reuses the first bin with room', () => {
  // Groups by original index: 0->2, 1->5, 2->3. Decreasing order visits
  // index 1 (size 5), then index 2 (size 3), then index 0 (size 2).
  const result = firstFitDecreasing([2, 5, 3], [5, 5, 5]);

  assert.deepEqual(result.unassignedGroupIndexes, []);
  // group1 (size 5) is the first placed, into bin0 (first bin with room).
  const group1 = result.assignments.find((a) => a.groupIndex === 1);
  assert.equal(group1?.binIndex, 0);
  // group2 (size 3) can't fit bin0 (full), goes to bin1.
  const group2 = result.assignments.find((a) => a.groupIndex === 2);
  assert.equal(group2?.binIndex, 1);
  // group0 (size 2) can't fit bin0, fits bin1's remaining 2.
  const group0 = result.assignments.find((a) => a.groupIndex === 0);
  assert.equal(group0?.binIndex, 1);
});

test('best-fit-decreasing prefers the tightest-fitting bin, not just the first that fits', () => {
  const result = bestFitDecreasing([4], [10, 5, 6]);

  assert.equal(result.unassignedGroupIndexes.length, 0);
  // Bin1 (capacity 5) is the tightest bin that still fits a group of 4,
  // even though bin0 (capacity 10) appears first and also fits.
  assert.equal(result.assignments[0].binIndex, 1);
});

test('a group that fits nowhere is reported unassigned; other groups still get placed', () => {
  // Decreasing order visits the size-10 group first; no bin (max
  // capacity 5) can hold it.
  const result = firstFitDecreasing([10, 3], [5, 5]);

  assert.deepEqual(result.unassignedGroupIndexes, [0]);
  const group1 = result.assignments.find((a) => a.groupIndex === 1);
  assert.equal(group1?.binIndex, 0);
});

test('every group unassigned when there are no bins at all', () => {
  const result = firstFitDecreasing([1, 2], []);

  assert.deepEqual(result.assignments, []);
  assert.deepEqual(result.unassignedGroupIndexes, [0, 1]);
});

test('no groups to pack returns an empty result', () => {
  const result = firstFitDecreasing([], [5, 5]);

  assert.deepEqual(result.assignments, []);
  assert.deepEqual(result.unassignedGroupIndexes, []);
});

test('first-fit ties break toward the earliest (lowest-index) bin', () => {
  const result = firstFitDecreasing([3], [5, 5]);
  assert.equal(result.assignments[0].binIndex, 0);
});

test('best-fit ties between equally tight bins break toward the earliest bin', () => {
  // Both bins have capacity 4 — an exact, equally tight fit for a group
  // of 3. Lowest index wins the tie.
  const result = bestFitDecreasing([3], [4, 4]);
  assert.equal(result.assignments[0].binIndex, 0);
});

test('neither heuristic ever assigns a group to a bin smaller than its size', () => {
  const groupSizes = [7, 2, 9, 4, 1];
  const binCapacities = [10, 3, 8, 6];

  for (const result of [
    firstFitDecreasing(groupSizes, binCapacities),
    bestFitDecreasing(groupSizes, binCapacities),
  ]) {
    for (const assignment of result.assignments) {
      assert.ok(groupSizes[assignment.groupIndex] <= binCapacities[assignment.binIndex]);
    }
  }
});

test('neither heuristic ever double-books a bin beyond its capacity', () => {
  const groupSizes = [4, 4, 4, 4];
  const binCapacities = [6, 6];

  for (const result of [
    firstFitDecreasing(groupSizes, binCapacities),
    bestFitDecreasing(groupSizes, binCapacities),
  ]) {
    const usedPerBin = new Map<number, number>();
    for (const assignment of result.assignments) {
      const used = (usedPerBin.get(assignment.binIndex) ?? 0) + groupSizes[assignment.groupIndex];
      usedPerBin.set(assignment.binIndex, used);
    }
    for (const [binIndex, used] of usedPerBin) {
      assert.ok(used <= binCapacities[binIndex]);
    }
  }
});
