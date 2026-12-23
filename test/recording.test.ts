import assert from 'node:assert/strict';
import { crc32 as nodeCrc32 } from 'node:zlib';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { applyRuns, crc32, Encoder, Reader, type Entry } from '../src/record/format.ts';
import { MemoryStore } from '../src/record/memory.ts';
import { Player, readEvening, type Segment } from '../src/record/player.ts';
import { badEvening, play, type Rig } from '../src/sim/show.ts';
import { Station } from '../src/station.ts';
import type { UniverseKey } from '../src/watch/incident.ts';
import { DOORS, night } from './helpers.ts';

const small: Rig = {
  seed: 5,
  rate: 20,
  senders: [
    { name: 'Desk', address: '10.0.0.10', protocol: 'sacn', universes: [1, 2] },
    { name: 'Media server', address: '10.0.0.30', protocol: 'artnet', universes: [0], look: 9 },
  ],
  troubles: [{ sender: 'Desk', from: 30, to: 36, loses: 1 }],
};

/** Every record in a file, as text, so that two readings can be compared. */
function entries(bytes: Uint8Array): string[] {
  const reader = new Reader(bytes);
  const all: string[] = [];
  for (let e: Entry | null = reader.next(); e; e = reader.next()) {
    all.push(JSON.stringify(e.type === 'levels' ? { ...e, runs: [...e.runs] } : e));
  }
  return all;
}

const fixed = (start: number, bytes: Uint8Array): Segment => ({ start, final: true, load: () => bytes });

test('the checksum is the ordinary CRC-32', async () => {
  await fc.assert(fc.property(fc.uint8Array({ maxLength: 300 }), (b) => assert.equal(crc32(b), nodeCrc32(b))));
});

test('any change of levels survives being written as the difference', async () => {
  const frame = fc.uint8Array({ minLength: 512, maxLength: 512 });
  // Mostly the same, with a few channels changed, is what a fade looks like.
  const pair = fc.oneof(
    fc.tuple(frame, frame),
    fc.tuple(frame, fc.array(fc.tuple(fc.nat(511), fc.nat(255)), { maxLength: 40 })).map(([a, hits]) => {
      const b = a.slice();
      for (const [i, v] of hits) b[i] = v;
      return [a, b] as [Uint8Array, Uint8Array];
    }),
  );
  await fc.assert(
    fc.property(pair, ([before, now]) => {
      const file = Buffer.concat([Encoder.header(1000), new Encoder(1000).levels(1040, 3, before, now)]);
      const e = new Reader(file).next();
      assert.ok(e?.type === 'levels');
      assert.deepEqual([e.at, e.index], [1040, 3]);
      const levels = before.slice();
      applyRuns(levels, e.runs);
      assert.deepEqual(levels, now);
    }),
    { numRuns: 500 },
  );
});

test('going back to any moment gives the levels of that moment', () => {
  // The truth is written down while it happens, at two hundred times nobody chose.
  const store = new MemoryStore();
  const station = new Station(store, { segment: 20_000 });
  const truth: { at: number; key: UniverseKey; levels: Uint8Array[] }[] = [];
  let next = DOORS + 500;
  let seed = 1;
  for (const p of play(small, 0, 120_000)) {
    const now = DOORS + p.at;
    while (next < now) {
      for (const [key, u] of station.watcher.universes) {
        truth.push({ at: next, key, levels: u.sources.map((s) => s.levels.slice()) });
      }
      seed = (seed * 48271) % 2147483647;
      next += 200 + (seed % 800);
    }
    station.receive(p.protocol, p.bytes, p.address, now);
  }
  assert.ok(store.segments.length >= 6, 'the evening spans several files');
  assert.ok(truth.length > 400);

  const check = (order: typeof truth) => {
    const player = new Player(() => store.segments);
    for (const t of order) {
      const found = player.universe(t.key, t.at).map((m) => m.levels);
      assert.deepEqual(found, t.levels, `${t.key} at ${t.at - DOORS}`);
    }
  };
  check(truth);
  check([...truth].reverse());
  check([...truth].sort((a, b) => ((a.at * 7919) % 1009) - ((b.at * 7919) % 1009)));
});

test('one channel over time has a point for every change, across files', () => {
  const store = new MemoryStore();
  const station = new Station(store, { segment: 10_000 });
  const seen: { at: number; level: number }[] = [];
  for (const p of play(small, 0, 30_000)) {
    station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
    const level = station.watcher.sources[0]!.levels[21]!;
    if (p.at >= 4000 && p.at <= 26_000 && seen.at(-1)?.level !== level) seen.push({ at: DOORS + p.at, level });
  }
  const { device } = station.watcher.sources[0]!;
  const found = new Player(() => store.segments).channel('sacn:1', device, 21, DOORS + 4000, DOORS + 26_000);
  assert.deepEqual(found.map((p) => p.level), seen.map((p) => p.level));
  assert.ok(found.length > 50);
});

