/**
 * Keeps the recording in a folder.
 *
 * The file being written is plain, so that whatever reached the disk can be
 * read. Once it is finished it is compressed next to itself and only then
 * replaced, so there is no moment at which the five minutes exist in neither.
 */

import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzip } from 'node:zlib';
import { readStart } from './format.ts';
import type { Segment } from './player.ts';
import type { Store } from './recorder.ts';

const compress = promisify(gzip);

/** Handed to the operating system this often. It survives the program crashing. */
const FLUSH = 250;
/** Forced onto the disk this often. It survives the power going. */
const SYNC = 2000;

const RAW = '.srec';
const PACKED = '.srec.gz';

class DiskSegment implements Segment {
  readonly start: number;
  final: boolean;
  file: string;
  size: number;
  #read: Uint8Array | null = null;

  constructor(file: string, start: number, final: boolean, size: number) {
    this.file = file;
    this.start = start;
    this.final = final;
    this.size = size;
  }

  load(): Uint8Array {
    if (!this.file.endsWith(PACKED)) {
      try {
        return this.#growing();
      } catch (error) {
        // Compressed since the last look at the folder.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        this.file += '.gz';
      }
    }
    this.#read = null;
    return gunzipSync(fs.readFileSync(this.file));
  }

  /** What was read before is still the same, so only the end of the file is new. */
  #growing(): Uint8Array {
    const fd = fs.openSync(this.file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const had = this.#read?.length ?? 0;
      if (size > had) {
        const room = this.#read && size <= this.#read.buffer.byteLength ? this.#read.buffer : new ArrayBuffer(Math.ceil(size * 1.25));
        const bytes = new Uint8Array(room, 0, size);
        if (this.#read && room !== this.#read.buffer) bytes.set(this.#read);
        const got = fs.readSync(fd, bytes, had, size - had, had);
        this.#read = bytes.subarray(0, had + got);
      }
    } finally {
      fs.closeSync(fd);
    }
    return this.#read ?? new Uint8Array(0);
  }
}

export interface DiskOptions {
  /** Files older than this are deleted. */
  keep: number;
  /** The most bytes to keep. The oldest files go first. */
  most: number;
}

export class DiskStore implements Store {
  readonly dir: string;
  readonly segments: DiskSegment[] = [];
  #options: DiskOptions;
  #fd: number | null = null;
  #waiting: Uint8Array[] = [];
  #flush: NodeJS.Timeout | null = null;
  #sync: NodeJS.Timeout | null = null;
  #dirty = false;
  #packing: Promise<void> = Promise.resolve();
  /** Called when the disk refuses. A recorder that stops writing must not do it quietly. */
  onError: (error: Error) => void = () => {};

  constructor(dir: string, options: DiskOptions) {
    this.dir = dir;
    this.#options = options;
    fs.mkdirSync(dir, { recursive: true });
    cleanUp(dir);
    this.segments.push(...readFolder(dir));
    // Left over from a crash: plain files that never got compressed.
    for (const s of this.segments) if (s.file.endsWith(RAW)) this.#pack(s);
  }

  get bytes(): number {
    return this.segments.reduce((sum, s) => sum + s.size, 0);
  }

