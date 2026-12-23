/**
 * The parts, put together: packets go in, and come out as incidents and a
 * recording. Knows nothing about sockets or files, so it runs the same in the
 * recorder, in the tests and in a browser.
 */

import { parseArtnet } from './protocol/artnet.ts';
import type { Packet, Protocol } from './protocol/packet.ts';
import { parseSacn } from './protocol/sacn.ts';
import { Recorder, type Store } from './record/recorder.ts';
import { Watcher } from './watch/watcher.ts';

/** How often to look for silence. */
const LOOK = 250;

export class Station {
  readonly watcher: Watcher;
  readonly recorder: Recorder;
  #nextLook = 0;
  #nextSecond = 0;

  constructor(store: Store, options: { firstId?: number; segment?: number } = {}) {
    this.watcher = new Watcher(options.firstId);
    this.recorder = new Recorder(this.watcher, store, options.segment);
  }

  receive(protocol: Protocol, bytes: Uint8Array, address: string, at: number): Packet {
    this.pass(at);
    const packet = protocol === 'sacn' ? parseSacn(bytes) : parseArtnet(bytes);
    this.watcher.packet(packet, address, at);
    return packet;
  }

  /** Time goes by, with or without packets. */
  pass(at: number): void {
    if (this.#nextLook === 0) {
      this.#nextLook = at;
      this.#nextSecond = at;
    }
    // After a long pause (a laptop that slept), one look is enough.
    if (at - this.#nextLook > 60_000) this.#nextLook = at;
    while (this.#nextLook <= at) {
      this.watcher.tick(this.#nextLook);
      if (this.#nextLook >= this.#nextSecond) {
        this.recorder.tick(this.#nextLook);
        this.#nextSecond = this.#nextLook + 1000;
      }
      this.#nextLook += LOOK;
    }
  }
}
