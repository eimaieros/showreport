import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { DiskStore, readFolder } from '../src/record/disk.ts';
import { eveningAt, lastEvening } from '../src/record/past.ts';
import { MemoryStore } from '../src/record/memory.ts';
import { Player, readEvening } from '../src/record/player.ts';
import { lines } from '../src/report.ts';
import { play, type Rig } from '../src/sim/show.ts';
import { Station } from '../src/station.ts';
import { DOORS } from './helpers.ts';

const rig: Rig = {
  seed: 2,
  rate: 10,
  senders: [{ name: 'Desk', address: '10.0.0.10', protocol: 'sacn', universes: [1, 2, 3] }],
  troubles: [{ sender: 'Desk', from: 70, to: 80, loses: 1 }],
};
const roomy = { keep: 1e12, most: 1e12 };

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showreport-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Records `seconds` of the rig in files of half a minute. */
function record(store: DiskStore, seconds: number, start = DOORS): Station {
  const station = new Station(store, { segment: 30_000 });
  for (const p of play(rig, 0, seconds * 1000)) station.receive(p.protocol, p.bytes, p.address, start + p.at);
  return station;
}

test('finished files are compressed, and read the same', async (t) => {
  const dir = folder(t);
  const store = new DiskStore(dir, roomy);
  const station = record(store, 100);
  store.flush();
  const plain = readEvening(store.segments)!;
  assert.equal(plain.incidents.length, 3);

  station.recorder.close();
  await store.settled();
  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 4);
  assert.ok(names.every((n) => n.endsWith('.srec.gz')), names.join());
  assert.equal(names[0], '20261223T193000.000Z.srec.gz');
  assert.deepEqual(readEvening(readFolder(dir)), plain);
});

test('the file being written can be read while it is written', (t) => {
  const store = new DiskStore(folder(t), roomy);
  const station = record(store, 20);
  store.flush();
  const now = DOORS + 20_000;
  const player = new Player(() => store.segments);
  assert.deepEqual(player.universe('sacn:1', now)[0]!.levels, station.watcher.sources[0]!.levels);
  for (const p of play(rig, 20_000, 25_000)) station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
  store.flush();
  assert.deepEqual(player.universe('sacn:1', DOORS + 25_000)[0]!.levels, station.watcher.sources[0]!.levels);
  station.recorder.close();
  return store.settled();
});

test('a new file can be read from the moment it is there', (t) => {
  const dir = folder(t);
  const store = new DiskStore(dir, roomy);
  const station = record(store, 1);
  assert.equal(new Player(() => readFolder(dir)).universe('sacn:1', DOORS + 1000).length, 0);
  // Between opening a file and writing its first bytes there is a moment too.
  fs.writeFileSync(path.join(dir, '20261223T200000.000Z.srec'), '');
  assert.equal(readFolder(dir).length, 1);
  station.recorder.close();
  return store.settled();
});

test('whatever a crash leaves behind is put right at the next start', async (t) => {
  const dir = folder(t);
  const first = new DiskStore(dir, roomy);
  const station = record(first, 100);
  station.recorder.close();
  await first.settled();
  const before = readEvening(readFolder(dir))!;
  const [a, b, c] = fs.readdirSync(dir).sort().map((n) => path.join(dir, n));

  // It stopped while compressing the first file, between the rename and the
  // delete of the second, and in the middle of writing a record in the last.
  const unpack = (file: string) => {
    const segment = readFolder(dir).find((s) => s.file === file)!;
    fs.writeFileSync(file.replace('.gz', ''), segment.load());
  };
  unpack(a!);
  fs.writeFileSync(`${a}.half`, 'only the beg');
  fs.rmSync(a!);
  unpack(b!);
  unpack(c!);
  fs.rmSync(c!);
  fs.appendFileSync(c!.replace('.gz', ''), Buffer.from([40, 0, 0, 0, 1, 2, 3]));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours');

  const again = new DiskStore(dir, roomy);
  assert.deepEqual(readEvening(again.segments), before);
  await again.settled();
  const names = fs.readdirSync(dir).sort();
  assert.equal(names.filter((n) => n.endsWith('.srec.gz')).length, 4);
  assert.deepEqual(names.filter((n) => !n.endsWith('.srec.gz')), ['notes.txt']);
});

test('keeps to the space and the time it was given, oldest first', async (t) => {
  const dir = folder(t);
  const store = new DiskStore(dir, { keep: 100_000, most: 1e12 });
  record(store, 300).recorder.close();
  await store.settled();
  const starts = readFolder(dir).map((s) => (s.start - DOORS) / 1000);
  assert.equal(starts.at(-1), 270);
  assert.ok(starts[0]! >= 160 && starts[0]! <= 180, `the oldest starts at ${starts[0]} s`);

  const small = folder(t);
  const tight = new DiskStore(small, { keep: 1e12, most: 200_000 });
  record(tight, 300).recorder.close();
  await tight.settled();
  assert.ok(readFolder(small).length < 10);
  assert.ok(tight.bytes < 400_000);
});

