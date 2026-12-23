/** A pretend rig, and the real recorder listening to it. */

import { live } from '../../src/evening.ts';
import { frameNow, frameThen, nodes, type State } from '../../src/feed.ts';
import { MemoryStore } from '../../src/record/memory.ts';
import { past } from '../../src/record/past.ts';
import { badEvening, play, type Rig } from '../../src/sim/show.ts';
import { Station } from '../../src/station.ts';
import { answerOn } from '../../src/threads.ts';
import type { UniverseKey } from '../../src/watch/incident.ts';
import type { News, Questions } from './pretend.ts';

const HOUR = 3600;

// Fifteen frames a second instead of forty is a third of the work for a phone,
// and nobody will see it. After an hour somebody switches the desks off.
const rig: Rig = {
  ...badEvening,
  rate: 15,
  senders: badEvening.senders.map((s) => ({ ...s, polite: true, on: s.on ?? [[0, HOUR]] })),
};

/** How long the evening takes that is over already. Long enough to see it being written. */
const REPLAY = 7000;
/** Never hold up a question for longer than this. */
const SLICE = 30;

self.onmessage = ({ data }) => {
  if (data.port) begin(data.port, data.length, data.quick);
};

function begin(port: MessagePort, length: number, quick: boolean): void {
  const store = new MemoryStore();
  const station = new Station(store);
  const back = past(() => store.segments);
  const opened = performance.now();
  const start = performance.timeOrigin + opened - length;
  let following: UniverseKey | null = null;
  let moved = false;
  let news = true;

  const show = play(rig);
  let next = show.next();
  /** How far into the evening it is. */
  let here = 0;

  const tell = (what: News) => self.postMessage(what);
  const state = (): State => ({
    now: start + here,
    evening: live(station.watcher, start, start + here),
    nodes: nodes(station.watcher),
    listening: [],
    bytes: null,
  });

  const touch = (s: { universe: UniverseKey }) => {
    if (s.universe === following) moved = true;
  };
  const cameOrWent = (s: { universe: UniverseKey }) => {
    news = true;
    touch(s);
  };
  station.watcher.listen({ levels: touch, source: cameOrWent, gone: cameOrWent, incident: () => (news = true) });

  answerOn(port, {
    async frame(universe, at) {
      return frameThen(await back.universe(universe, at), live(station.watcher, start, start + here), universe, at);
    },
    channel: back.channel,
  } satisfies Questions);

  self.onmessage = ({ data }) => {
    following = data.follow;
    moved = true;
  };

  let told = 0;
  const work = () => {
    const passed = performance.now() - opened;
    const replayed = quick ? length : (length * passed) / REPLAY;
    const goal = Math.max(Math.min(replayed, length), length + passed - REPLAY > length ? length + passed : 0);
    const stop = performance.now() + SLICE;
    while (next.value && next.value.at <= goal && performance.now() < stop) {
      // Looking at the clock costs more than a packet does.
      for (let i = 0; i < 50 && next.value && next.value.at <= goal; i++) {
        const p = next.value;
        station.receive(p.protocol, p.bytes, p.address, start + p.at);
        here = p.at;
        next = show.next();
      }
    }
    if (!next.value || next.value.at > goal) here = Math.max(here, goal);
    station.pass(start + here);

    const time = performance.now();
    const replaying = here < length;
    if ((news || replaying || time - told > 1000) && (!quick || !replaying) && time - told > 100) {
      told = time;
      news = false;
      tell({ state: state() });
    }
    if (moved && following) {
      moved = false;
      tell({ frame: frameNow(station.watcher, following, start + here) });
    }
    setTimeout(work, replaying ? 0 : 40);
  };
  work();
}
