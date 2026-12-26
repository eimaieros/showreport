/** The part that depends on the operating system, against the operating system. */

import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { countDrops } from '../src/net/drops.ts';
import { Ear, interfaces } from '../src/net/listen.ts';
import { parseSacn, buildDiscovery, buildSacn, DISCOVERY_UNIVERSE, groupFor } from '../src/protocol/sacn.ts';
import { lines } from '../src/report.ts';
import { live } from '../src/evening.ts';
import { MemoryStore } from '../src/record/memory.ts';
import { Station } from '../src/station.ts';
import { at } from './helpers.ts';

const PORT = 45568;
const CID = 'ef'.repeat(16);
const [network] = interfaces();

/** Whether a packet sent to a group gets back to this computer at all. Some systems ask a person first. */
async function multicastWorks(address: string): Promise<string | null> {
  const group = groupFor(1);
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise<void>((bound) => socket.bind(PORT + 2, bound));
  const heard = new Promise<null>((resolve) => socket.once('message', () => resolve(null)));
  try {
    socket.addMembership(group, address);
    socket.setMulticastInterface(address);
    const refused = await new Promise<Error | null>((sent) => socket.send('hello', PORT + 2, group, sent));
    if (refused) return refused.message;
    return await Promise.race([heard, sleep(1000, 'nothing came back')]);
  } finally {
    socket.close();
  }
}

test('hears more universes than one socket can join, and one it is only told about', async (t) => {
  if (!network) return t.skip('no network');
  const problem = await multicastWorks(network.address);
  if (problem) return t.skip(`no multicast on ${network.address}: ${problem}`);
  const universes = Array.from({ length: 50 }, (_, i) => i + 1);
  const heard = new Map<number, number>();
  const ear = new Ear({
    receive(_protocol, bytes) {
      const packet = parseSacn(bytes);
      if (packet.kind === 'levels') heard.set(packet.universe, (heard.get(packet.universe) ?? 0) + 1);
      return packet;
    },
    warn: (message) => assert.fail(message),
    universes,
    address: network.address,
    poll: false,
    sacnPort: PORT,
    artnetPort: PORT + 1,
  });
  await ear.start();

  const desk = dgram.createSocket('udp4');
  await new Promise<void>((bound) => desk.bind(0, network.address, bound));
  desk.setMulticastInterface(network.address);
  const send = async (list: number[]) => {
    for (const universe of list) {
      const levels = new Uint8Array(512);
      desk.send(buildSacn({ cid: CID, name: 'Desk', universe, sequence: 1, levels }), PORT, groupFor(universe));
    }
    await sleep(150);
  };
  try {
    await send([...universes, 500]);
    assert.deepEqual([...heard.keys()].sort((a, b) => a - b), universes);
    assert.ok([...heard.values()].every((n) => n === 1), 'each of them once');

    desk.send(buildDiscovery({ cid: CID, name: 'Desk', universes: [500] }), PORT, groupFor(DISCOVERY_UNIVERSE));
    await sleep(150);
    await send([500]);
    assert.equal(heard.get(500), 1);
  } finally {
    ear.stop();
    desk.close();
  }
});

test('a device that announces every universe there can be is not believed to the end', async (t) => {
  if (!network) return t.skip('no network');
  const port = PORT + 4;
  let heard = 0;
  const ear = new Ear({
    receive(_protocol, bytes) {
      heard++;
      return parseSacn(bytes);
    },
    // A system that has had enough says so, and that is all that may happen.
    warn: () => {},
    universes: [1],
    address: network.address,
    poll: false,
    sacnPort: port,
    artnetPort: port + 1,
  });
  await ear.start();
  const device = dgram.createSocket('udp4');
  try {
    for (let first = 1; first <= 63999; first += 512) {
      const universes = Array.from({ length: 512 }, (_, i) => Math.min(first + i, 63999));
      device.send(buildDiscovery({ cid: CID, name: 'Broken', universes }), port, '127.0.0.1');
      await sleep(5);
    }
    await sleep(500);
    assert.ok(heard > 100, `${heard} heard`);
    assert.ok(ear.groups <= 4096, `${ear.groups} joined`);
  } finally {
    ear.stop();
    device.close();
  }
});

test('counts what the system dropped on our ports, and nobody else’s', () => {
  const table = `   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
  308: 00000000:15C0 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 26061 2 0000000000000000 1204
  502: 00000000:1936 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 26062 2 0000000000000000 3
  777: 0100007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 26063 2 0000000000000000 999
`;
  assert.equal(countDrops(table, new Set(['15C0', '1936'])), 1207);
});

test('a computer that can’t keep up says so once, with a total', () => {
  const station = new Station(new MemoryStore());
  for (let s = 0; s < 40; s++) {
    station.pass(at(0, s));
    if (s >= 10 && s < 15) station.watcher.overrun(100, at(0, s));
  }
  station.watcher.overrun(7, at(0, 40));
  const said = lines(live(station.watcher, at(0), at(0, 40))).map((l) => l.text);
  assert.equal(said.length, 2);
  assert.match(said[0]!, /too busy and missed 500 packets/);
  assert.match(said[1]!, /missed 7 packets/);
});
