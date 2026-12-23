/** The thinking behind the page, without the page. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { packFrame, unpackFrame, type Frame } from '../src/feed.ts';
import { answerOn, askOn } from '../src/threads.ts';
import type { UniverseKey } from '../src/watch/incident.ts';
import { latest } from '../web/src/latest.ts';
import { disagreements, telling } from '../web/src/look.ts';
import { readPlace, writePlace } from '../web/src/place.ts';
import { rowHeight, ticks } from '../web/src/scale.ts';

const universe = fc
  .tuple(fc.constantFrom('sacn', 'artnet'), fc.integer({ min: 0, max: 63999 }))
  .map(([p, u]) => `${p}:${u}` as UniverseKey);

function frame(...levels: Record<number, number>[]): Frame {
  const sources = levels.map((some, i) => ({
    device: String(i),
    name: `Desk ${i}`,
    address: '10.0.0.1',
    priority: 100,
    live: true,
    levels: Uint8Array.from({ length: 512 }, (_, c) => some[c + 1] ?? 0),
  }));
  return { universe: 'sacn:1', at: 5, sources };
}

test('where somebody is looking survives being an address', async () => {
  const place = fc.record(
    {
      at: fc.option(fc.integer({ min: 1, max: 4e12 })),
      universe: fc.option(universe),
      channel: fc.option(fc.integer({ min: 1, max: 512 })),
    },
    { noNullPrototype: true },
  );
  await fc.assert(fc.property(place, (p) => assert.deepEqual(readPlace(writePlace(p)), p)));
});

test('an address somebody made up is no place at all', () => {
  const nowhere = { at: null, universe: null, channel: null };
  for (const hash of ['', '#', '#at=x&on=dmx:1&channel=513', '#on=sacn:-1&at=-5&channel=0', '#%%%', '#on=<b>&channel=1.5']) {
    assert.deepEqual(readPlace(hash), nowhere, hash);
  }
});

test('a frame survives the trip to a screen', () => {
  const sent = frame({ 1: 255 }, { 512: 7 });
  assert.deepEqual(unpackFrame(packFrame(sent)), sent);
  assert.deepEqual(unpackFrame(packFrame(frame())), frame());
});

test('while one question is out, only the last of the others is asked', async () => {
  const asked: number[] = [];
  const seen: number[] = [];
  const answers: (() => void)[] = [];
  const ask = latest(
    (q: number) => {
      asked.push(q);
      return new Promise<number>((resolve) => answers.push(() => resolve(q)));
    },
    (a) => seen.push(a),
  );
  for (let i = 1; i <= 10; i++) ask(i);
  answers.shift()!();
  await new Promise(setImmediate);
  answers.shift()!();
  await new Promise(setImmediate);
  assert.deepEqual(asked, [1, 10]);
  assert.deepEqual(seen, [1, 10]);
});

test('an answer that fails doesn’t stop the next one', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const seen: number[] = [];
  const ask = latest(async (q: number) => (q === 1 ? Promise.reject(new Error('gone')) : q), (a: number) => seen.push(a));
  ask(1);
  await new Promise(setImmediate);
  ask(2);
  await new Promise(setImmediate);
  assert.deepEqual(seen, [2]);
});

test('the other thread answers the question it was asked, and passes on what went wrong', async () => {
  const { port1, port2 } = new MessageChannel();
  const answers = {
    async slow(n: number) {
      await new Promise((done) => setTimeout(done, 20 - n));
      return n;
    },
    async broken() {
      throw new Error('the file is gone');
    },
  };
  answerOn(port2, answers);
  const ask = askOn<typeof answers>(port1);
  assert.deepEqual(await Promise.all([1, 2, 3].map((n) => ask('slow', n))), [1, 2, 3]);
  await assert.rejects(ask('broken'), /the file is gone/);
  port1.close();
});

test('it looks where the senders disagree most, or else at the brightest light', () => {
  assert.equal(telling(frame({ 5: 100, 9: 200 })), 9);
  assert.equal(telling(frame({ 5: 100, 9: 200 }, { 5: 20, 9: 190 })), 5);
  const differ = disagreements(frame({ 5: 100, 9: 200 }, { 5: 100, 9: 190 }));
  assert.deepEqual(differ.flatMap((d, i) => (d ? [i + 1] : [])), [9]);
});

test('the times under a strip are round, inside it, and have room', async () => {
  const H = 3600_000;
  await fc.assert(
    fc.property(
      fc.integer({ min: 1.7e12, max: 1.9e12 }),
      fc.integer({ min: 20_000, max: 72 * H }),
      fc.integer({ min: 200, max: 2000 }),
      fc.constantFrom(-5 * H, 0, H, 5.5 * H),
      (from, length, width, offset) => {
        const { step, at } = ticks(from, from + length, width, 64, offset);
        for (const t of at) {
          assert.ok(t >= from && t <= from + length);
          assert.equal((t + offset) % step, 0);
        }
        if (at.length > 1) assert.ok((step / length) * width >= 64);
      },
    ),
  );
});

test('rows shrink so that an evening fits, until they can’t', () => {
  assert.equal(rowHeight(9, 300, 20), 20);
  assert.equal(rowHeight(30, 300, 20), 10);
  assert.equal(rowHeight(500, 300, 20), 4);
});
