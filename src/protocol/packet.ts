/** What the two protocols have in common once they are off the wire. */

export type Protocol = 'sacn' | 'artnet';

/** One frame of levels for one universe, from one sender. */
export interface LevelsPacket {
  kind: 'levels';
  protocol: Protocol;
  universe: number;
  /** Who sent it, as the protocol sees it. Art-Net has no such field, so it is null there. */
  cid: string | null;
  name: string | null;
  priority: number;
  /** Null when the sender doesn't number its packets (Art-Net allows that). */
  sequence: number | null;
  /** The sender says this is the last one: it stopped on purpose. */
  goodbye: boolean;
  /** A view into the received packet. Copy it to keep it. */
  levels: Uint8Array;
}

/** An sACN sender listing the universes it is on, every ten seconds. */
export interface DiscoveryPacket {
  kind: 'discovery';
  cid: string;
  name: string;
  universes: number[];
}

/** An Art-Net node answering a poll. */
export interface NodePacket {
  kind: 'node';
  address: string;
  /** Nodes with more than four ports answer once per group of four. */
  bindIndex: number;
  shortName: string;
  longName: string;
  mac: string;
  /** Port-Addresses this node puts out on its DMX sockets. */
  outputs: number[];
}

/** Valid, and nothing this program needs. */
export interface OtherPacket {
  kind: 'other';
  what: string;
}

/** On a lighting port, and not what belongs there. */
export interface MalformedPacket {
  kind: 'malformed';
  protocol: Protocol;
  why: string;
}

export type Packet = LevelsPacket | DiscoveryPacket | NodePacket | OtherPacket | MalformedPacket;

export const other = (what: string): OtherPacket => ({ kind: 'other', what });

export const malformed = (protocol: Protocol, why: string): MalformedPacket => ({
  kind: 'malformed',
  protocol,
  why,
});

const utf8 = new TextDecoder();

/** A fixed-width text field: ends at the first zero byte, or at the end of the field. */
export function text(bytes: Uint8Array, start: number, length: number): string {
  let end = start;
  while (end < start + length && bytes[end] !== 0) end++;
  return utf8.decode(bytes.subarray(start, end)).trim();
}

export const u16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;

export const u32 = (b: Uint8Array, at: number) => u16(b, at) * 0x10000 + u16(b, at + 2);

export function startsWith(b: Uint8Array, at: number, prefix: readonly number[]): boolean {
  if (b.length < at + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (b[at + i] !== prefix[i]) return false;
  return true;
}
