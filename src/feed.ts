/** What a screen needs to know, and how it travels there. */

import type { Evening, Moment, Point } from './record/player.ts';
import type { SourceRef, UniverseKey } from './watch/incident.ts';
import type { Watcher } from './watch/watcher.ts';

export interface State {
  now: number;
  evening: Evening;
  /** Who is sending each universe right now. */
  sending: { universe: UniverseKey; sources: SourceRef[] }[];
  nodes: { name: string; address: string; outputs: number[]; answering: boolean }[];
  /** Null when nothing is being kept, as in the demo. */
  folder: string | null;
  bytes: number;
}

/** The levels of everyone on one universe at one time. */
export interface Frame {
  universe: UniverseKey;
  at: number;
  sources: (SourceRef & { live: boolean; levels: Uint8Array })[];
}

/** Where the screen gets its data: a recorder on the network, or the one inside the page. */
export interface Feed {
  subscribe(see: (state: State) => void): () => void;
  /** Frames as they come in, until the returned function is called. */
  follow(universe: UniverseKey, see: (frame: Frame) => void): () => void;
  /** The frame at some moment in the past. */
  frame(universe: UniverseKey, at: number): Promise<Frame>;
  channel(universe: UniverseKey, device: string, channel: number, from: number, to: number): Promise<Point[]>;
}

export function sending(watcher: Watcher): State['sending'] {
  return [...watcher.universes.values()].map((u) => ({
    universe: u.key,
    sources: u.sources
      .filter((s) => s.live)
      .map(({ device, name, address, priority }) => ({ device, name, address, priority })),
  }));
}

export const nodes = (watcher: Watcher): State['nodes'] =>
  [...watcher.nodes.values()].map(({ name, address, outputs, answering }) => ({ name, address, outputs, answering }));

export function frameNow(watcher: Watcher, universe: UniverseKey, at: number): Frame {
  return { universe, at, sources: watcher.universes.get(universe)?.sources.map(pick) ?? [] };
}

/** A moment from the recording, with what became clear a little later. */
export function frameThen(moments: Moment[], evening: Evening, universe: UniverseKey, at: number): Frame {
  // It takes two and a half seconds to be sure that a source is gone. By now
  // the report knows when it really went, so the past can be shown as it was.
  const silent = new Set<string>();
  for (const i of evening.incidents) {
    if (i.kind === 'silent' && i.universe === universe && i.openedAt < at && (i.closedAt ?? Infinity) > at) {
      silent.add(i.source.device);
    }
  }
  return { universe, at, sources: moments.map((m) => ({ ...pick(m), live: m.live && !silent.has(m.device) })) };
}

const pick = ({ device, name, address, priority, live, levels }: Omit<Moment, 'index'>) => ({
  device,
  name,
  address,
  priority,
  live,
  levels,
});

/** A frame as bytes: the length of a JSON header, the header, and 512 bytes a source. */
export function packFrame(f: Frame): Uint8Array {
  const head = new TextEncoder().encode(
    JSON.stringify({ universe: f.universe, at: f.at, sources: f.sources.map(({ levels: _, ...rest }) => rest) }),
  );
  const b = new Uint8Array(4 + head.length + 512 * f.sources.length);
  new DataView(b.buffer).setUint32(0, head.length);
  b.set(head, 4);
  f.sources.forEach((s, i) => b.set(s.levels, 4 + head.length + 512 * i));
  return b;
}

export function unpackFrame(b: Uint8Array): Frame {
  const length = new DataView(b.buffer, b.byteOffset).getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + length)));
  const levels = (i: number) => b.slice(4 + length + 512 * i, 4 + length + 512 * (i + 1));
  return { ...head, sources: head.sources.map((s: object, i: number) => ({ ...s, levels: levels(i) })) };
}
