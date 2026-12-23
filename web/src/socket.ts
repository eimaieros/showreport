/** The recorder, on the other end of a WebSocket. */

import { unpackFrame, type Feed, type Frame, type State } from '../../src/feed.ts';
import type { UniverseKey } from '../../src/watch/incident.ts';

/** The recorder says something every five seconds, whatever happens. */
const SILENCE = 8000;
const AGAIN = 1000;

export function socketFeed(page: string): Feed {
  const screens = new Set<(state: State | null) => void>();
  let following: { universe: UniverseKey; see: (frame: Frame) => void } | null = null;
  let socket: WebSocket;
  let state: State | null = null;
  let watchdog = 0;

  const tell = (news: State | null) => {
    state = news;
    for (const see of screens) see(news);
  };

  function connect(): void {
    socket = new WebSocket(new URL('/live', page.replace(/^http/, 'ws')));
    socket.binaryType = 'arraybuffer';
    const mine = socket;
    const alive = () => {
      clearTimeout(watchdog);
      // A phone that slept has a socket that looks open and isn't.
      watchdog = window.setTimeout(() => mine.close(), SILENCE);
    };
    alive();
    socket.onopen = () => {
      if (following) mine.send(following.universe);
    };
    socket.onmessage = ({ data }) => {
      alive();
      if (typeof data === 'string') return tell(JSON.parse(data));
      const frame = unpackFrame(new Uint8Array(data));
      // The last frame of the universe before may still be on its way.
      if (frame.universe === following?.universe) following.see(frame);
    };
    socket.onclose = () => {
      clearTimeout(watchdog);
      tell(null);
      setTimeout(connect, AGAIN);
    };
  }
  connect();

  const say = (what: string) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(what);
  };

  async function ask(what: string, question: Record<string, string | number>): Promise<Response> {
    const query = new URLSearchParams(Object.entries(question).map(([k, v]) => [k, String(v)]));
    const answer = await fetch(`/api/${what}?${query}`);
    if (!answer.ok) throw new Error(await answer.text());
    return answer;
  }

  return {
    subscribe(see) {
      screens.add(see);
      if (state) see(state);
      return () => screens.delete(see);
    },
    follow(universe, see) {
      const mine = (following = { universe, see });
      say(universe);
      return () => {
        if (following !== mine) return;
        following = null;
        say('');
      };
    },
    async frame(universe, at) {
      return unpackFrame(new Uint8Array(await (await ask('frame', { universe, at })).arrayBuffer()));
    },
    async channel(universe, device, channel, from, to) {
      return (await ask('channel', { universe, device, channel, from, to })).json();
    },
  };
}
