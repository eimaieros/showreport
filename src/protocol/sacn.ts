/**
 * sACN, the everyday name for ANSI E1.31: DMX levels over UDP multicast.
 *
 * The numbers in here are byte offsets from the packet tables in the standard.
 * Everything arrives from the network, so nothing is read before the length
 * that makes it safe has been checked.
 */

import { malformed, other, startsWith, text, u16, u32, type Packet } from './packet.ts';

export const SACN_PORT = 5568;

/** Senders list their universes on this one. */
export const DISCOVERY_UNIVERSE = 64214;

/** Without packets for this long, a receiver treats the source as gone (E1.31, 6.7.1). */
export const SACN_TIMEOUT = 2500;

const ACN_ID = [...'ASC-E1.17\0\0\0'].map((c) => c.charCodeAt(0));

const ROOT_DATA = 0x00000004;
const ROOT_EXTENDED = 0x00000008;
const FRAME_DATA = 0x00000002;
const FRAME_DISCOVERY = 0x00000002;

const PREVIEW = 0x80;
const TERMINATED = 0x40;

const FIRST_LEVEL = 126;

/** Each universe has its own multicast group: 239.255 and the number in two bytes. */
export const groupFor = (universe: number) => `239.255.${universe >> 8}.${universe & 0xff}`;

const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

function cidOf(b: Uint8Array): string {
  let cid = '';
  for (let i = 22; i < 38; i++) cid += hex[b[i]!];
  return cid;
}

export function parseSacn(b: Uint8Array): Packet {
  if (b.length < 44) return malformed('sacn', 'too short to be sACN');
  if (u16(b, 0) !== 0x0010 || u16(b, 2) !== 0 || !startsWith(b, 4, ACN_ID)) {
    return malformed('sacn', "doesn't start like an ACN packet");
  }
  const root = u32(b, 18);
  if (root === ROOT_EXTENDED) return u32(b, 40) === FRAME_DISCOVERY ? parseDiscovery(b) : other('sACN sync');
  if (root !== ROOT_DATA) return other('an ACN packet that is not sACN');
  if (u32(b, 40) !== FRAME_DATA) return other('sACN data of a kind this does not know');
  return parseData(b);
}

function parseData(b: Uint8Array): Packet {
  if (b.length < FIRST_LEVEL) return malformed('sacn', 'cut off before the levels');

  const universe = u16(b, 113);
  if (universe < 1 || universe > 63999) return malformed('sacn', `universe ${universe} doesn't exist`);
  const priority = b[108]!;
  if (priority > 200) return malformed('sacn', `priority ${priority} is over the maximum of 200`);

  // Counts the start code too, so 512 levels are 513 values.
  const values = u16(b, 123);
  if (values < 1 || values > 513) return malformed('sacn', `says it has ${values} values`);
  if (b.length < FIRST_LEVEL - 1 + values) return malformed('sacn', 'cut off in the middle of the levels');

  const options = b[112]!;
  // Preview data is for visualisers. It must not reach a light, so it is no
  // part of what happened on stage.
  if (options & PREVIEW) return other('sACN preview data');
  // 0xdd carries a priority per channel, and others carry text or tests.
  if (b[125] !== 0) return other(`sACN with start code 0x${hex[b[125]!]}`);

  return {
    kind: 'levels',
    protocol: 'sacn',
    universe,
    cid: cidOf(b),
    name: text(b, 44, 64),
    priority,
    sequence: b[111]!,
    goodbye: (options & TERMINATED) !== 0,
    levels: b.subarray(FIRST_LEVEL, FIRST_LEVEL - 1 + values),
  };
}

function parseDiscovery(b: Uint8Array): Packet {
  if (b.length < 120) return malformed('sacn', 'a discovery packet cut off before its list');
  // The length of this layer covers its own eight-byte header and two bytes a universe.
  const inList = (u16(b, 112) & 0x0fff) - 8;
  if (inList < 0 || inList % 2 !== 0 || inList > 1024 || b.length < 120 + inList) {
    return malformed('sacn', 'a discovery packet whose list has the wrong length');
  }
  const universes: number[] = [];
  for (let at = 120; at < 120 + inList; at += 2) universes.push(u16(b, at));
  return { kind: 'discovery', cid: cidOf(b), name: text(b, 44, 64), universes };
}

// ---------------------------------------------------------------------------
// Building packets: for the simulated rig, the tests and the benchmark. The
// recorder itself never sends levels to anyone.

function writeRoot(b: Uint8Array, vector: number, cid: string) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  view.setUint16(0, 0x0010);
  b.set(ACN_ID, 4);
  view.setUint16(16, 0x7000 | (b.length - 16));
  view.setUint32(18, vector);
  for (let i = 0; i < 16; i++) b[22 + i] = parseInt(cid.slice(i * 2, i * 2 + 2), 16);
  view.setUint16(38, 0x7000 | (b.length - 38));
  return view;
}

export interface SacnFields {
  cid: string;
  name: string;
  universe: number;
  sequence: number;
  levels: Uint8Array;
  priority?: number;
  goodbye?: boolean;
}

export function buildSacn(f: SacnFields): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(FIRST_LEVEL + f.levels.length);
  const view = writeRoot(b, ROOT_DATA, f.cid);
  view.setUint32(40, FRAME_DATA);
  new TextEncoder().encodeInto(f.name, b.subarray(44, 107));
  b[108] = f.priority ?? 100;
  b[111] = f.sequence;
  b[112] = f.goodbye ? TERMINATED : 0;
  view.setUint16(113, f.universe);
  view.setUint16(115, 0x7000 | (b.length - 115));
  b[117] = 0x02;
  b[118] = 0xa1;
  view.setUint16(121, 1);
  view.setUint16(123, f.levels.length + 1);
  b.set(f.levels, FIRST_LEVEL);
  return b;
}

export function buildDiscovery(f: { cid: string; name: string; universes: number[] }): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(120 + f.universes.length * 2);
  const view = writeRoot(b, ROOT_EXTENDED, f.cid);
  view.setUint32(40, FRAME_DISCOVERY);
  new TextEncoder().encodeInto(f.name, b.subarray(44, 107));
  view.setUint16(112, 0x7000 | (b.length - 112));
  view.setUint32(114, 1);
  f.universes.forEach((u, i) => view.setUint16(120 + i * 2, u));
  return b;
}
