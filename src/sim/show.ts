/**
 * A pretend rig: desks, a media server and nodes that send real packets, with
 * things going wrong at times you choose.
 *
 * The tests use it to know exactly what the report should say, `--demo` plays
 * it in real time, and the page on the web runs it inside the browser.
 */

import { buildDmx, buildPollReply } from '../protocol/artnet.ts';
import type { Protocol } from '../protocol/packet.ts';
import { buildSacn } from '../protocol/sacn.ts';

/** Seconds from the start of the show. */
export type Window = [from: number, to: number];

export interface Sender {
  name: string;
  address: string;
  protocol: Protocol;
  universes: number[];
  priority?: number;
  /** When it is on. The whole show if left out. */
  on?: Window[];
  /** Says goodbye when it goes, as a desk that is shut down properly does. */
  polite?: boolean;
  /** Which look it plays. Senders with the same one send the same levels. */
  look?: number;
}

export interface PretendNode {
  name: string;
  address: string;
  outputs: number[];
  on?: Window[];
}

export interface Trouble {
  from: number;
  to: number;
  /** The sender's name. */
  sender: string;
  universes?: number[];
  /** The part of the packets that doesn't arrive. 1 is a pulled cable. */
  loses: number;
}

export interface Rig {
  senders: Sender[];
  nodes?: PretendNode[];
  troubles?: Trouble[];
  seed?: number;
  /** Frames a second while something moves. */
  rate?: number;
}

export interface Sent {
  /** Milliseconds from the start of the show. */
  at: number;
  address: string;
  protocol: Protocol;
  bytes: Uint8Array<ArrayBuffer>;
}

/** Numbers that look random and are the same every time. */
function hash(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ p, 0x01000193);
    h ^= h >>> 15;
  }
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 0x100000000;
}

const inside = (windows: Window[] | undefined, t: number) =>
  !windows || windows.some(([from, to]) => t >= from && t < to);

const FIXTURE = 16;
const FADE = 1.5;

/** When each cue starts, in seconds. Grows as the evening goes on. */
const cueTimes = new Map<number, number[]>();

function cueAt(seed: number, t: number): { cue: number; starts: number } {
  let times = cueTimes.get(seed);
  if (!times) cueTimes.set(seed, (times = [0]));
  while (times.at(-1)! <= t) times.push(times.at(-1)! + 6 + 14 * hash(seed, times.length));
  let cue = times.length - 2;
  while (times[cue]! > t) cue--;
  return { cue, starts: times[cue]! };
}

/** The last few cues, worked out. A fade needs two of them for each universe. */
const cueLevels = new Map<string, Uint8Array>();

function levelsOf(seed: number, cue: number, universe: number): Uint8Array {
  const key = `${seed}/${cue}/${universe}`;
  let levels = cueLevels.get(key);
  if (levels) return levels;
  levels = new Uint8Array(512);
  if (cue >= 0) {
    for (let f = 0; f < 512 / FIXTURE; f++) {
      const base = f * FIXTURE;
      // Eight channels do something: dimmer, four colours, pan, tilt and zoom.
      levels[base] = hash(seed, cue, f % 4) < 0.35 ? 0 : Math.round(120 + 135 * hash(seed, cue, f));
      for (let c = 1; c < 5; c++) {
        // The colour belongs to the cue, so fixtures match the way a designer would have them.
        levels[base + c] = Math.round(255 * hash(seed, cue, c, (f + universe) % 2) ** 1.5);
      }
      for (let c = 5; c < 8; c++) levels[base + c] = Math.round(255 * hash(seed, cue, f, c));
    }
  }
  if (cueLevels.size > 200) cueLevels.clear();
  cueLevels.set(key, levels);
  return levels;
}

const clamp = (x: number) => Math.max(0, Math.min(255, Math.round(x)));

/**
 * The levels at `t` seconds: a cue every so often, a fade into it, and in two
 * out of three cues something keeps moving. The rest stand still, which is
 * most of a real evening.
 */
export function look(seed: number, universe: number, t: number, out: Uint8Array): void {
  const { cue, starts } = cueAt(seed, t);
  const now = levelsOf(seed, cue, universe);
  const faded = (t - starts) / FADE;
  if (faded >= 1) out.set(now);
  else {
    const before = levelsOf(seed, cue - 1, universe);
    for (let i = 0; i < 512; i++) out[i] = Math.round(before[i]! + (now[i]! - before[i]!) * faded);
  }
  if (faded < 1) sway(universe, cue - 1, t, 1 - faded, out);
  sway(universe, cue, t, Math.min(1, faded), out);
}