  begin(start: number, header: Uint8Array): void {
    this.end();
    const file = path.join(this.dir, nameOf(start) + RAW);
    try {
      this.#fd = fs.openSync(file, 'wx');
    } catch (error) {
      this.onError(error as Error);
      return;
    }
    this.segments.push(new DiskSegment(file, start, false, 0));
    this.write(header);
    this.#flush = setInterval(() => this.flush(), FLUSH);
    this.#sync = setInterval(() => {
      if (!this.#dirty || this.#fd === null) return;
      this.#dirty = false;
      fs.fsync(this.#fd, (error) => {
        // A file that was closed meanwhile was synced as it closed.
        if (error && error.code !== 'EBADF') this.onError(error);
      });
    }, SYNC);
    this.#tidy(start);
  }

  write(bytes: Uint8Array): void {
    if (this.#fd !== null) this.#waiting.push(bytes);
  }

  flush(): void {
    if (this.#fd === null || this.#waiting.length === 0) return;
    const bytes = Buffer.concat(this.#waiting);
    this.#waiting = [];
    try {
      fs.writeSync(this.#fd, bytes);
      this.segments.at(-1)!.size += bytes.length;
      this.#dirty = true;
    } catch (error) {
      this.onError(error as Error);
    }
  }

  end(): void {
    if (this.#fd === null) return;
    this.flush();
    clearInterval(this.#flush!);
    clearInterval(this.#sync!);
    try {
      fs.fsyncSync(this.#fd);
    } catch (error) {
      this.onError(error as Error);
    }
    fs.closeSync(this.#fd);
    this.#fd = null;
    const done = this.segments.at(-1)!;
    done.final = true;
    this.#pack(done);
  }

  /** Resolves when everything that is finished has been compressed. */
  settled(): Promise<void> {
    return this.#packing;
  }

  #pack(segment: DiskSegment): void {
    this.#packing = this.#packing.then(async () => {
      const raw = segment.file;
      const packed = raw.slice(0, -RAW.length) + PACKED;
      try {
        const bytes = await compress(await fs.promises.readFile(raw), { level: 6 });
        const half = `${packed}.half`;
        const file = await fs.promises.open(half, 'w');
        await file.writeFile(bytes);
        await file.sync();
        await file.close();
        await fs.promises.rename(half, packed);
        segment.file = packed;
        segment.size = bytes.length;
        await fs.promises.rm(raw);
      } catch (error) {
        // Tidied away while it waited. Nothing left to compress.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.onError(error as Error);
      }
    });
  }

  #tidy(now: number): void {
    let total = this.bytes;
    while (this.segments.length > 1) {
      const oldest = this.segments[0]!;
      const tooOld = now - oldest.start > this.#options.keep;
      if (!tooOld && total <= this.#options.most) break;
      total -= oldest.size;
      this.segments.shift();
      fs.rmSync(oldest.file, { force: true });
    }
  }
}

/** What a crash in the middle of compressing leaves behind. */
function cleanUp(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    // The plain file is still there.
    if (name.endsWith(`${PACKED}.half`)) fs.rmSync(file);
    // Compressed, but not yet deleted.
    if (name.endsWith(RAW) && fs.existsSync(`${file}.gz`)) fs.rmSync(file);
  }
}

/**
 * The recordings in a folder, oldest first. Files that aren't recordings are
 * passed over. Changes nothing, because the recorder may be at work in it.
 */
export function readFolder(dir: string): DiskSegment[] {
  const found = new Map<number, DiskSegment>();
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(RAW) && !name.endsWith(PACKED)) continue;
    const file = path.join(dir, name);
    const start = startOf(file);
    // Sorted, so when there are both, the plain one comes first and that will do.
    if (start === null || found.has(start)) continue;
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
    if (size !== undefined) found.set(start, new DiskSegment(file, start, name.endsWith(PACKED), size));
  }
  const segments = [...found.values()].sort((a, b) => a.start - b.start);
  // Only the last one can still be growing.
  for (const s of segments.slice(0, -1)) s.final = true;
  return segments;
}

const nameOf = (start: number) => new Date(start).toISOString().replaceAll(/[-:]/g, '');

/** The name says it, which saves unpacking a day of files. A renamed file is opened. */
function startOf(file: string): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d\.\d{3}Z)\.srec/.exec(path.basename(file));
  if (m) return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`);
  try {
    const bytes = fs.readFileSync(file);
    return readStart(file.endsWith(PACKED) ? gunzipSync(bytes) : bytes);
  } catch {
    return null;
  }
}

/** If the recorder was off for longer than this, it was another evening. */
const NIGHT = 4 * 3600_000;

/** The files of the evening that was going on at `at`, up to then. */
export function eveningAt<S extends Segment>(segments: readonly S[], at: number): S[] {
  const earlier = segments.filter((s) => s.start < at);
  let first = earlier.length;
  let next = at;
  while (first > 0 && next - earlier[first - 1]!.start < NIGHT) next = earlier[--first]!.start;
  return earlier.slice(first);
}

/** The files of the last evening there was, whenever that may have been. */
export function lastEvening<S extends Segment>(segments: readonly S[]): S[] {
  const last = segments.at(-1);
  return last ? eveningAt(segments, last.start + 1) : [];
}
