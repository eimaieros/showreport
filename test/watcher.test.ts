import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { LevelsPacket, Protocol } from '../src/protocol/packet.ts';
import { badEvening, type Rig } from '../src/sim/show.ts';
import type { Incident } from '../src/watch/incident.ts';
import { sequenceStep, Watcher } from '../src/watch/watcher.ts';
import { at, night } from './helpers.ts';

/** One watcher, and packets by hand. Times are milliseconds from zero. */
class Bench {
  watcher = new Watcher();
  now = 0;
  #sequence = new Map<string, number>();

  send(who: string, options: Partial<LevelsPacket> = {}, level = 10): void {
    const protocol: Protocol = options.protocol ?? 'sacn';
    const universe = options.universe ?? 1;
    const key = `${who}/${universe}`;
    const sequence = options.sequence ?? ((this.#sequence.get(key) ?? -1) + 1) & 0xff;
    if (sequence !== null) this.#sequence.set(key, sequence);
    this.watcher.packet(
      {
        kind: 'levels',
        protocol,
        universe,
        cid: protocol === 'sacn' ? `cid of ${who}` : null,
        name: protocol === 'sacn' ? who : null,
        priority: 100,
        goodbye: false,
        levels: new Uint8Array(512).fill(level),
        ...options,
        sequence,
      },
      `ip of ${who}`,
      this.now,
    );
  }

  /** Runs for `ms`, a packet from each sender every 25 ms. */
  run(ms: number, ...senders: (() => void)[]): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now += 25;
      for (const s of senders) s();
      if (this.now % 250 === 0) this.watcher.tick(this.now);
    }
  }

  get incidents(): Incident[] {
    return this.watcher.incidents;
  }

  only<K extends Incident['kind']>(kind: K): Extract<Incident, { kind: K }> {
    assert.deepEqual(this.incidents.map((i) => i.kind), [kind]);
    return this.incidents[0] as Extract<Incident, { kind: K }>;
  }
}

const healthy: Rig = {
  seed: 3,
  rate: 12,
  senders: [
    { name: 'FOH desk', address: '10.0.0.10', protocol: 'sacn', universes: [1, 2, 3, 4], on: [[0, 3000]], polite: true },
    { name: 'House lights', address: '10.0.0.20', protocol: 'sacn', universes: [10], look: 3 },
    { name: 'Media server', address: '10.0.0.30', protocol: 'artnet', universes: [0, 1], look: 5 },
  ],
  nodes: [{ name: 'Stage left', address: '10.0.0.41', outputs: [0, 1] }],
};

