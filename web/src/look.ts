/** What to look at, for something in the report. */

import type { Frame } from '../../src/feed.ts';
import type { Line } from '../../src/report.ts';
import type { Place } from './place.ts';

/** A little after it started, when it shows. */
export function placeOf(line: Line): Place {
  const lasted = line.to === null ? Infinity : line.to - line.from;
  return { at: line.from + Math.min(2000, lasted / 2), universe: line.universes[0] ?? null, channel: null };
}

/** The channels on which the senders that are there don't agree. */
export function disagreements(frame: Frame): boolean[] {
  const there = frame.sources.filter((s) => s.live);
  const first = there[0]?.levels;
  return Array.from({ length: 512 }, (_, c) => there.some((s) => s.levels[c] !== first![c]));
}

/** The channel that shows most: where they disagree furthest, or else the brightest. */
export function telling(frame: Frame): number {
  const there = frame.sources.filter((s) => s.live);
  let best = 0;
  let most = -1;
  for (let c = 0; c < 512; c++) {
    const levels = (there.length > 0 ? there : frame.sources).map((s) => s.levels[c]!);
    const spread = Math.max(...levels) - Math.min(...levels);
    const weight = there.length > 1 ? spread : Math.max(...levels) / 2;
    if (weight > most) {
      most = weight;
      best = c;
    }
  }
  return best + 1;
}
