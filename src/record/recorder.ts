/** Writes down what the watcher sees, in files of five minutes. */

import type { Incident } from '../watch/incident.ts';
import type { Listener, Source, Watcher } from '../watch/watcher.ts';
import { Encoder } from './format.ts';

export const SEGMENT = 5 * 60_000;

/** Where the bytes end up: files on a disk, or memory in the browser demo. */
export interface Store {
  /** Closes the segment before it, if there is one, and starts another. */
  begin(start: number, header: Uint8Array): void;
  write(bytes: Uint8Array): void;
  end(): void;
}

export class Recorder implements Listener {
  #watcher: Watcher;
  #store: Store;
  #encoder: Encoder | null = null;
  #closed = false;
  #start = 0;
  #clock = 0;
  /** The levels as they were last written, per source. */
  #written = new Map<number, Uint8Array>();
  #segment: number;

  constructor(watcher: Watcher, store: Store, segment = SEGMENT) {
    this.#watcher = watcher;
    this.#store = store;
    this.#segment = segment;
    watcher.listen(this);
  }

  source(s: Source, at: number): void {
    this.#at(at, (e) => e.source(at, s.index, infoOf(s)));
  }

  levels(s: Source, at: number): void {
    this.#at(at, (e) => this.#change(e, s, at));
  }

  gone(s: Source, at: number): void {
    this.#at(this.#clock, (e) => e.gone(this.#clock, s.index, at));
  }

  incident(incident: Incident): void {
    this.#at(this.#clock, (e) => e.incident(this.#clock, incident));
  }

  /**
   * Once a second, whether or not anything happens. It is how a reader tells
   * a quiet hour from an hour when the recorder was off.
   */
  tick(at: number): void {
    this.#at(at, (e) => e.clock(at));
  }

  close(): void {
    this.#closed = true;
    this.#store.end();
  }

  #at(at: number, encode: (e: Encoder) => Uint8Array): void {
    if (this.#closed) return;
    this.#clock = Math.max(this.#clock, at);
    if (!this.#encoder || at - this.#start >= this.#segment) this.#begin(at);
    this.#store.write(encode(this.#encoder!));
  }

  /** Every file can be read on its own, so it starts with the whole picture. */
  #begin(at: number): void {
    this.#start = at;
    this.#encoder = new Encoder(at);
    this.#store.begin(at, Encoder.header(at));
    this.#written.clear();
    for (const s of this.#watcher.sources) {
      if (!s.live) continue;
      this.#store.write(this.#encoder.source(at, s.index, infoOf(s)));
      this.#store.write(this.#change(this.#encoder, s, at));
    }
    for (const incident of this.#watcher.incidents) {
      if (incident.closedAt === null) this.#store.write(this.#encoder.incident(at, incident));
    }
  }

  #change(encoder: Encoder, s: Source, at: number): Uint8Array {
    let before = this.#written.get(s.index);
    if (!before) {
      before = new Uint8Array(512);
      this.#written.set(s.index, before);
    }
    const bytes = encoder.levels(at, s.index, before, s.levels);
    before.set(s.levels);
    return bytes;
  }
}

const infoOf = (s: Source) => ({
  universe: s.universe,
  device: s.device,
  name: s.name,
  address: s.address,
  priority: s.priority,
});
