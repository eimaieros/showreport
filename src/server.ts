/**
 * The report, for every phone and laptop on the network. It only answers
 * questions: there is nothing here that changes a level or the recording.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Asset } from './assets.ts';
import { frameNow, frameThen, packFrame, type State } from './feed.ts';
import type { Past } from './record/past.ts';
import { clock, report } from './report.ts';
import { splitKey, type UniverseKey } from './watch/incident.ts';
import type { Source, Watcher } from './watch/watcher.ts';

/**
 * News goes out at most this often. It never takes more than a twentieth of the
 * time, nor more than half a megabyte a second for each screen, before packing:
 * a night with a bad cable makes a long story, and it travels over the network
 * the lights are on.
 */
const NEWS = 250;
const SHARE = 20;
const ROOM = 500;
/** And at least this often, so a screen can tell a quiet evening from a dead connection. */
const PULSE = 5000;
/** Frames a second to a screen. The network carries forty, and an eye doesn't need them. */
const FRAME = 40;
/** A phone with a bad connection gets fewer frames, not old ones. */
const BEHIND = 32 * 1024;

export interface ServerOptions {
  port: number;
  host?: string;
  watcher: Watcher;
  past: Past;
  state(): State;
  now(): number;
  assets: Map<string, Asset>;
}

interface Client {
  socket: WebSocket;
  universe: UniverseKey | null;
  dirty: boolean;
}

export interface Server {
  port: number;
  /** Something is new that the watcher doesn't know about. */
  changed(): void;
  close(): Promise<void>;
}

export async function serve(options: ServerOptions): Promise<Server> {
  const { watcher, past, now, assets } = options;
  const clients = new Set<Client>();
  let news = true;
  let known = options.state();
  /** The state, at most a quarter of a second old. An evening can be long, and putting it together isn't free. */
  const state = () => {
    if (now() - known.now >= NEWS) known = options.state();
    return known;
  };

  const moved = (s: Source) => {
    for (const c of clients) if (c.universe === s.universe) c.dirty = true;
  };
  const cameOrWent = (s: Source) => {
    news = true;
    moved(s);
  };
  watcher.listen({ levels: moved, source: cameOrWent, gone: cameOrWent, incident: () => (news = true) });

  const server = http.createServer((request, response) => {
    answer(request, response).catch((error: Error) => {
      // Damage in a file, or one that was tidied away while someone looked at it.
      send(response, 500, 'text/plain; charset=utf-8', error.message);
    });
  });

  async function answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return send(response, 405, 'text/plain; charset=utf-8', 'This only answers questions.');
    }
    const url = new URL(request.url ?? '/', 'http://showreport');
    const q = url.searchParams;
    switch (url.pathname) {
      case '/report.md': {
        const zone = q.get('zone') ?? undefined;
        const { evening, now } = state();
        const text = report(evening, clock(zone && isZone(zone) ? zone : undefined), now);
        return send(response, 200, 'text/markdown; charset=utf-8', text);
      }
      case '/api/state':
        return send(response, 200, 'application/json', JSON.stringify(state()));
      case '/api/frame': {
        const universe = keyFrom(q.get('universe'));
        const at = numberFrom(q.get('at'));
        if (!universe || at === null) return send(response, 400, 'text/plain; charset=utf-8', 'Needs universe and at.');
        const frame = frameThen(await past.universe(universe, at), state().evening, universe, at);
        return send(response, 200, 'application/octet-stream', packFrame(frame));
      }
      case '/api/channel': {
        const universe = keyFrom(q.get('universe'));
        const [channel, from, to] = [q.get('channel'), q.get('from'), q.get('to')].map(numberFrom);
        const device = q.get('device');
        // Reading a channel means going through everything in between, so a question has a size.
        const fits = from != null && to != null && to >= from && to - from <= 120_000;
        if (!universe || !device || channel == null || channel < 0 || channel > 511 || !fits) {
          return send(response, 400, 'text/plain; charset=utf-8', 'Needs universe, device, channel (0 to 511), and up to two minutes between from and to.');
        }
        const points = await past.channel(universe, device, channel, from, to);
        return send(response, 200, 'application/json', JSON.stringify(points));
      }
    }
    const asset = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
    if (!asset) return send(response, 404, 'text/plain; charset=utf-8', 'Nothing here.');
    const forever = url.pathname.startsWith('/assets/');
    send(response, 200, asset.type, asset.body, forever ? 'public, max-age=31536000, immutable' : 'no-cache');
  }

  const sockets = new WebSocketServer({
    server,
    path: '/live',
    maxPayload: 1024,
    // Packing makes the state more than ten times smaller. A frame of one sender isn't worth it.
    perMessageDeflate: { threshold: 4096 },
    // Browsers let any web page open a socket to any address, this one included.
    verifyClient: ({ origin, req }: { origin?: string; req: http.IncomingMessage }) =>
      !origin || URL.parse(origin)?.host === req.headers.host,
  });
  sockets.on('connection', (socket) => {
    const client: Client = { socket, universe: null, dirty: false };
    clients.add(client);
    socket.on('close', () => clients.delete(client));
    socket.on('error', () => socket.terminate());
    socket.on('message', (data) => {
      client.universe = keyFrom(String(data));
      client.dirty = client.universe !== null;
    });
    socket.send(JSON.stringify(state()));
  });

  let last = 0;
  let rest = 0;
  const newsTimer = setInterval(() => {
    const since = now() - last;
    if (clients.size === 0 || since < rest || (!news && since < PULSE)) return;
    news = false;
    last = now();
    const text = JSON.stringify(state());
    for (const c of clients) if (c.socket.bufferedAmount < BEHIND) c.socket.send(text);
    rest = Math.min(PULSE, Math.max((now() - last) * SHARE, text.length / ROOM));
  }, NEWS);
  const frameTimer = setInterval(() => {
    for (const c of clients) {
      if (!c.dirty || !c.universe || c.socket.bufferedAmount > BEHIND) continue;
      c.dirty = false;
      c.socket.send(packFrame(frameNow(watcher, c.universe, now())));
    }
  }, FRAME);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    changed: () => (news = true),
    async close() {
      clearInterval(newsTimer);
      clearInterval(frameTimer);
      for (const c of clients) c.socket.terminate();
      sockets.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

function send(
  response: http.ServerResponse,
  status: number,
  type: string,
  body: string | Uint8Array,
  cache = 'no-store',
): void {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  response.end(body);
}

function keyFrom(text: string | null): UniverseKey | null {
  if (!text || !/^(sacn|artnet):\d{1,5}$/.test(text)) return null;
  const key = text as UniverseKey;
  return splitKey(key).universe <= 63999 ? key : null;
}

function numberFrom(text: string | null | undefined): number | null {
  if (!text?.trim()) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
