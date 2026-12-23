/**
 * Looking back, on a thread of its own.
 *
 * Reading a recording takes the computer a while, and a recorder that is busy
 * reading isn't listening. This way ten people can go through the evening on
 * their phones and the network is still heard, and after a crash the program
 * listens again at once and finds out later what happened before.
 */

import { isMainThread, MessageChannel, Worker, workerData } from 'node:worker_threads';
import { answerOn, askOn } from '../threads.ts';
import { readFolder } from './disk.ts';
import { past, type Past } from './past.ts';
import type { Segment } from './player.ts';

export function pastOf(dir: string): Past & { close(): Promise<number> } {
  const { port1, port2 } = new MessageChannel();
  // This same file, or the whole program once it is a single file. What tells
  // the two threads apart is at the bottom.
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { recordings: dir, port: port2 },
    transferList: [port2],
  });
  const ask = askOn<Past>(port1);
  return {
    evening: (...q) => ask('evening', ...q),
    universe: (...q) => ask('universe', ...q),
    channel: (...q) => ask('channel', ...q),
    close: () => worker.terminate(),
  };
}

if (!isMainThread && workerData?.recordings) {
  const known = new Map<number, Segment & { file: string; final: boolean }>();
  const segments = () => {
    const now = readFolder(workerData.recordings).map((s) => {
      const before = known.get(s.start);
      // The same recording, perhaps compressed by now. Whoever has it open can keep it.
      return before ? Object.assign(before, { file: s.file, final: s.final }) : s;
    });
    known.clear();
    for (const s of now) known.set(s.start, s);
    return now;
  };
  answerOn(workerData.port, { ...past(segments) });
}
