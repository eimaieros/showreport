/** What the page costs the network it shares with the lights. */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { State } from '../src/feed.ts';
import { past } from '../src/record/past.ts';
import { serve } from '../src/server.ts';
import { Watcher } from '../src/watch/watcher.ts';

test('the longer the story, the less often it is told, and it travels packed', async () => {
  const devices: State['evening']['devices'] = Array.from({ length: 10_000 }, (_, i) => ({
    device: String(i).padStart(32, '0'),
    name: `Desk ${i}`,
    address: '10.0.0.10',
    from: 0,
    to: 1,
    universes: ['sacn:1'],
  }));
  const now = () => performance.now();
  const server = await serve({
    port: 0,
    watcher: new Watcher(),
    past: past(() => []),
    state: () => ({
      now: now(),
      evening: { from: 0, to: 1, incidents: [], devices, activity: [] },
      nodes: [],
      listening: [],
      bytes: null,
    }),
    now,
    assets: new Map(),
  });
  const socket = new WebSocket(`ws://localhost:${server.port}/live`);
  let wire: Socket;
  socket.once('upgrade', (answer) => (wire = answer.socket));
  let told = 0;
  let length = 0;
  socket.on('message', (text: Buffer) => {
    told++;
    length = text.length;
  });
  await once(socket, 'open');
  const news = setInterval(() => server.changed(), 50);
  try {
    await sleep(4000);
    assert.ok(length > 1e6, `${length} bytes long`);
    // Once on connecting, once because there is news, and then every two and a half seconds.
    assert.ok(told >= 2 && told <= 4, `told ${told} times`);
    assert.ok(wire!.bytesRead < (told * length) / 5, `${wire!.bytesRead} bytes for ${told} times ${length}`);
  } finally {
    clearInterval(news);
    socket.terminate();
    await server.close();
  }
});
