/** The whole program, over a real network: UDP in, HTTP and WebSocket out. */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { unpackFrame, type Frame, type State } from '../src/feed.ts';
import { buildDmx } from '../src/protocol/artnet.ts';
import { buildSacn } from '../src/protocol/sacn.ts';

const CLI = path.join(import.meta.dirname, '../src/cli.ts');
const CID = 'ab'.repeat(16);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let dir: string;
let desk: dgram.Socket;
let program: { child: ChildProcess; url: string };

async function start(): Promise<typeof program> {
  const child = spawn(process.execPath, [CLI, '--folder', dir, '--port', '0', '--no-poll'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = await new Promise<string>((found, failed) => {
    let text = '';
    child.stdout!.on('data', (chunk) => {
      text += chunk;
      const m = /http:\/\/localhost:\d+/.exec(text);
      if (m) found(m[0]);
    });
    child.once('exit', (code) => failed(new Error(`the program stopped with ${code}`)));
  });
  return { child, url };
}

const exited = (child: ChildProcess) => new Promise<void>((done) => child.once('exit', () => done()));

let sequence = 0;
/** Forty frames a second for `ms`, with the first channel counting up. */
async function send(ms: number, value: (n: number) => number = (n) => n & 0xff): Promise<number> {
  const end = performance.now() + ms;
  let n = 0;
  let last = 0;
  while (performance.now() < end) {
    last = value(n++);
    const levels = new Uint8Array(512);
    levels[0] = last;
    sequence = (sequence + 1) & 0xff;
    desk.send(buildSacn({ cid: CID, name: 'Real desk', universe: 7, sequence, levels }), 5568, '127.0.0.1');
    desk.send(buildDmx({ universe: 2, sequence: 1 + (sequence % 255), levels }), 6454, '127.0.0.1');
    await sleep(25);
  }
  return last;
}

const state = async (): Promise<State> => (await fetch(`${program.url}/api/state`)).json() as Promise<State>;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showreport-'));
  desk = dgram.createSocket('udp4');
  program = await start();
});

after(async () => {
  desk.close();
  if (program.child.exitCode === null && !program.child.killed) {
    program.child.kill('SIGKILL');
    await exited(program.child);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hears both protocols and says who is sending', async () => {
  await send(1500);
  const s = await state();
  assert.deepEqual(s.evening.activity.map((a) => a.universe), ['sacn:7', 'artnet:2']);
  assert.equal(s.evening.devices.find((d) => d.universes.includes('sacn:7'))!.name, 'Real desk');
  assert.ok(s.listening.length > 0);
});

test('a screen that follows a universe gets its levels as they change', async () => {
  const socket = new WebSocket(`${program.url.replace('http', 'ws')}/live`);
  socket.binaryType = 'nodebuffer';
  const frames: Frame[] = [];
  let news = 0;
  socket.on('message', (data, binary) => {
    if (binary) frames.push(unpackFrame(data as Buffer));
    else news++;
  });
  await new Promise((open) => socket.once('open', open));
  socket.send('sacn:7');
  await send(1000);
  await sleep(100);
  socket.close();
  assert.ok(news >= 1);
  assert.ok(frames.length >= 10, `${frames.length} frames in a second`);
  assert.ok(frames.every((f) => f.universe === 'sacn:7' && f.sources.length === 1));
  const values = frames.map((f) => f.sources[0]!.levels[0]!);
  assert.ok(new Set(values).size >= 10, values.join());
});

test('a page from somewhere else is not let in', async () => {
  const socket = new WebSocket(`${program.url.replace('http', 'ws')}/live`, { origin: 'http://elsewhere.example' });
  const refused = await new Promise((done) => {
    socket.once('error', () => done(true));
    socket.once('open', () => done(false));
  });
  assert.equal(refused, true);
});

test('asks for what it needs, and refuses the rest politely', async () => {
  const status = async (p: string, method = 'GET') => (await fetch(program.url + p, { method })).status;
  assert.equal(await status('/api/frame?universe=sacn:7&at=1'), 200);
  assert.equal(await status('/api/frame?universe=sacn:7'), 400);
  assert.equal(await status('/api/frame?universe=../../etc/passwd&at=1'), 400);
  assert.equal(await status('/api/channel?universe=sacn:7&device=x&channel=512&from=0&to=1'), 400);
  assert.equal(await status('/api/channel?universe=sacn:7&device=x&channel=1&from=0&to=9e12'), 400);
  assert.equal(await status('/report.md?zone=Not/AZone'), 200);
  assert.equal(await status('/..%2f..%2fpackage.json'), 404);
  assert.equal(await status('/report.md', 'POST'), 405);
});

test('killed in the middle of a show, it keeps everything up to the last quarter of a second', async () => {
  await send(5200);
  const last = await send(1000, (n) => 100 + n);
  const killedAt = performance.timeOrigin + performance.now();
  program.child.kill('SIGKILL');
  await exited(program.child);
  await sleep(6500);

  program = await start();
  let gap;
  for (let i = 0; i < 20 && !gap; i++) {
    await sleep(100);
    gap = (await state()).evening.incidents.find((x) => x.kind === 'gap');
  }
  assert.ok(gap, 'the report says that nobody was listening');
  assert.ok(killedAt - gap.openedAt < 600, `${killedAt - gap.openedAt} ms lost`);

  const answer = await fetch(`${program.url}/api/frame?universe=sacn:7&at=${gap.openedAt}`);
  const frame = unpackFrame(new Uint8Array(await answer.arrayBuffer()));
  assert.ok(last - frame.sources[0]!.levels[0]! <= 20, 'the levels are the ones from just before');
});

test('the same evening goes on, and the report can be read without the program', async () => {
  await send(1500);
  const page = await (await fetch(`${program.url}/report.md?zone=UTC`)).text();
  assert.match(page, /The recorder was off for \d+(\.\d)? s/);
  assert.match(page, /Real desk \(127\.0\.0\.1\): sACN universe 7/);

  program.child.kill('SIGTERM');
  await exited(program.child);
  // Windows has no way to ask a program to stop. There it is one more crash.
  if (process.platform !== 'win32') {
    const names = fs.readdirSync(dir);
    assert.ok(names.length >= 2 && names.every((n) => n.endsWith('.srec.gz')), names.join());
  }

  const child = spawn(process.execPath, [CLI, 'report', dir]);
  let printed = '';
  child.stdout.on('data', (chunk) => (printed += chunk));
  await exited(child);
  assert.match(printed, /# Show report/);
  assert.match(printed, /The recorder was off/);
});
