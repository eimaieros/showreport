/**
 * How much this computer can record, over a real socket, while people look
 * back at the same time. The sender is a program of its own, so that it doesn't
 * take turns with what is being measured.
 *
 *   node tools/bench.ts                64, 128, 256... universes, until packets go missing
 *   node tools/bench.ts size           what an evening takes on the disk
 */

import { fork } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { DropCounter } from '../src/net/drops.ts';
import { Ear } from '../src/net/listen.ts';
import { DiskStore } from '../src/record/disk.ts';
import { MemoryStore } from '../src/record/memory.ts';
import { pastOf } from '../src/record/past-thread.ts';
import { badEvening, play, type Rig } from '../src/sim/show.ts';
import { Station } from '../src/station.ts';

const SECONDS = 20;
const LOOKERS = 10;
const PORT = 5568;

const rig = (universes: number): Rig => ({
  seed: 3,
  senders: [{ name: 'Desk', address: '', protocol: 'sacn', universes: Array.from({ length: universes }, (_, i) => i + 1) }],
});

if (process.argv[2] === 'send') await sender(Number(process.argv[3]));
else if (process.argv[2] === 'size') size();
else for (let n = 64; await record(n); n *= 2);

/** Forty frames a second, all universes of a frame in one burst, which is how a desk does it. */
async function sender(universes: number): Promise<void> {
  const socket = dgram.createSocket('udp4');
  socket.bind(0);
  // Worked out beforehand: this is not the program being measured.
  const packets = [...play(rig(universes), 30_000, 30_000 + SECONDS * 1000)];
  const start = performance.now() - 30_000;
  let sent = 0;
  for (const p of packets) {
    const early = start + p.at - performance.now();
    if (early > 1) await sleep(early);
    socket.send(p.bytes, PORT, '127.0.0.1');
    // Lets the socket actually send.
    if (++sent % 64 === 0) await new Promise(setImmediate);
  }
  await sleep(500);
  process.send!(sent);
  process.disconnect();
  socket.close();
}

async function record(universes: number): Promise<boolean> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showreport-bench-'));
  const now = () => performance.timeOrigin + performance.now();
  const store = new DiskStore(dir, { keep: 1e12, most: 1e12 });
  const station = new Station(store);
  let first = 0;
  const ear = new Ear({
    receive: (protocol, bytes, address) => station.receive(protocol, bytes, address, (first ||= now()) && now()),
    warn: console.error,
    universes: [],
    poll: false,
  });
  await ear.start();
  const drops = new DropCounter([PORT]);
  const past = pastOf(dir);

  let sending = true;
  const sent = new Promise<number>((resolve) => {
    fork(import.meta.filename, ['send', String(universes)]).once('message', (n) => resolve(Number(n)));
  }).finally(() => (sending = false));

  // Ten people, each going to a moment of their own as fast as they get answers.
  const took: number[] = [];
  const looking = Array.from({ length: LOOKERS }, async () => {
    while (!first) await sleep(100);
    await sleep(3000);
    while (sending) {
      const from = performance.now();
      await past.universe(`sacn:${1 + Math.floor(Math.random() * universes)}`, first + Math.random() * (now() - first));
      took.push(performance.now() - from);
      await sleep(40);
    }
  });
  const cpu = process.cpuUsage();
  const total = await sent;
  const used = process.cpuUsage(cpu);
  await Promise.all(looking);

  const received = station.watcher.sources.reduce((n, s) => n + s.received, 0);
  const missing = total - received;
  took.sort((a, b) => a - b);
  const at = (part: number) => took[Math.floor(took.length * part)]?.toFixed(0);
  console.log(
    [
      `${universes} universes`,
      `${Math.round(total / SECONDS)} packets/s`,
      `${missing} missing (${drops.since()} by this computer)`,
      `${took.length} looks back, half within ${at(0.5)} ms, 95% within ${at(0.95)} ms`,
      `${((used.user + used.system) / 1e4 / SECONDS).toFixed(0)}% of a core`,
    ].join(', '),
  );
  ear.stop();
  station.recorder.close();
  await store.settled();
  await past.close();
  fs.rmSync(dir, { recursive: true });
  return missing === 0 && universes < 2048;
}

function size(): void {
  const minutes = 25;
  for (const [name, r] of Object.entries({ 'the pretend evening': badEvening, '64 universes': rig(64) })) {
    const store = new MemoryStore();
    const station = new Station(store);
    for (const p of play(r, 0, minutes * 60_000)) station.receive(p.protocol, p.bytes, p.address, 1.8e12 + p.at);
    const bytes = store.segments.reduce((n, s) => n + gzipSync(s.load()).length, 0);
    console.log(`${name}: ${((bytes * 60) / minutes / 1e6).toFixed(0)} MB an hour`);
  }
}
