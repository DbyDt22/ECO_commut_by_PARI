// Shuttle seat layout: 4 across (A B | aisle | C D), front to back.
// Backend seat numbers run 1..capacity in that order, so seat 6 = "2B".
export const SEATS_PER_ROW = 4;
const LETTERS = ['A', 'B', 'C', 'D'];

export function seatLabel(seat: number): string {
  return `${Math.ceil(seat / SEATS_PER_ROW)}${LETTERS[(seat - 1) % SEATS_PER_ROW]}`;
}

export function seatsLabel(seats: number[]): string {
  return [...seats].sort((a, b) => a - b).map(seatLabel).join(', ');
}

export function isWindowSeat(seat: number): boolean {
  const column = (seat - 1) % SEATS_PER_ROW;
  return column === 0 || column === SEATS_PER_ROW - 1;
}

// Same adjacent-block rule as the backend (seat-allocation.ts): each seat
// goes next to seats already taken, so a group ends up together.
export function suggestSeats(taken: number[], capacity: number, count: number): number[] {
  const used = new Set(taken);
  const chosen: number[] = [];
  for (let i = 0; i < count; i += 1) {
    let best: number | null = null;
    let bestScore = -1;
    for (let seat = 1; seat <= capacity; seat += 1) {
      if (used.has(seat)) continue;
      const score = (used.has(seat - 1) ? 1 : 0) + (used.has(seat + 1) ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = seat;
      }
    }
    if (best === null) break;
    chosen.push(best);
    used.add(best);
  }
  return chosen.sort((a, b) => a - b);
}
