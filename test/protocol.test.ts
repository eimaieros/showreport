import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { buildDmx, buildPoll, buildPollReply, parseArtnet } from '../src/protocol/artnet.ts';
import type { LevelsPacket } from '../src/protocol/packet.ts';
import { buildDiscovery, buildSacn, groupFor, parseSacn } from '../src/protocol/sacn.ts';

// Built by two Python libraries. See fixtures/make.py.
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/packets.json', import.meta.url), 'utf8'));
const bytes = (name: string) => new Uint8Array(Buffer.from(fixtures[name], 'hex'));
const LEVELS = Uint8Array.from({ length: 512 }, (_, i) => (i * 7) % 256);
const CID = '0102030405060708090a0b0c0d0e0f10';

test('reads an sACN packet that another library built', () => {
  const p = parseSacn(bytes('sacn_data')) as LevelsPacket;
  assert.equal(p.kind, 'levels');
  assert.equal(p.universe, 300);
  assert.equal(p.priority, 120);
  assert.equal(p.sequence, 41);
  assert.equal(p.name, 'FOH desk');
  assert.equal(p.cid, CID);
  assert.equal(p.goodbye, false);
  assert.deepEqual([...p.levels], [...LEVELS]);
});

test('knows a goodbye when it sees one', () => {
  assert.equal((parseSacn(bytes('sacn_goodbye')) as LevelsPacket).goodbye, true);
});

test('leaves preview data alone: it is for a screen, not for the stage', () => {
  assert.deepEqual(parseSacn(bytes('sacn_preview')), { kind: 'other', what: 'sACN preview data' });
});

test('reads the list of universes a sender announces', () => {
  const p = parseSacn(bytes('sacn_discovery'));
  assert.ok(p.kind === 'discovery');
  assert.deepEqual(p.universes, [1, 2, 300]);
  assert.equal(p.name, 'FOH desk');
});

test('reads an Art-Net packet that another library built', () => {
  const p = parseArtnet(bytes('artnet_dmx')) as LevelsPacket;
  assert.equal(p.kind, 'levels');
  assert.equal(p.universe, 0x123);
  assert.equal(p.sequence, null, 'a sequence of 0 means the sender is not counting');
  assert.deepEqual([...p.levels], [...LEVELS]);
});

test('builds the same bytes as the other library', () => {
  const ours = buildSacn({ cid: CID, name: 'FOH desk', universe: 300, sequence: 41, levels: LEVELS, priority: 120 });
  assert.equal(Buffer.from(ours).toString('hex'), fixtures.sacn_data);
  const list = buildDiscovery({ cid: CID, name: 'FOH desk', universes: [1, 2, 300] });
  assert.equal(Buffer.from(list).toString('hex'), fixtures.sacn_discovery);
});

test('reads a node that answers a poll', () => {
  // Laid out by hand from the ArtPollReply table: net 1, sub-net 2, two outputs and an input.
  const b = new Uint8Array(239);
  b.set(Buffer.from('Art-Net\0'), 0);
  b.set([0x00, 0x21], 8);
  b.set([10, 0, 0, 41], 10);
  b[18] = 1;
  b[19] = 2;
  b.set(Buffer.from('Stage left'), 26);
  b.set(Buffer.from('Four port node, stage left'), 44);
  b[173] = 3;
  b.set([0x80, 0x80, 0x40], 174);
  b.set([3, 4, 9], 190);
  b.set([0x02, 0x1a, 0xff, 0x00, 0x00, 0x29], 201);
  b[211] = 1;
  assert.deepEqual(parseArtnet(b), {
    kind: 'node',
    address: '10.0.0.41',
    bindIndex: 1,
    shortName: 'Stage left',
    longName: 'Four port node, stage left',
    mac: '02:1a:ff:00:00:29',
    outputs: [0x123, 0x124],
  });
  // An older node leaves out the end of the packet.
  assert.equal(parseArtnet(b.subarray(0, 207)).kind, 'node');
});

