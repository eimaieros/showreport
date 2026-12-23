/** Questions about what was recorded. */

import type { UniverseKey } from '../watch/incident.ts';
import { Player, readEvening, type Evening, type Moment, type Point, type Segment } from './player.ts';

export interface Past {
  /** What earlier runs recorded of the evening that is going on at `at`. */
  evening(at: number): Promise<Evening | null>;
  universe(key: UniverseKey, at: number): Promise<Moment[]>;
  channel(key: UniverseKey, device: string, channel: number, from: number, to: number): Promise<Point[]>;
}

export function past(segments: () => readonly Segment[]): Past {
  const player = new Player(segments);
  return {
    evening: async (at) => readEvening(eveningAt(segments(), at)),
    universe: async (...question) => player.universe(...question),
    channel: async (...question) => player.channel(...question),
  };
}

/** If the recorder was off for longer than this, it was another evening. */
const NIGHT = 4 * 3600_000;

/** The files of the evening that was going on at `at`, up to then. */
export function eveningAt<S extends Segment>(segments: readonly S[], at: number): S[] {
  const earlier = segments.filter((s) => s.start < at);
  let first = earlier.length;
  let next = at;
  while (first > 0 && next - earlier[first - 1]!.start < NIGHT) next = earlier[--first]!.start;
  return earlier.slice(first);
}

/** The files of the last evening there was, whenever that may have been. */
export function lastEvening<S extends Segment>(segments: readonly S[]): S[] {
  const last = segments.at(-1);
  return last ? eveningAt(segments, last.start + 1) : [];
}
