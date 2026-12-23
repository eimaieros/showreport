/**
 * Looking back, on a thread of its own.
 *
 * Reading a recording takes the computer a while, and a recorder that is busy
 * reading isn't listening. This way ten people can go through the evening on
 * their phones and the network is still heard, and after a crash the program
 * listens again at once and finds out later what happened before.
 */

import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { UniverseKey } from '../watch/incident.ts';
import { eveningAt, readFolder } from './disk.ts';
import { Player, readEvening, type Evening, type Moment, type Point, type Segment } from './player.ts';

export interface Past {
  /** What earlier runs recorded of the evening that is going on at `at`. */
  evening(at: number): Promise<Evening | null>;
  universe(key: UniverseKey, at: number): Promise<Moment[]>;
  channel(key: UniverseKey, device: string, channel: number, from: number, to: number): Promise<Point[]>;
}

/** On this thread, for recordings that are in memory. */
export function past(segments: () => readonly Segment[]): Past {
  const player = new Player(segments);
  return {
    evening: async (at) => readEvening(eveningAt(segments(), at)),
    universe: async (...question) => player.universe(...question),
    channel: async (...question) => player.channel(...question),
  };
}

type Question = { [K in keyof Past]: { id: number; ask: K; with: Parameters<Past[K]> } }[keyof Past];
type Answer = { id: number; answer: unknown } | { id: number; error: Error };

export function pastOf(dir: string): Past & { close(): Promise<number> } {
  // This same file, or the whole program once it is a single file. What tells
  // the two threads apart is at the bottom.
  const worker = new Worker(new URL(import.meta.url), { workerData: { recordings: dir } });
  const waiting = new Map<number, { resolve(x: unknown): void; reject(e: Error): void }>();
  let last = 0;
  worker.on('message', (a: Answer) => {
    const w = waiting.get(a.id);
    waiting.delete(a.id);
    if ('error' in a) w?.reject(a.error);
    else w?.resolve(a.answer);
  });
  worker.on('error', (error) => {
    for (const w of waiting.values()) w.reject(error);
    waiting.clear();
  });
  const ask = <K extends keyof Past>(what: K, ...question: Parameters<Past[K]>) =>
    new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      worker.postMessage({ id: last, ask: what, with: question });
    }) as ReturnType<Past[K]>;
  return {
    evening: (...q) => ask('evening', ...q),
    universe: (...q) => ask('universe', ...q),
    channel: (...q) => ask('channel', ...q),
    close: () => worker.terminate(),
  };
}

if (!isMainThread && workerData?.recordings) {
  const known = new Map<number, Segment & { file: string; final: boolean }>();
  const here = past(() =>
    readFolder(workerData.recordings).map((s) => {
      const before = known.get(s.start);
      if (!before) known.set(s.start, s);
      // The same recording, perhaps compressed by now. Whoever has it open can keep it.
      return before ? Object.assign(before, { file: s.file, final: s.final }) : s;
    }),
  );
  parentPort!.on('message', async (q: Question) => {
    try {
      const answer = await (here[q.ask] as (...x: unknown[]) => Promise<unknown>)(...q.with);
      parentPort!.postMessage({ id: q.id, answer } satisfies Answer);
    } catch (error) {
      parentPort!.postMessage({ id: q.id, error: error as Error } satisfies Answer);
    }
  });
}
