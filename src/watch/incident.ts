/** What can go wrong, as data. The sentences people read are in report.ts. */

import type { Protocol } from '../protocol/packet.ts';

/** 'sacn:5' or 'artnet:0'. */
export type UniverseKey = `${Protocol}:${number}`;

export interface SourceRef {
  /** Which device. A desk on six universes is one device. */
  device: string;
  name: string;
  address: string;
  priority: number;
}

interface Base {
  id: number;
  /** When it started, not when it was noticed: a silence starts at the last packet. */
  openedAt: number;
  /** Null while it is still going on. */
  closedAt: number | null;
}

/** A source stopped without saying goodbye. */
export interface Silent extends Base {
  kind: 'silent';
  universe: UniverseKey;
  source: SourceRef;
  /** Somebody else was sending the same universe, so the lights had something to follow. */
  covered: string | null;
}

/** Two sources of equal standing on one universe. */
export interface Conflict extends Base {
  kind: 'conflict';
  universe: UniverseKey;
  sources: SourceRef[];
  /** The most channels they disagreed on at one time. */
  channels: number;
}

/** A source with a higher priority came in over another one. Often on purpose. */
export interface Takeover extends Base {
  kind: 'takeover';
  universe: UniverseKey;
  source: SourceRef;
  over: SourceRef;
}

/** Numbered packets that never arrived. */
export interface Loss extends Base {
  kind: 'loss';
  universe: UniverseKey;
  source: SourceRef;
  lost: number;
  received: number;
}

/** An Art-Net node that used to answer. */
export interface NodeLost extends Base {
  kind: 'node';
  name: string;
  address: string;
  /** The Art-Net universes it turns into light. */
  outputs: number[];
}

/** Something sending packets to a lighting port that aren't lighting. */
export interface Garbage extends Base {
  kind: 'garbage';
  address: string;
  protocol: Protocol;
  why: string;
  count: number;
}

/** The computer this runs on could not keep up. The network is not to blame. */
export interface Busy extends Base {
  kind: 'busy';
  missed: number;
}

/** The disk didn't take the recording: full, most likely. */
export interface Unwritten extends Base {
  kind: 'unwritten';
  why: string;
}

/** Nobody was listening: the recorder itself was off. */
export interface Gap extends Base {
  kind: 'gap';
}

export type Incident = Silent | Conflict | Takeover | Loss | NodeLost | Garbage | Busy | Unwritten | Gap;

/** A problem is something to look into. A note is something to know. */
export function severity(i: Incident): 'problem' | 'note' {
  switch (i.kind) {
    case 'takeover':
    case 'garbage':
    case 'busy':
    case 'gap':
      return 'note';
    case 'conflict':
      // Two desks in step look like one, until one of them moves.
      return i.channels > 0 ? 'problem' : 'note';
    default:
      return 'problem';
  }
}

export function universeKey(protocol: Protocol, universe: number): UniverseKey {
  return `${protocol}:${universe}`;
}

export function splitKey(key: UniverseKey): { protocol: Protocol; universe: number } {
  const at = key.indexOf(':');
  return { protocol: key.slice(0, at) as Protocol, universe: Number(key.slice(at + 1)) };
}

/** sACN before Art-Net, then by number. */
export function compareKeys(a: UniverseKey, b: UniverseKey): number {
  const x = splitKey(a);
  const y = splitKey(b);
  if (x.protocol !== y.protocol) return x.protocol === 'sacn' ? -1 : 1;
  return x.universe - y.universe;
}