test('a poll is the packet from the standard, and is not mistaken for levels', () => {
  // Name, opcode 0x2000 with the low byte first, version 14, no flags.
  assert.equal(Buffer.from(buildPoll()).toString('hex'), '4172742d4e657400' + '0020' + '000e' + '0000');
  assert.equal(parseArtnet(buildPoll()).kind, 'other');
});

test('refuses what the standard does not allow, and says why', () => {
  const good = bytes('sacn_data');
  const change = (at: number, ...values: number[]) => {
    const b = good.slice();
    b.set(values, at);
    return parseSacn(b);
  };
  const refused = [
    [change(113, 0, 0), /universe 0/],
    [change(113, 0xff, 0xff), /universe 65535/],
    [change(108, 201), /priority 201/],
    [change(123, 0x02, 0x02), /514 values/],
    [change(4, 0), /ACN/],
  ] as const;
  for (const [p, why] of refused) {
    assert.ok(p.kind === 'malformed');
    assert.match(p.why, why);
  }
  // Priorities per channel share the port. They are fine, and they aren't levels.
  assert.equal(change(125, 0xdd).kind, 'other');
});

test('a packet cut short anywhere is refused, never read past its end', () => {
  for (const [name, parse] of [
    ['sacn_data', parseSacn],
    ['sacn_discovery', parseSacn],
    ['artnet_dmx', parseArtnet],
  ] as const) {
    const whole = bytes(name);
    for (let n = 0; n < whole.length; n++) {
      assert.equal(parse(whole.slice(0, n)).kind, 'malformed', `${name} cut to ${n} bytes`);
    }
  }
});

test('whatever arrives on the port, the parsers give an answer', async () => {
  const valid = [bytes('sacn_data'), bytes('sacn_discovery'), bytes('artnet_dmx')];
  const reply = buildPollReply({ address: '10.0.0.4', shortName: 'x', longName: 'y', outputs: [1, 2] });
  const damaged = fc
    .record({
      base: fc.constantFrom(...valid, reply),
      hits: fc.array(fc.tuple(fc.nat(700), fc.nat(255)), { maxLength: 12 }),
      length: fc.nat(700),
    })
    .map(({ base, hits, length }) => {
      const b = base.slice(0, Math.max(1, length));
      for (const [at, value] of hits) if (at < b.length) b[at] = value;
      return b;
    });
  await fc.assert(
    fc.property(fc.oneof(fc.uint8Array({ maxLength: 1500 }), damaged), (b) => {
      for (const parse of [parseSacn, parseArtnet]) {
        const p = parse(b);
        if (p.kind !== 'levels') continue;
        assert.ok(p.levels.length <= 512);
        assert.ok(p.universe >= 0 && p.universe <= 63999);
      }
    }),
    { numRuns: 20_000 },
  );
});

test('what is built comes back the same', async () => {
  const levels = fc.uint8Array({ minLength: 1, maxLength: 512 });
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 63999 }), fc.nat(255), fc.nat(200), levels, (universe, sequence, priority, l) => {
      const p = parseSacn(buildSacn({ cid: CID, name: 'Señal ✓', universe, sequence, priority, levels: l })) as LevelsPacket;
      assert.deepEqual([p.universe, p.sequence, p.priority, p.name], [universe, sequence, priority, 'Señal ✓']);
      assert.deepEqual(p.levels, l);
    }),
  );
  await fc.assert(
    fc.property(fc.nat(0x7fff), fc.integer({ min: 1, max: 255 }), levels, (universe, sequence, l) => {
      const p = parseArtnet(buildDmx({ universe, sequence, levels: l })) as LevelsPacket;
      assert.deepEqual([p.universe, p.sequence], [universe, sequence]);
      assert.deepEqual(p.levels, l);
    }),
  );
});

test('every universe has its own multicast group', () => {
  assert.equal(groupFor(1), '239.255.0.1');
  assert.equal(groupFor(300), '239.255.1.44');
  assert.equal(groupFor(63999), '239.255.249.255');
});
