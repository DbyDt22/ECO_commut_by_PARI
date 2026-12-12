// Adjacent-block seat scoring.
//
// Seats are numbered 1..capacity. Given the seats already confirmed on a
// trip, picks the best free seat for the next booking by scoring each
// free seat on how many of its immediate neighbours (seat-1, seat+1) are
// already taken. The highest-scoring free seat wins; ties break toward
// the lowest seat number, for determinism.
//
// This deliberately grows occupied seats as one contiguous block instead
// of scattering them: the first booking anchors at seat 1 (score 0
// everywhere, lowest number wins), and every booking after that prefers
// a seat touching the existing block over an isolated one further away.
// Two side effects, both desirable for a shuttle: riders who book around
// the same time tend to end up seated next to each other, and the seats
// that stay free are kept in one large contiguous run rather than being
// sprinkled across the layout — exactly what you want if a future
// multi-seat group booking needs several adjacent seats at once.
export function chooseSeat(takenSeats: number[], capacity: number): number | null {
  const taken = new Set(takenSeats);

  if (taken.size >= capacity) {
    return null;
  }

  let bestSeat: number | null = null;
  let bestScore = -1;

  for (let seat = 1; seat <= capacity; seat += 1) {
    if (taken.has(seat)) {
      continue;
    }

    let score = 0;
    if (taken.has(seat - 1)) score += 1;
    if (taken.has(seat + 1)) score += 1;

    if (score > bestScore) {
      bestScore = score;
      bestSeat = seat;
    }
  }

  return bestSeat;
}

// Several seats for one group, picked one at a time with chooseSeat() so
// they grow as one block. Null if fewer than `count` seats are free.
export function chooseSeats(takenSeats: number[], capacity: number, count: number): number[] | null {
  const taken = [...takenSeats];
  const chosen: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const seat = chooseSeat(taken, capacity);
    if (seat === null) return null;
    chosen.push(seat);
    taken.push(seat);
  }
  return chosen.sort((a, b) => a - b);
}