test('an hour in which nothing goes wrong gives an empty report', () => {
  const { incidents, page } = night(healthy, 60);
  assert.deepEqual(incidents, []);
  assert.match(page, /## No problems/);
});

test('a bad evening: one line for each thing that happened, at the time it happened', () => {
  const { said, evening } = night(badEvening, 25);
  assert.deepEqual(said.length, 5, said.join('\n'));
  assert.match(said[0]!, /^FOH desk .* stopped sending sACN universes 1 to 6 for 7\.\d s\. Nothing else was sending/);
  assert.match(said[1]!, /^FOH desk .* and Spare desk .* both sent sACN universe 3 for 48 s, at the same priority/);
  assert.match(said[2]!, /^[4-8]\.\d% of the packets from Media server .* on Art-Net universes 0 and 1 never arrived/);
  assert.match(said[3]!, /^Node Stage left .* stopped answering for 4\d s/);
  assert.match(said[4]!, /^Fire panel .* took over sACN universe 10 for 1 min 25 s/);

  // A quiet look is repeated once a second, so nothing can be known more exactly than that.
  const near = (i: number, minutes: number, seconds: number) => {
    const off = Math.abs(evening.incidents[i]!.openedAt - at(minutes, seconds));
    assert.ok(off <= 1000, `${evening.incidents[i]!.kind} is ${off} ms off`);
  };
  near(0, 4, 12);
  near(6, 9, 40);

  // The look stands still in the middle of the bad Wi-Fi, and the media server
  // hardly sends anything. That is not the end of it, and what comes after is
  // not another one.
  for (const rate of [12, 20, 30]) {
    const same = night({ ...badEvening, rate }, 25).said;
    assert.equal(same.length, 5, `at ${rate} frames a second:\n${same.join('\n')}`);
  }
});

test('silence starts at the last packet and ends at the next one', () => {
  const b = new Bench();
  b.run(10_000, () => b.send('Desk'));
  b.run(4000);
  b.run(1000, () => b.send('Desk'));
  const i = b.only('silent');
  assert.equal(i.openedAt, 10_000);
  assert.equal(i.closedAt, 14_025);
  assert.equal(i.covered, null);
});

test('up to two and a half seconds without a packet is not silence yet', () => {
  const b = new Bench();
  b.run(10_000, () => b.send('Desk'));
  b.run(2250);
  b.run(5000, () => b.send('Desk'));
  assert.deepEqual(b.incidents, []);
});

test('an older Art-Net sender that repeats a look every four seconds is not silent', () => {
  const b = new Bench();
  for (let i = 0; i < 20; i++) {
    b.send('Old desk', { protocol: 'artnet', sequence: null });
    b.run(4000);
  }
  assert.deepEqual(b.incidents, []);
});

test('a sender that says goodbye did not go missing', () => {
  const b = new Bench();
  b.run(20_000, () => b.send('Desk'));
  b.send('Desk', { goodbye: true });
  b.run(60_000);
  assert.deepEqual(b.incidents, []);
  assert.equal(b.watcher.sources[0]!.live, false);
});

test('someone trying a cable for three seconds is not news', () => {
  const b = new Bench();
  b.run(3000, () => b.send('Laptop'));
  b.run(60_000);
  assert.deepEqual(b.incidents, []);
});

test('when the main desk goes and the backup carries on, it says so', () => {
  const b = new Bench();
  const backup = () => b.send('Backup', { priority: 90 });
  b.run(700_000, () => b.send('Desk'), backup);
  b.run(10_000, backup);
  const i = b.only('silent');
  assert.equal(i.source.name, 'Desk');
  assert.equal(i.covered, 'Backup');
});

test('two desks in conflict: who, since when, and how many channels', () => {
  const b = new Bench();
  b.run(10_000, () => b.send('Desk'));
  const other = new Uint8Array(512).fill(10);
  other.fill(200, 0, 24);
  b.run(5000, () => b.send('Desk'), () => b.send('Spare', { levels: other }));
  b.run(5000, () => b.send('Desk'));
  const i = b.only('conflict');
  assert.equal(i.openedAt, 10_025);
  assert.equal(i.closedAt, 15_000);
  assert.deepEqual(i.sources.map((s) => s.name), ['Desk', 'Spare']);
  assert.equal(i.channels, 24);
});

test('a backup desk in step is a note, even when it is a frame behind', () => {
  const b = new Bench();
  let level = 0;
  let before = 0;
  b.run(
    30_000,
    () => {
      before = level;
      level = Math.floor(b.now / 100) % 256;
      b.send('Desk', {}, level);
    },
    () => b.send('Backup', {}, before),
  );
  assert.equal(b.only('conflict').channels, 0);
});

test('a desk handing over to the next one is not a conflict', () => {
  const b = new Bench();
  b.run(20_000, () => b.send('Desk'));
  b.run(500, () => b.send('Desk'), () => b.send('Guest desk'));
  b.send('Desk', { goodbye: true });
  b.run(20_000, () => b.send('Guest desk'));
  assert.deepEqual(b.incidents, []);
});

test('raising a priority is a takeover from that moment, not from when the sender arrived', () => {
  const b = new Bench();
  b.run(5000, () => b.send('Desk', { priority: 100 }));
  b.run(20_000, () => b.send('Desk', { priority: 100 }), () => b.send('Panel', { priority: 50 }));
  assert.deepEqual(b.incidents, [], 'a lower priority that joins changes nothing on stage');
  b.run(10_000, () => b.send('Desk', { priority: 100 }), () => b.send('Panel', { priority: 150 }));
  const i = b.only('takeover');
  assert.ok(Math.abs(i.openedAt - 25_000) <= 250);
  assert.equal(i.source.name, 'Panel');
  assert.equal(i.over.name, 'Desk');
});

test('sequence numbers wrap, each protocol in its own way', () => {
  assert.equal(sequenceStep('sacn', 255, 0), 1);
  assert.equal(sequenceStep('sacn', 254, 1), 3);
  assert.equal(sequenceStep('sacn', 0, 255), -1);
  assert.equal(sequenceStep('artnet', 255, 1), 1);
  assert.equal(sequenceStep('artnet', 254, 2), 3);
  assert.equal(sequenceStep('artnet', 1, 255), -1);
  assert.equal(sequenceStep('sacn', 7, 7), 0);
});

test('a packet that comes late or twice does not move the lights back', () => {
  const b = new Bench();
  b.send('Desk', { sequence: 10 }, 100);
  b.now += 25;
  b.send('Desk', { sequence: 12 }, 120);
  b.send('Desk', { sequence: 11 }, 110);
  b.send('Desk', { sequence: 12 }, 1);
  assert.equal(b.watcher.sources[0]!.levels[0], 120);
  // Twenty or more back is a desk that restarted, and starts counting again.
  b.now += 25;
  b.send('Desk', { sequence: 240 }, 50);
  assert.equal(b.watcher.sources[0]!.levels[0], 50);
});

test('counts every packet that did not arrive', async () => {
  await fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 400, maxLength: 900 }), (rolls) => {
      const b = new Bench();
      let dropped = 0;
      let run = 0;
      let last = 0;
      rolls.forEach((roll, i) => {
        b.now += 25;
        // Never more than ten in a row: at that point it is a cut, not loss.
        const drop = roll < 8 && run < 10 && i > 0 && i < rolls.length - 1;
        run = drop ? run + 1 : 0;
        if (drop) dropped++;
        else {
          b.send('Desk', { sequence: i & 0xff });
          last = i;
        }
        if (b.now % 250 === 0) b.watcher.tick(b.now);
      });
      assert.equal(last, rolls.length - 1);
      assert.equal(b.watcher.sources[0]!.lost, dropped);
    }),
    { numRuns: 60 },
  );
});