/** In a cue that moves, every other fixture sways. `part` is how far the cue has faded in. */
function sway(universe: number, cue: number, t: number, part: number, out: Uint8Array): void {
  if (cue < 0 || cue % 3 === 0) return;
  for (let f = cue % 2; f < 512 / FIXTURE; f += 2) {
    const base = f * FIXTURE;
    const wave = Math.sin(t * 2.2 + f * 0.7 + universe) * part;
    out[base] = clamp(out[base]! + 60 * wave);
    out[base + 5] = clamp(out[base + 5]! + 90 * wave);
    out[base + 6] = clamp(out[base + 6]! + 70 * Math.cos(t * 1.7 + f) * part);
  }
}

/** Everything that arrives at the recorder, in order. */
export function* play(rig: Rig, from = 0, to = Infinity): Generator<Sent> {
  const seed = rig.seed ?? 1;
  const step = 1000 / (rig.rate ?? 40);
  const senders = rig.senders.map((s, i) => ({
    ...s,
    cid: Array.from({ length: 32 }, (_, k) => Math.floor(16 * hash(77, i, k)).toString(16)).join(''),
    wasOn: false,
    streams: s.universes.map((universe) => ({
      universe,
      sequence: 0,
      levels: new Uint8Array(512),
      sent: new Uint8Array(512),
      lastAt: -Infinity,
      repeats: 0,
    })),
  }));
  let nextPoll = 0;

  for (let frame = Math.ceil(from / step); frame * step < to; frame++) {
    const at = frame * step;
    const t = at / 1000;
    for (const s of senders) {
      const on = inside(s.on, t);
      const leaving = s.wasOn && !on;
      s.wasOn = on;
      if (!on && !(leaving && s.polite)) continue;
      for (const u of s.streams) {
        look(s.look ?? seed, u.universe, t, u.levels);
        // Three times the same, and then once a second is enough. That is what
        // E1.31 asks for, and a quiet look is quiet on the network too.
        const same = u.levels.every((v, i) => v === u.sent[i]);
        u.repeats = same ? u.repeats + 1 : 0;
        if (!leaving && u.repeats > 3 && at - u.lastAt < 900) continue;
        u.sent.set(u.levels);
        u.lastAt = at;
        u.sequence = s.protocol === 'sacn' ? (u.sequence + 1) & 0xff : (u.sequence % 255) + 1;
        const lost = rig.troubles?.some(
          (x) =>
            x.sender === s.name &&
            t >= x.from &&
            t < x.to &&
            (!x.universes || x.universes.includes(u.universe)) &&
            hash(seed, frame, u.universe) < x.loses,
        );
        if (lost) continue;
        const { universe, sequence, levels } = u;
        const bytes =
          s.protocol === 'sacn'
            ? buildSacn({
                cid: s.cid,
                name: s.name,
                universe,
                sequence,
                levels,
                goodbye: leaving,
                ...(s.priority === undefined ? {} : { priority: s.priority }),
              })
            : buildDmx({ universe, sequence, levels });
        yield { at, address: s.address, protocol: s.protocol, bytes };
      }
    }
    if (at >= nextPoll) {
      nextPoll = at + 2500;
      for (const n of rig.nodes ?? []) {
        if (!inside(n.on, t)) continue;
        const bytes = buildPollReply({
          address: n.address,
          shortName: n.name,
          longName: `${n.name} (pretend node)`,
          outputs: n.outputs,
        });
        yield { at, address: n.address, protocol: 'artnet', bytes };
      }
    }
  }
}

const min = (m: number, s = 0) => m * 60 + s;

/** An evening on which most things go wrong once. */
export const badEvening: Rig = {
  seed: 7,
  senders: [
    { name: 'FOH desk', address: '10.0.0.10', protocol: 'sacn', universes: [1, 2, 3, 4, 5, 6] },
    // Somebody switches on the spare desk to check a cue, and it starts sending.
    { name: 'Spare desk', address: '10.0.0.11', protocol: 'sacn', universes: [3], on: [[min(9, 40), min(10, 28)]], look: 8 },
    { name: 'House lights', address: '10.0.0.20', protocol: 'sacn', universes: [10], look: 3 },
    { name: 'Fire panel', address: '10.0.0.21', protocol: 'sacn', universes: [10], priority: 180, on: [[min(21, 5), min(22, 30)]], look: 4 },
    { name: 'Media server', address: '10.0.0.30', protocol: 'artnet', universes: [0, 1], look: 5 },
  ],
  nodes: [
    { name: 'Stage left', address: '10.0.0.41', outputs: [0, 1], on: [[0, min(17, 12)], [min(17, 52), Infinity]] },
    { name: 'Stage right', address: '10.0.0.42', outputs: [16, 17] },
    // Controllers answer too. That is where the recorder learns this one's name.
    { name: 'Media server', address: '10.0.0.30', outputs: [] },
  ],
  troubles: [
    // The switch at the desk restarts.
    { sender: 'FOH desk', from: min(4, 12), to: min(4, 19), loses: 1 },
    // The media server is on Wi-Fi.
    { sender: 'Media server', from: min(13, 30), to: min(14, 15), loses: 0.06 },
  ],
};
