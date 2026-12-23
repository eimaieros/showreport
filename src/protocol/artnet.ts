/**
 * Art-Net 4: DMX levels over UDP, and nodes that answer when asked who is there.
 * Art-Net is designed by and copyright Artistic Licence.
 *
 * Mind the two byte orders: the opcode is little-endian, nearly everything
 * else is big-endian.
 */

import { malformed, other, startsWith, text, u16, type Packet } from './packet.ts';

export const ARTNET_PORT = 6454;

/**
 * Current senders repeat an unchanged look about once a second. Older ones do
 * it every four, so silence only counts as silence after five.
 */
export const ARTNET_TIMEOUT = 5000;

const ARTNET_ID = [...'Art-Net\0'].map((c) => c.charCodeAt(0));

const OP_POLL = 0x2000;
const OP_POLL_REPLY = 0x2100;
const OP_DMX = 0x5000;

const FIRST_LEVEL = 18;

export function parseArtnet(b: Uint8Array): Packet {
  if (!startsWith(b, 0, ARTNET_ID)) return malformed('artnet', "doesn't start with Art-Net's name");
  if (b.length < 10) return malformed('artnet', 'too short to be Art-Net');
  const op = b[8]! | (b[9]! << 8);
  if (op === OP_DMX) return parseDmx(b);
  if (op === OP_POLL_REPLY) return parsePollReply(b);
  return other(`Art-Net 0x${op.toString(16)}`);
}

function parseDmx(b: Uint8Array): Packet {
  if (b.length < FIRST_LEVEL) return malformed('artnet', 'cut off before the levels');
  const count = u16(b, 16);
  // The standard says an even number from 2. Some senders use odd ones, and
  // nodes accept them, so they did reach the stage.
  if (count < 1 || count > 512) return malformed('artnet', `says it has ${count} levels`);
  if (b.length < FIRST_LEVEL + count) return malformed('artnet', 'cut off in the middle of the levels');
  const sequence = b[12]!;
  return {
    kind: 'levels',
    protocol: 'artnet',
    universe: ((b[15]! & 0x7f) << 8) | b[14]!,
    cid: null,
    name: null,
    priority: 100,
    sequence: sequence === 0 ? null : sequence,
    goodbye: false,
    levels: b.subarray(FIRST_LEVEL, FIRST_LEVEL + count),
  };
}

function parsePollReply(b: Uint8Array): Packet {
  // 207 bytes is the oldest version still in use; later fields came at the end.
  if (b.length < 207) return malformed('artnet', 'a poll reply that is cut off');
  const ports = Math.min(4, u16(b, 172));
  const base = ((b[18]! & 0x7f) << 8) | ((b[19]! & 0x0f) << 4);
  const outputs: number[] = [];
  for (let i = 0; i < ports; i++) {
    const canOutput = (b[174 + i]! & 0x80) !== 0;
    if (canOutput) outputs.push(base | (b[190 + i]! & 0x0f));
  }
  return {
    kind: 'node',
    address: `${b[10]}.${b[11]}.${b[12]}.${b[13]}`,
    bindIndex: b[211] ?? 0,
    shortName: text(b, 26, 18),
    longName: text(b, 44, 64),
    mac: Array.from(b.subarray(201, 207), (x) => x.toString(16).padStart(2, '0')).join(':'),
    outputs,
  };
}

/** The question every node answers. This is the only thing the recorder sends. */
export function buildPoll(): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(14);
  b.set(ARTNET_ID);
  b[9] = OP_POLL >> 8;
  b[11] = 14;
  return b;
}

// ---------------------------------------------------------------------------
// For the simulated rig, the tests and the benchmark.

export function buildDmx(f: { universe: number; sequence: number; levels: Uint8Array }): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(FIRST_LEVEL + f.levels.length);
  b.set(ARTNET_ID);
  b[9] = OP_DMX >> 8;
  b[11] = 14;
  b[12] = f.sequence;
  b[14] = f.universe & 0xff;
  b[15] = f.universe >> 8;
  b[16] = f.levels.length >> 8;
  b[17] = f.levels.length & 0xff;
  b.set(f.levels, FIRST_LEVEL);
  return b;
}

export function buildPollReply(f: {
  address: string;
  shortName: string;
  longName: string;
  outputs: number[];
}): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(239);
  const encode = new TextEncoder();
  b.set(ARTNET_ID);
  b[9] = OP_POLL_REPLY >> 8;
  b.set(f.address.split('.').map(Number), 10);
  b[14] = ARTNET_PORT & 0xff;
  b[15] = ARTNET_PORT >> 8;
  const first = f.outputs[0] ?? 0;
  b[18] = first >> 8;
  b[19] = (first >> 4) & 0x0f;
  encode.encodeInto(f.shortName, b.subarray(26, 43));
  encode.encodeInto(f.longName, b.subarray(44, 107));
  b[173] = f.outputs.length;
  f.outputs.forEach((o, i) => {
    b[174 + i] = 0x80;
    b[190 + i] = o & 0x0f;
  });
  b.set([0x02, 0, 0, ...f.address.split('.').slice(1).map(Number)], 201);
  b[211] = 1;
  return b;
}
