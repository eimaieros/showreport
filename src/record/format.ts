/**
 * The recording, byte by byte.
 *
 *   file     "SHOWREP1", then the start time as a float64 (ms since 1970)
 *   record   uint32 length of the body, uint32 CRC-32 of the body, the body
 *   body     uint8 type, varint ms since the record before it, the rest
 *
 * All little-endian. A file is only ever added to, so a power cut can damage
 * the last record and nothing before it. The reader stops at the first record
 * that is short or whose checksum is wrong, and everything it returned until
 * then is good.
 */

import type { SourceRef, Incident, UniverseKey } from '../watch/incident.ts';

const MAGIC = [...'SHOWREP1'].map((c) => c.charCodeAt(0));
export const HEADER = 16;
const PREFIX = 8;

/** Nothing this program writes comes close. A length above it is damage. */
const LONGEST = 1 << 20;

const T_SOURCE = 1;
const T_LEVELS = 2;
const T_GONE = 3;
const T_INCIDENT = 4;
const T_CLOCK = 5;

export interface SourceInfo extends SourceRef {
  universe: UniverseKey;
}

export type Entry =
  | { type: 'source'; at: number; index: number; info: SourceInfo }
  | { type: 'levels'; at: number; index: number; runs: Uint8Array }
  /** `last` is when it was last heard: silence takes a few seconds to be sure of. */
  | { type: 'gone'; at: number; index: number; last: number }
  | { type: 'incident'; at: number; incident: Incident }
  | { type: 'clock'; at: number };

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(b: Uint8Array, from = 0, to = b.length): number {
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Room for one record: the largest is 512 levels and what describes them. */
const scratch = new Uint8Array(LONGEST);
const view = new DataView(scratch.buffer);

function putVarint(at: number, value: number): number {
  while (value > 0x7f) {
    scratch[at++] = (value & 0x7f) | 0x80;
    value = Math.floor(value / 128);
  }
  scratch[at++] = value;
  return at;
}

function getVarint(b: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (;;) {
    const byte = b[at++]!;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, at];
    scale *= 128;
  }
}

/** Turns what happened into bytes. Knows the time of the last record, and nothing else. */
export class Encoder {
  #last: number;

  constructor(start: number) {
    this.#last = Math.round(start);
  }

  static header(start: number): Uint8Array {
    const b = new Uint8Array(HEADER);
    b.set(MAGIC);
    new DataView(b.buffer).setFloat64(8, Math.round(start), true);
    return b;
  }

  source(at: number, index: number, info: SourceInfo): Uint8Array {
    return this.#json(T_SOURCE, at, info, index);
  }

  incident(at: number, incident: Incident): Uint8Array {
    return this.#json(T_INCIDENT, at, incident);
  }

  gone(at: number, index: number, last: number): Uint8Array {
    const end = putVarint(this.#begin(T_GONE, at), index);
    return this.#finish(putVarint(end, Math.max(0, this.#last - Math.round(last))));
  }

  clock(at: number): Uint8Array {
    return this.#finish(this.#begin(T_CLOCK, at));
  }

  /** Only what changed: how many channels to skip, how many follow, and those. */
  levels(at: number, index: number, before: Uint8Array, now: Uint8Array): Uint8Array {
    let end = putVarint(this.#begin(T_LEVELS, at), index);
    let done = 0;
    let c = 0;
    while (c < 512) {
      if (before[c] === now[c]) {
        c++;
        continue;
      }
      // A run costs two bytes to describe, so it goes on over gaps of up to two.
      let stop = c + 1;
      for (let i = stop; i < 512 && i - stop < 3; i++) if (before[i] !== now[i]) stop = i + 1;
      end = putVarint(end, c - done);
      end = putVarint(end, stop - c);
      scratch.set(now.subarray(c, stop), end);
      end += stop - c;
      done = stop;
      c = stop;
    }
    return this.#finish(end);
  }

  #begin(type: number, at: number): number {
    // Never backwards: a computer that corrects its clock must not write a negative gap.
    const passed = Math.max(0, Math.round(at) - this.#last);
    this.#last += passed;
    scratch[PREFIX] = type;
    return putVarint(PREFIX + 1, passed);
  }

  #json(type: number, at: number, value: unknown, index?: number): Uint8Array {
    let end = this.#begin(type, at);
    if (index !== undefined) end = putVarint(end, index);
    const { written } = new TextEncoder().encodeInto(JSON.stringify(value), scratch.subarray(end));
    return this.#finish(end + written);
  }

  #finish(end: number): Uint8Array {
    view.setUint32(0, end - PREFIX, true);
    view.setUint32(4, crc32(scratch, PREFIX, end), true);
    return scratch.slice(0, end);
  }
}

/** Puts a levels record on top of the levels before it. */
export function applyRuns(levels: Uint8Array, runs: Uint8Array): void {
  let at = 0;
  let c = 0;
  while (at < runs.length) {
    let skip: number;
    let count: number;
    [skip, at] = getVarint(runs, at);
    [count, at] = getVarint(runs, at);
    c += skip;
    levels.set(runs.subarray(at, at + count), c);
    c += count;
    at += count;
  }
}

/** Null if this isn't a recording. */
export function readStart(b: Uint8Array): number | null {
  if (b.length < HEADER || MAGIC.some((m, i) => b[i] !== m)) return null;
  return new DataView(b.buffer, b.byteOffset).getFloat64(8, true);
}

/** Walks through a file. `offset` is always at the end of the last good record. */
export class Reader {
  readonly start: number;
  #b: Uint8Array;
  #view: DataView;
  offset = HEADER;
  at: number;
  /** Everything before this has had its checksum looked at. */
  #checked = HEADER;

  constructor(b: Uint8Array) {
    const start = readStart(b);
    if (start === null) throw new Error('This is not a showreport recording.');
    this.#b = b;
    this.#view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.start = start;
    this.at = start;
  }

  /** The same file, longer: it is still being written. */
  extend(b: Uint8Array): void {
    this.#b = b;
    this.#view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }

  /** The next record, or null at the end, at damage, or if it is from after `until`. */
  next(until = Infinity): Entry | null {
    const b = this.#b;
    const from = this.offset + PREFIX;
    if (from > b.length) return null;
    const length = this.#view.getUint32(this.offset, true);
    const end = from + length;
    if (length < 2 || length > LONGEST || end > b.length) return null;
    if (end > this.#checked) {
      if (crc32(b, from, end) !== this.#view.getUint32(this.offset + 4, true)) return null;
      this.#checked = end;
    }

    const [passed, rest] = getVarint(b, from + 1);
    const at = this.at + passed;
    if (at > until) return null;
    this.at = at;
    this.offset = end;

    switch (b[from]) {
      case T_LEVELS: {
        const [index, runs] = getVarint(b, rest);
        return { type: 'levels', at, index, runs: b.subarray(runs, end) };
      }
      case T_SOURCE: {
        const [index, json] = getVarint(b, rest);
        return { type: 'source', at, index, info: parse(b, json, end) as SourceInfo };
      }
      case T_GONE: {
        const [index, next] = getVarint(b, rest);
        return { type: 'gone', at, index, last: at - getVarint(b, next)[0] };
      }
      case T_INCIDENT:
        return { type: 'incident', at, incident: parse(b, rest, end) as Incident };
      default:
        // A clock record, or one from a later version: either way, time went by.
        return { type: 'clock', at };
    }
  }
}

const utf8 = new TextDecoder();
const parse = (b: Uint8Array, from: number, to: number): unknown => JSON.parse(utf8.decode(b.subarray(from, to)));