/** Records a minute on a disk that is full from one second to another, and in memory beside it. */
function intoFullDisk(t: TestContext, from: number, to: number): { dir: string; done: Promise<void>; healthy: Player } {
  const dir = folder(t);
  const store = new DiskStore(dir, roomy);
  const station = new Station(store, { segment: 30_000 });
  const memory = new MemoryStore();
  const beside = new Station(memory);
  const write = fs.writeSync;
  let at = 0;
  let taken = false;
  store.onError = (error) => void station.watcher.unwritten(error.message, DOORS + at);
  const disk = t.mock.method(fs, 'writeSync', (fd: number, bytes: Uint8Array, start: number) => {
    if (at < from * 1000 || at >= to * 1000) return write(fd, bytes, start);
    // The last bit of room takes a bit of what is offered, and that is no error.
    if (!taken && bytes.length - start > 5) {
      taken = true;
      return write(fd, bytes, start, 5);
    }
    throw new Error('no space left on device');
  });
  let flushed = 0;
  for (const p of play(rig, 0, 60_000)) {
    at = p.at;
    station.receive(p.protocol, p.bytes, p.address, DOORS + at);
    beside.receive(p.protocol, p.bytes, p.address, DOORS + at);
    if (at - flushed < 250) continue;
    flushed = at;
    store.flush();
  }
  station.recorder.close();
  disk.mock.restore();
  return { dir, done: store.settled(), healthy: new Player(() => memory.segments) };
}

const levelsAt = (player: Player, seconds: number) =>
  player.universe('sacn:1', DOORS + seconds * 1000).map((s) => Buffer.from(s.levels).toString('hex'));

test('when there is room again on a full disk nothing is missing, and the report says it was full', async (t) => {
  const { dir, done, healthy } = intoFullDisk(t, 8, 20);
  await done;
  const again = new Player(() => readFolder(dir));
  for (let s = 1; s < 60; s++) assert.deepEqual(levelsAt(again, s), levelsAt(healthy, s), `at ${s} s`);
  const evening = readEvening(readFolder(dir))!;
  assert.deepEqual(evening.incidents.map((i) => i.kind), ['unwritten']);
  assert.match(lines(evening)[0]!.text, /^The recording could not be written to the disk for 12 s: no space left on device\.$/);
});

test('a file that ends on a full disk costs its own end, and not the file after it', async (t) => {
  const { dir, done, healthy } = intoFullDisk(t, 25, 35);
  await done;
  const again = new Player(() => readFolder(dir));
  for (let s = 1; s < 60; s++) {
    if (s < 25 || s > 30) assert.deepEqual(levelsAt(again, s), levelsAt(healthy, s), `at ${s} s`);
  }
});

test('last night is not part of this evening', async (t) => {
  const dir = folder(t);
  for (const start of [DOORS - 24 * 3600_000, DOORS, DOORS + 60_000]) {
    const store = new DiskStore(dir, roomy);
    record(store, 40, start).recorder.close();
    await store.settled();
  }
  assert.equal(readFolder(dir).length, 6);
  const tonight = [0, 30_000, 60_000, 90_000].map((x) => DOORS + x);
  const starts = (at: number) => eveningAt(readFolder(dir), at).map((s) => s.start);
  assert.deepEqual(lastEvening(readFolder(dir)).map((s) => s.start), tonight);
  assert.deepEqual(starts(DOORS + 3600_000), tonight);
  assert.deepEqual(starts(DOORS + 60_000), tonight.slice(0, 2), 'only what came before');
  assert.deepEqual(starts(DOORS + 12 * 3600_000), [], 'the next morning');
});

test('a renamed recording is still a recording, and other files are left alone', (t) => {
  const dir = folder(t);
  const store = new DiskStore(dir, roomy);
  record(store, 5);
  store.flush();
  const [name] = fs.readdirSync(dir);
  const bytes = fs.readFileSync(path.join(dir, name!));
  const other = folder(t);
  fs.writeFileSync(path.join(other, 'the night it broke.srec'), bytes);
  fs.writeFileSync(path.join(other, 'packed.srec.gz'), gzipSync(new Uint8Array(100)));
  const found = readFolder(other);
  assert.deepEqual(found.map((s) => s.start), [DOORS]);
  store.end();
  return store.settled();
});
