import { MemoryStore } from '../src/record/memory.ts';
import { readEvening, type Evening } from '../src/record/player.ts';
import { clock, lines, report } from '../src/report.ts';
import { play, type Rig } from '../src/sim/show.ts';
import { Station } from '../src/station.ts';
import type { Incident } from '../src/watch/incident.ts';

/** Half past seven on a December evening. */
export const DOORS = Date.UTC(2026, 11, 23, 19, 30);

export const at = (minutes: number, seconds = 0) => DOORS + (minutes * 60 + seconds) * 1000;

export interface Night {
  station: Station;
  store: MemoryStore;
  evening: Evening;
  incidents: Incident[];
  /** The text of each line in the report, without the times. */
  said: string[];
  page: string;
}

/** Plays a rig from doors to `minutes` later, as fast as it will go. */
export function night(rig: Rig, minutes: number): Night {
  const store = new MemoryStore();
  const station = new Station(store);
  const end = minutes * 60_000;
  let heard = 0;
  for (const p of play(rig, 0, end)) {
    station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
    heard = p.at;
  }
  // After the last packet time still goes by, a second at a time.
  for (let t = heard; t < end; t += 1000) station.pass(DOORS + t);
  station.pass(DOORS + end);
  const evening = readEvening(store.segments)!;
  return {
    station,
    store,
    evening,
    incidents: station.watcher.incidents,
    said: lines(evening).map((l) => l.text),
    page: report(evening, clock('UTC')),
  };
}
