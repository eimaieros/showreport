/** Goes back to a moment. */

import { compareKeys, type Incident, type UniverseKey } from '../watch/incident.ts';
import { applyRuns, Reader, type Entry, type SourceInfo } from './format.ts';

/** One five-minute file, wherever it is kept. */
export interface Segment {
  start: number;
  /** Nothing will be added to it any more. */
  final: boolean;
  /** The whole file. For the one still being written, what is there so far. */
  load(): Uint8Array;
}

export interface Point {
  at: number;
  /** Null from the moment it stopped sending. */
  level: number | null;
}

export interface Moment extends SourceInfo {
  index: number;
  live: boolean;
  levels: Uint8Array;
}

/** While reading, the whole picture is remembered this often. Going back starts from there. */
const MARK = 5000;
/** Or when this much has gone by. On a large rig five seconds are a lot of reading. */
const MARK_BYTES = 1 << 21;
/** Files that stay open. People look at a few moments in turn. */
const OPEN = 3;

/** A file that is open, with a playhead in it. */
class Tape {
  readonly segment: Segment;
  readonly sources = new Map<number, Moment>();
  #reader: Reader;
  #final: boolean;
  #marks: { at: number; offset: number; sources: Moment[] }[];

  constructor(segment: Segment) {
    this.segment = segment;
    // Asked before loading: if it is finished in between, it is only looked at once more.
    this.#final = segment.final;
    this.#reader = new Reader(segment.load());
    this.#marks = [{ at: this.#reader.at, offset: this.#reader.offset, sources: [] }];
  }

  /** Puts the playhead at a moment, from the nearest place before it. */
  seek(at: number): this {
    const mark = this.#marks.findLast((m) => m.at <= at) ?? this.#marks[0]!;
    if (this.#reader.at > at || mark.at > this.#reader.at) {
      this.#reader.at = mark.at;
      this.#reader.offset = mark.offset;
      this.sources.clear();
      for (const s of mark.sources) this.sources.set(s.index, copy(s));
    }
    return this.play(at);
  }

  /** Reads on to a moment, and shows what goes by. */
  play(to: number, see?: (e: Entry) => void): this {
    if (!this.#final) {
      const { final } = this.segment;
      this.#reader.extend(this.segment.load());
      this.#final = final;
    }
    for (let e = this.#reader.next(to); e; e = this.#reader.next(to)) {
      this.#apply(e);
      see?.(e);
      const { at, offset } = this.#reader;
      const last = this.#marks.at(-1)!;
      if (at - last.at >= MARK || offset - last.offset >= MARK_BYTES) {
        this.#marks.push({ at, offset, sources: [...this.sources.values()].map(copy) });
      }
    }
    return this;
  }

  #apply(e: Entry): void {
    if (e.type === 'source') {
      const known = this.sources.get(e.index);
      if (known) Object.assign(known, e.info, { live: true });
      else this.sources.set(e.index, { ...e.info, index: e.index, live: true, levels: new Uint8Array(512) });
    } else if (e.type === 'levels') {
      const s = this.sources.get(e.index);
      if (s) applyRuns(s.levels, e.runs);
    } else if (e.type === 'gone') {
      const s = this.sources.get(e.index);
      if (s) s.live = false;
    }
  }
}

const copy = (s: Moment): Moment => ({ ...s, levels: s.levels.slice() });

export class Player {
  #segments: () => readonly Segment[];
  #open: Tape[] = [];

  /** Takes a function because the list grows while the show goes on. */
  constructor(segments: () => readonly Segment[]) {
    this.#segments = segments;
  }