test('a sender that stops leaves a gap in its channel, and no longer than it was gone', () => {
  const { store, station } = night(small, 1);
  const { device, spans } = station.watcher.sources[0]!;
  const points = new Player(() => store.segments).channel('sacn:1', device, 0, DOORS + 20_000, DOORS + 50_000);
  const gone = points.filter((p) => p.level === null);
  assert.equal(gone.length, 1);
  const back = points[points.indexOf(gone[0]!) + 1]!;
  assert.ok(Math.abs(gone[0]!.at - spans[0]!.to!) <= 1);
  assert.ok(Math.abs(back.at - spans[1]!.from) <= 1);
});

test('a file cut off at any byte gives everything up to there, and never an error', () => {
  const store = new MemoryStore();
  const station = new Station(store);
  for (const p of play({ ...small, rate: 4 }, 29_000, 37_500)) {
    station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
  }
  const whole = store.segments[0]!.load();
  const all = entries(whole);
  assert.ok(all.length > 40, `${all.length} records`);
  let before = 0;
  for (let n = 16; n <= whole.length; n++) {
    const some = entries(whole.slice(0, n));
    assert.ok(some.length >= before && some.length <= all.length);
    if (some.length === before) continue;
    before = some.length;
    assert.deepEqual(some, all.slice(0, some.length));
    readEvening([fixed(DOORS, whole.slice(0, n - 1))]);
  }
  assert.equal(before, all.length);
});

test('one damaged byte costs the records after it, and never gives a wrong one', async () => {
  const store = new MemoryStore();
  const station = new Station(store);
  for (const p of play({ ...small, rate: 5 }, 0, 20_000)) {
    station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
  }
  const whole = store.segments[0]!.load();
  const all = entries(whole);
  await fc.assert(
    fc.property(fc.integer({ min: 16, max: whole.length - 1 }), fc.integer({ min: 1, max: 255 }), (i, flip) => {
      const bad = whole.slice();
      bad[i]! ^= flip;
      const some = entries(bad);
      assert.ok(some.length < all.length);
      assert.deepEqual(some, all.slice(0, some.length));
    }),
    { numRuns: 400 },
  );
});

test('every file can be read without the ones before it', () => {
  const { store, station } = night(small, 6);
  assert.equal(store.segments.length, 2);
  const end = DOORS + 6 * 60_000;
  const alone = new Player(() => [store.segments[1]!]);
  for (const [key, u] of station.watcher.universes) {
    assert.deepEqual(alone.universe(key, end).map((m) => m.levels), u.sources.map((s) => s.levels));
  }
});

test('a silence that starts in one file and ends in the next is still one silence', () => {
  const { incidents, evening } = night({ ...small, troubles: [{ sender: 'Desk', from: 290, to: 312, loses: 1 }] }, 7);
  assert.equal(incidents.length, 2);
  assert.deepEqual(evening.incidents, incidents);
  assert.ok(evening.incidents.every((i) => i.closedAt! - i.openedAt > 21_000));
});

test('what is read back is what was seen', () => {
  const { evening, incidents, station } = night(badEvening, 25);
  assert.deepEqual(evening.incidents, [...incidents].sort((a, b) => a.openedAt - b.openedAt || a.id - b.id));
  assert.equal(evening.from, DOORS);
  assert.deepEqual(evening.activity.map((a) => a.universe), [
    'sacn:1', 'sacn:2', 'sacn:3', 'sacn:4', 'sacn:5', 'sacn:6', 'sacn:10', 'artnet:0', 'artnet:1',
  ]);
  // The gap in the picture is the silence, to within the second between two records.
  const spans = evening.activity[0]!.spans;
  const seen = station.watcher.sources[0]!.spans;
  assert.equal(spans.length, 2);
  assert.ok(Math.abs(spans[0]!.to - seen[0]!.to!) <= 1);
  assert.ok(Math.abs(spans[1]!.from - seen[1]!.from) <= 1);
  assert.equal(evening.devices.find((d) => d.name === 'Spare desk')!.universes.join(), 'sacn:3');
});

test('time during which the recorder was off is in the report as exactly that', () => {
  const first = night(small, 2).store.segments[0]!;
  const store = new MemoryStore();
  const later = new Station(store, { firstId: 100 });
  for (const p of play(small, 300_000, 360_000)) later.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
  const evening = readEvening([first, ...store.segments])!;
  const gap = evening.incidents.find((i) => i.kind === 'gap')!;
  assert.ok(Math.abs(gap.openedAt - (DOORS + 120_000)) <= 1000);
  assert.ok(Math.abs(gap.closedAt! - (DOORS + 300_000)) <= 1000);
});

test('something that is not a recording is refused by name', () => {
  assert.throws(() => new Reader(new Uint8Array(100)), /not a showreport recording/);
  assert.throws(() => new Reader(new Uint8Array(3)), /not a showreport recording/);
});
