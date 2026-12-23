/** Where a time goes on a strip, and which times are worth writing under it. */

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const STEPS = [5 * S, 10 * S, 15 * S, 30 * S, M, 2 * M, 5 * M, 10 * M, 15 * M, 30 * M, H, 2 * H, 3 * H, 6 * H, 12 * H];

/** Round times between `from` and `to`, with room for a label at each. `offset` is the time zone, in ms. */
export function ticks(from: number, to: number, width: number, room: number, offset: number): { step: number; at: number[] } {
  const step = STEPS.find((s) => (s / (to - from)) * width >= room) ?? 24 * H;
  const at: number[] = [];
  for (let t = Math.ceil((from + offset) / step) * step - offset; t <= to; t += step) at.push(t);
  return { step, at };
}

/** How high each row can be, so that the evening fits without scrolling for as long as possible. */
export function rowHeight(rows: number, room: number, best: number): number {
  return Math.max(4, Math.min(best, Math.floor(room / Math.max(1, rows))));
}