  /** Everyone who had been heard on a universe by `at`, and their levels at that time. */
  universe(key: UniverseKey, at: number): Moment[] {
    const segment = this.#segments().findLast((s) => s.start <= at);
    if (!segment) return [];
    return [...this.#tape(segment).seek(at).sources.values()].filter((s) => s.universe === key);
  }

  /**
   * One channel of one sender over time: what it was at `from`, and a point for
   * each change after that. Senders are looked up by name and not by number,
   * because the numbers start over when the recorder does.
   */
  channel(key: UniverseKey, device: string, channel: number, from: number, to: number): Point[] {
    const points: Point[] = [];
    const add = (at: number, s: Moment) => {
      const level = s.live ? s.levels[channel]! : null;
      // A sender is announced just before its levels are. What comes last is what it was.
      if (points.at(-1)?.at === at) points.pop();
      if (points.length === 0 || points.at(-1)!.level !== level) points.push({ at, level });
    };
    const segments = this.#segments();
    const first = Math.max(0, segments.findLastIndex((s) => s.start <= from));
    for (const segment of segments.slice(first)) {
      if (segment.start > to) break;
      const tape = this.#tape(segment).seek(from);
      for (const s of tape.sources.values()) {
        if (s.universe === key && s.device === device) add(Math.max(from, segment.start), s);
      }
      tape.play(to, (e) => {
        if (!('index' in e)) return;
        const s = tape.sources.get(e.index);
        if (s?.universe !== key || s.device !== device) return;
        // That it was gone became clear later than it was.
        add(e.type === 'gone' ? Math.max(from, e.last) : e.at, s);
      });
    }
    return points;
  }

  #tape(segment: Segment): Tape {
    const at = this.#open.findIndex((t) => t.segment === segment);
    const tape = at < 0 ? new Tape(segment) : this.#open.splice(at, 1)[0]!;
    this.#open.unshift(tape);
    this.#open.length = Math.min(this.#open.length, OPEN);
    return tape;
  }
}

export interface Evening {
  from: number;
  to: number;
  incidents: Incident[];
  /** Who was there, on which universes, and from when to when. */
  devices: { device: string; name: string; address: string; from: number; to: number; universes: UniverseKey[] }[];
  /** For each universe, when somebody was sending it. */
  activity: { universe: UniverseKey; spans: { from: number; to: number }[] }[];
}

/** More than this without a record, and the recorder was off. */
const GAP = 5000;

/** Reads a whole recording and puts the evening back together. */
export function readEvening(segments: readonly Segment[]): Evening | null {
  const incidents = new Map<number, Incident>();
  const gaps: { from: number; to: number }[] = [];
  const devices = new Map<string, { name: string; address: string; from: number; to: number; on: Set<UniverseKey> }>();
  const activity = new Map<UniverseKey, { from: number; to: number }[]>();
  let from: number | null = null;
  let last = 0;

  for (const segment of segments) {
    const reader = new Reader(segment.load());
    from ??= reader.start;
    if (last > 0 && reader.start - last > GAP) gaps.push({ from: last, to: reader.start });
    last = Math.max(last, reader.start);

    // Each file starts by naming everyone who is there, so nobody carries over.
    const live = new Map<number, SourceInfo>();
    const present = (s: SourceInfo, at: number) => {
      devices.get(s.device)!.to = at;
      activity.get(s.universe)!.at(-1)!.to = at;
    };
    for (let e = reader.next(); e; e = reader.next()) {
      last = e.at;
      if (e.type === 'incident') incidents.set(e.incident.id, e.incident);
      else if (e.type === 'clock') for (const s of live.values()) present(s, e.at);
      else if (e.type === 'gone') {
        const s = live.get(e.index);
        live.delete(e.index);
        // It was there until it was last heard. If someone else is still on
        // the universe, the next clock record moves this on again.
        if (s) present(s, e.last);
      } else if (e.type === 'source') {
        const { device, name, address, universe } = e.info;
        const known = devices.get(device);
        if (known) Object.assign(known, { name, address });
        else devices.set(device, { name, address, from: e.at, to: e.at, on: new Set() });
        devices.get(device)!.on.add(universe);

        const spans = activity.get(universe) ?? [];
        activity.set(universe, spans);
        const someoneElse = [...live.values()].some((s) => s.universe === universe);
        const joins = spans.length > 0 && e.at - spans.at(-1)!.to < 1500;
        if (!someoneElse && !joins) spans.push({ from: e.at, to: e.at });
        live.set(e.index, e.info);
      }
    }
    for (const s of live.values()) present(s, last);
  }
  if (from === null) return null;

  let id = 0;
  for (const known of incidents.keys()) id = Math.max(id, known);
  const all: Incident[] = [
    ...incidents.values(),
    ...gaps.map((g) => ({ id: ++id, kind: 'gap' as const, openedAt: g.from, closedAt: g.to })),
  ];
  return {
    from,
    to: last,
    incidents: all.sort((a, b) => a.openedAt - b.openedAt || a.id - b.id),
    devices: [...devices].map(([device, { on, ...d }]) => ({ device, ...d, universes: [...on].sort(compareKeys) })),
    activity: [...activity]
      .map(([universe, spans]) => ({ universe, spans }))
      .sort((a, b) => compareKeys(a.universe, b.universe)),
  };
}
