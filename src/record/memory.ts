/** A recording that is never written to disk: for the browser demo and the tests. */

import type { Segment } from './player.ts';
import type { Store } from './recorder.ts';

class MemorySegment implements Segment {
  readonly start: number;
  final = false;
  #bytes: Uint8Array;
  #length = 0;

  constructor(start: number) {
    this.start = start;
    this.#bytes = new Uint8Array(1 << 16);
  }

  add(bytes: Uint8Array): void {
    if (this.#length + bytes.length > this.#bytes.length) {
      const bigger = new Uint8Array(Math.max(this.#bytes.length * 2, this.#length + bytes.length));
      bigger.set(this.#bytes.subarray(0, this.#length));
      this.#bytes = bigger;
    }
    this.#bytes.set(bytes, this.#length);
    this.#length += bytes.length;
  }

  load(): Uint8Array {
    return this.#bytes.subarray(0, this.#length);
  }
}

export class MemoryStore implements Store {
  readonly segments: MemorySegment[] = [];

  begin(start: number, header: Uint8Array): void {
    this.end();
    this.segments.push(new MemorySegment(start));
    this.write(header);
  }

  write(bytes: Uint8Array): void {
    this.segments.at(-1)!.add(bytes);
  }

  end(): void {
    const last = this.segments.at(-1);
    if (last) last.final = true;
  }
}