test('what gets lost on any network is not worth waking anyone for', () => {
  const losing = (every: number, frame: number) => {
    const b = new Bench();
    let n = 0;
    b.run(120_000, () => {
      if (b.now % frame === 0 && ++n % every !== 0) b.send('Desk', { sequence: n & 0xff });
    });
    return b.incidents.map((i) => i.kind);
  };
  assert.deepEqual(losing(1000, 25), [], 'one in a thousand');
  assert.deepEqual(losing(130, 25), [], 'three in ten seconds, which is still under one percent');
  assert.deepEqual(losing(12, 1000), [], 'one from a sender that sends one a second, which is over it');
  assert.deepEqual(losing(50, 25), ['loss'], 'two in a hundred');
});

test('something else on the lighting port is one note with a count, however much it sends', () => {
  const b = new Bench();
  for (let i = 0; i < 500; i++) {
    b.now += 100;
    b.watcher.packet({ kind: 'malformed', protocol: 'sacn', why: 'too short to be sACN' }, '10.0.0.77', b.now);
  }
  assert.equal(b.only('garbage').count, 500);
});

test('a device inventing a new sender with every packet cannot fill the memory', () => {
  const b = new Bench();
  for (let i = 0; i < 20_000; i++) {
    b.now += 1;
    b.send(`Fake ${i}`, { universe: 1 + (i % 60_000), sequence: 0 });
    const address = `10.1.${i >> 8}.${i & 255}`;
    b.watcher.packet({ kind: 'malformed', protocol: 'sacn', why: 'x' }, address, b.now);
    b.watcher.packet({ kind: 'node', address, bindIndex: 1, shortName: 'Fake', longName: '', mac: '', outputs: [] }, address, b.now);
  }
  assert.ok(b.watcher.sources.length <= 5000);
  assert.ok(b.watcher.universes.size <= 5000);
  assert.ok(b.watcher.nodes.size <= 1000);
  assert.ok(b.incidents.length <= 50);
});

test('a cut of any length, at any time, is found where it was', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 20, max: 100 }), fc.integer({ min: 5, max: 90 }), fc.nat(1000), (from, length, seed) => {
      const { incidents } = night(
        {
          seed,
          rate: 10,
          senders: [{ name: 'Desk', address: '10.0.0.10', protocol: 'sacn', universes: [1] }],
          troubles: [{ sender: 'Desk', from, to: from + length, loses: 1 }],
        },
        4,
      );
      assert.equal(incidents.length, 1);
      const i = incidents[0]!;
      assert.equal(i.kind, 'silent');
      // The last packet before the cut can be a second old, and so can the first one after it.
      assert.ok(at(0, from) - i.openedAt >= 0 && at(0, from) - i.openedAt <= 1000);
      assert.ok(i.closedAt! - at(0, from + length) >= 0 && i.closedAt! - at(0, from + length) <= 1000);
    }),
    { numRuns: 25 },
  );
});
