import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseSeat, chooseSeats } from './seat-allocation.js';

test('first booking on an empty trip anchors at seat 1', () => {
  assert.equal(chooseSeat([], 10), 1);
});

test('single-seat capacity with no bookings yet returns seat 1', () => {
  assert.equal(chooseSeat([], 1), 1);
});

test('second booking prefers the seat adjacent to the first', () => {
  assert.equal(chooseSeat([1], 10), 2);
});

test('block keeps growing contiguously', () => {
  assert.equal(chooseSeat([1, 2], 10), 3);
  assert.equal(chooseSeat([1, 2, 3], 10), 4);
});

test('an isolated taken seat has two equally-scored neighbours; lowest wins the tie', () => {
  // Seat 2 and seat 4 both score 1 (adjacent to seat 3); 2 is lower.
  assert.equal(chooseSeat([3], 10), 2);
});

test('a free seat between two taken seats scores higher and is preferred', () => {
  // Seat 3 is adjacent to both 2 and 4 (score 2), beating any other free
  // seat, which can score at most 1 here.
  assert.equal(chooseSeat([2, 4], 10), 3);
});

test('a full trip returns null', () => {
  const allSeats = Array.from({ length: 10 }, (_, i) => i + 1);
  assert.equal(chooseSeat(allSeats, 10), null);
});

test('never returns an already-taken seat', () => {
  const taken = [1, 2, 3, 7, 8];
  const chosen = chooseSeat(taken, 10);
  assert.ok(chosen !== null);
  assert.ok(!taken.includes(chosen));
});

test('never returns a seat number outside the valid range', () => {
  const chosen = chooseSeat([5], 10);
  assert.ok(chosen !== null);
  assert.ok(chosen >= 1 && chosen <= 10);
});

test('a group of 3 on an empty trip gets one contiguous block', () => {
  assert.deepEqual(chooseSeats([], 14, 3), [1, 2, 3]);
});

test('a group grows next to seats already taken', () => {
  assert.deepEqual(chooseSeats([1, 2], 14, 2), [3, 4]);
});

test('a group that does not fit returns null', () => {
  assert.equal(chooseSeats([1, 2, 3], 4, 2), null);
});

test('a group never gets a taken or duplicate seat', () => {
  const taken = [2, 5, 9];
  const chosen = chooseSeats(taken, 12, 5);
  assert.ok(chosen !== null);
  assert.equal(new Set(chosen).size, 5);
  assert.ok(chosen.every((seat) => !taken.includes(seat) && seat >= 1 && seat <= 12));
});
