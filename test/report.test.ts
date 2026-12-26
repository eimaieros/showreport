import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { join, live } from '../src/evening.ts';
import { MemoryStore } from '../src/record/memory.ts';
import { readEvening } from '../src/record/player.ts';
import { clock, duration, lines, report, universesInWords } from '../src/report.ts';
import { badEvening, play, type Rig } from '../src/sim/show.ts';
import { Station } from '../src/station.ts';
import type { Incident, UniverseKey } from '../src/watch/incident.ts';
import { at, DOORS, night } from './helpers.ts';

const minutes = (m: number) => m * 60;

/** Three things on stage. At minute twenty people start to switch them off, one the way it should be done. */
const getOut: Rig = {
  seed: 4,
  rate: 10,
  senders: [
    { name: 'FOH desk', address: '10.0.0.10', protocol: 'sacn', universes: [1, 2], on: [[0, minutes(20)]] },
    { name: 'House lights', address: '10.0.0.20', protocol: 'sacn', universes: [10], on: [[0, minutes(22)]], polite: true },
    { name: 'Media server', address: '10.0.0.30', protocol: 'artnet', universes: [0], on: [[0, minutes(23)]] },
  ],
  nodes: [
    { name: 'Stage left', address: '10.0.0.41', outputs: [0], on: [[0, minutes(21)]] },
    { name: 'Media server', address: '10.0.0.30', outputs: [], on: [[0, minutes(23)]] },
  ],
};

test('the end of an ordinary evening is not a list of disasters', () => {
  const { page, said } = night(getOut, 40);
  assert.equal(said.length, 1);
  assert.equal(
    said[0],
    'The evening ended: FOH desk, node Stage left and Media server stopped within 3 min, and nothing has been sent since.',
  );
  assert.match(page, /## No problems/);
  assert.match(page, /\*\*19:49:59\*\* The evening ended/);
});

test('until ten minutes later it could still be a disaster, and is one', () => {
  const { said, evening } = night(getOut, 30);
  assert.equal(said.length, 3);
  assert.match(said[0]!, /^FOH desk .* has not come back\. Nothing else was sending/);
  // The same recording, opened the next morning.
  assert.equal(lines(evening, at(12 * 60)).length, 1);
});

test('a desk that goes while the rest carries on is never the end of the evening', () => {
  const showGoesOn = { ...getOut, senders: getOut.senders.map((s, i) => (i === 2 ? { ...s, on: undefined } : s)) } as Rig;
  assert.match(night(showGoesOn, 60).said[0]!, /^FOH desk .* has not come back/);
  // Nor when somebody closed the recorder five minutes later, and asks in the morning.
  assert.match(lines(night(showGoesOn, 25).evening, at(12 * 60))[0]!.text, /^FOH desk .* has not come back/);
});

test('two runs of the recorder are one evening, with the time in between in it', () => {
  const store = new MemoryStore();
  const runs = [
    [0, 300],
    [420, 900],
  ].map(([from, to], n) => {
    const station = new Station(store, { firstId: n * 1000 + 1 });
    for (const p of play({ ...badEvening, rate: 10 }, from! * 1000, to! * 1000)) {
      station.receive(p.protocol, p.bytes, p.address, DOORS + p.at);
    }
    station.pass(DOORS + to! * 1000);
    station.recorder.close();
    return live(station.watcher, DOORS + from! * 1000, DOORS + to! * 1000);
  });
  const joined = join(runs[0]!, runs[1]!);
  const text = lines(joined).map((l) => l.text);
  assert.match(text[0]!, /^FOH desk .* stopped sending sACN universes 1 to 6/);
  assert.match(text[1]!, /^The recorder was off for 2 min\. Nothing is known about this time\.$/);
  assert.match(text[2]!, /both sent sACN universe 3/);
  assert.equal(joined.devices.filter((d) => d.name === 'FOH desk').length, 1);

  // What was put together from memory and what is read from the files say the same.
  assert.deepEqual(lines(readEvening(store.segments)!).map((l) => l.text), text);
});

test('three days with a bad cable are a line for every time, and there is no waiting for them', () => {
  const minutes = 72 * 60;
  const source = { device: 'desk', name: 'FOH desk', address: '10.0.0.10', priority: 100 };
  const incidents: Incident[] = [];
  for (let m = 0; m < minutes; m += 2) {
    for (let u = 1; u <= 32; u++) {
      const when = { id: incidents.length + 1, openedAt: at(m) + u, closedAt: at(m, 9) + u };
      incidents.push({ ...when, kind: 'loss', universe: `sacn:${u}`, source, lost: 9, received: 400 });
    }
  }
  const spans = [{ from: at(0), to: at(minutes) }];
  const evening = { ...spans[0]!, incidents, devices: [], activity: [{ universe: 'sacn:1' as UniverseKey, spans }] };
  const started = performance.now();
  const all = lines(evening);
  // Comparing each of the 69,120 with all the others takes half a minute.
  assert.ok(performance.now() - started < 5000);
  assert.equal(all.length, minutes / 2);
  assert.ok(all.every((l) => l.text.includes('on sACN universes 1 to 32 never arrived, for 9.0 s')));
});

test('universes in words name every universe and no other', async () => {
  const key = fc.tuple(fc.constantFrom('sacn', 'artnet'), fc.integer({ min: 0, max: 40 }));
  await fc.assert(
    fc.property(fc.array(key, { minLength: 1, maxLength: 60 }), (parts) => {
      const keys = parts.map(([p, u]) => `${p}:${u}` as UniverseKey);
      const words = universesInWords(keys);
      const named = new Set<string>();
      for (const [, protocol, numbers] of words.matchAll(/(sACN|Art-Net) universes? ((?:\d+(?: to |, | and )?)+)/g)) {
        for (const [, a, b] of numbers!.matchAll(/(\d+)(?: to (\d+))?/g)) {
          for (let u = Number(a); u <= Number(b ?? a); u++) named.add(`${protocol === 'sACN' ? 'sacn' : 'artnet'}:${u}`);
        }
      }
      assert.deepEqual([...named].sort(), [...new Set(keys)].sort(), words);
    }),
  );
});

test('lengths of time, the way people say them', () => {
  const said = [1, 1400, 9940, 9960, 48_300, 59_600, 60_000, 130_000, 3_599_600, 3_900_000].map(duration);
  assert.deepEqual(said, ['0.1 s', '1.4 s', '9.9 s', '10 s', '48 s', '1 min', '1 min', '2 min 10 s', '1 h 00 min', '1 h 05 min']);
});

test('the report is written in the time zone of whoever reads it', () => {
  const { evening } = night(getOut, 1);
  assert.match(report(evening, clock('UTC')), /19:30:00 to 19:31:00/);
  assert.match(report(evening, clock('Europe/Amsterdam')), /20:30:00 to 20:31:00/);
});

test('before anything has been heard there is nothing to say, and it says that', () => {
  const page = report(live(new Station(new MemoryStore()).watcher, DOORS, DOORS + 5000), clock('UTC'));
  assert.match(page, /0 universes, 0 senders/);
  assert.match(page, /## No problems/);
});
