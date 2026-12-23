/** The recorder, in a worker of the page itself. */

import type { Feed, Frame, State } from '../../src/feed.ts';
import type { Past } from '../../src/record/past.ts';
import { askOn } from '../../src/threads.ts';
import type { UniverseKey } from '../../src/watch/incident.ts';

/** What is already over when the page opens. */
export const LENGTH = 24 * 60_000;

export interface Questions {
  frame(universe: UniverseKey, at: number): Promise<Frame>;
  channel: Past['channel'];
}

/** From the worker: news, or the levels on the universe somebody follows. */
export type News = { state: State } | { frame: Frame };

export function pretendFeed(): Feed {
  const worker = new Worker(new URL('./evening.worker.ts', import.meta.url), { type: 'module' });
  const { port1, port2 } = new MessageChannel();
  const quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
  worker.postMessage({ port: port2, length: LENGTH, quick }, [port2]);
  const ask = askOn<Questions>(port1);

  const screens = new Set<(state: State | null) => void>();
  let state: State | null = null;
  let see: ((frame: Frame) => void) | null = null;
  worker.onmessage = ({ data }: MessageEvent<News>) => {
    if ('state' in data) {
      state = data.state;
      for (const s of screens) s(state);
    } else see?.(data.frame);
  };

  return {
    subscribe(screen) {
      screens.add(screen);
      if (state) screen(state);
      return () => screens.delete(screen);
    },
    follow(universe, show) {
      see = (frame) => frame.universe === universe && show(frame);
      const mine = see;
      worker.postMessage({ follow: universe });
      return () => {
        if (see === mine) see = null;
      };
    },
    frame: (...q) => ask('frame', ...q),
    channel: (...q) => ask('channel', ...q),
  };
}
