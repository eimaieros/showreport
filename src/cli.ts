#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread } from 'node:worker_threads';
import about from '../package.json' with { type: 'json' };
import { assets } from './assets.ts';
import { join, live } from './evening.ts';
import { nodes, type State } from './feed.ts';
import { DropCounter } from './net/drops.ts';
import { Ear, interfaces } from './net/listen.ts';
import { ARTNET_PORT } from './protocol/artnet.ts';
import { SACN_PORT } from './protocol/sacn.ts';
import { DiskStore, readFolder } from './record/disk.ts';
import { MemoryStore } from './record/memory.ts';
import { pastOf } from './record/past-thread.ts';
import { lastEvening, past } from './record/past.ts';
import { readEvening, type Evening } from './record/player.ts';
import { clock, report } from './report.ts';
import { serve } from './server.ts';
import { badEvening, play } from './sim/show.ts';
import { Station } from './station.ts';

const HELP = `showreport: writes down what goes wrong on a lighting network, and when.

  showreport                    listen, record, and show the report in a browser
  showreport report [folder]    print the report of the last evening

  --folder <path>       where the recording is kept        (./showreport-data)
  --port <number>       where the page is served           (8080)
  --universes <list>    sACN universes to join from the start, like 1-64,101.
                        Others are joined when a desk announces them.  (1-32)
  --address <ip>        listen on one network only, if this computer is on several
  --keep <hours>        delete recordings older than this  (72)
  --most <GB>           never use more than this           (10)
  --no-poll             don't ask Art-Net nodes who they are
  --demo                a made-up evening, without a network
  --version             say which version this is
`;

/**
 * The time of day, without the jumps. Computers correct their clocks, and a
 * correction in the middle of a show must not look like a silence.
 */
const now = () => performance.timeOrigin + performance.now();

function numbers(list: string): number[] {
  const found = new Set<number>();
  for (const part of list.split(',')) {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    const from = Number(m?.[1]);
    const to = Number(m?.[2] ?? m?.[1]);
    if (!m || from < 1 || to > 63999 || to < from) throw new Error(`"${part.trim()}" is not a universe, or a range like 1-64.`);
    for (let u = from; u <= to; u++) found.add(u);
  }
  return [...found];
}

function positive(text: string, what: string): number {
  const n = Number(text);
  if (!(n > 0)) throw new Error(`--${what} needs a number above zero, not "${text}".`);
  return n;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      folder: { type: 'string', default: 'showreport-data' },
      port: { type: 'string', default: '8080' },
      universes: { type: 'string', default: '1-32' },
      address: { type: 'string' },
      keep: { type: 'string', default: '72' },
      most: { type: 'string', default: '10' },
      poll: { type: 'boolean', default: true },
      demo: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  if (values.help) return void process.stdout.write(HELP);
  if (values.version) return void process.stdout.write(`showreport ${about.version}\n`);

  if (positionals[0] === 'report') {
    const folder = positionals[1] ?? values.folder;
    const evening = fs.existsSync(folder) ? readEvening(lastEvening(readFolder(folder))) : null;
    if (!evening) throw new Error(`There is no recording in ${folder}.`);
    return void process.stdout.write(report(evening, clock(), Date.now()));
  }
  if (positionals.length > 0) throw new Error(`I don't know "${positionals[0]}". Try --help.`);

  // 0 takes any free port, and says which.
  const port = values.port === '0' ? 0 : positive(values.port, 'port');
  const universes = numbers(values.universes);
  const started = now();
  const disk = values.demo
    ? null
    : new DiskStore(values.folder, {
        keep: positive(values.keep, 'keep') * 3600_000,
        most: positive(values.most, 'most') * 1e9,
      });
  const memory = new MemoryStore();
  const store = disk ?? memory;

  // Numbers that no earlier run can have used, without having to look.
  const station = new Station(store, { firstId: Math.floor(started) });
  const from = values.demo ? started - 24 * 60_000 : started;
  let before: Evening | null = null;

  const state = (): State => {
    const at = now();
    const mine = live(station.watcher, from, at);
    return {
      now: at,
      evening: before ? join(before, mine) : mine,
      nodes: nodes(station.watcher),
      listening: values.demo ? [] : interfaces(values.address).map((i) => i.address),
      bytes: disk ? disk.bytes : null,
    };
  };

  const warn = (message: string) => console.error(message);
  if (disk) {
    disk.onError = (error: NodeJS.ErrnoException) => {
      const why = error.code === 'ENOSPC' ? 'it is full' : error.message;
      if (station.watcher.unwritten(why, now())) warn(`I can't write the recording to the disk: ${why}.`);
    };
  }

  let ear: Ear | null = null;
  if (values.demo) {
    // Twenty-four minutes are over before the page opens. At half the rate that takes a second or two.
    const show = play({ ...badEvening, rate: 20 });
    let next = show.next();
    const advance = () => {
      for (; !next.done && from + next.value.at <= now(); next = show.next()) {
        const p = next.value;
        station.receive(p.protocol, p.bytes, p.address, from + p.at);
      }
    };
    advance();
    setInterval(advance, 20);
  } else {
    ear = new Ear({
      receive: (protocol, bytes, address) => station.receive(protocol, bytes, address, now()),
      warn,
      universes,
      address: values.address,
      poll: values.poll,
    });
    await ear.start();
    const drops = new DropCounter([SACN_PORT, ARTNET_PORT]);
    setInterval(() => {
      const missed = drops.since();
      if (missed > 0) station.watcher.overrun(missed, now());
    }, 1000);
  }
  setInterval(() => station.pass(now()), 250);

  const back = disk ? pastOf(disk.dir) : past(() => memory.segments);
  const web = await serve({
    port,
    watcher: station.watcher,
    past: back,
    state,
    now,
    assets,
  });

  if (disk) {
    // After a crash or a restart the evening goes on where it was. Reading what
    // there is can take a few seconds, and by now somebody is listening.
    back.evening(started).then(
      (evening) => {
        before = evening;
        web.changed();
      },
      (error: Error) => warn(`I could not read what was recorded before: ${error.message}`),
    );
  }

  const here = [`http://localhost:${web.port}`, ...interfaces().map((i) => `http://${i.address}:${web.port}`)];
  console.log(`${values.demo ? 'A made-up evening' : 'Listening'}. The report is at:`);
  for (const url of here) console.log(`  ${url}`);
  if (disk) console.log(`Recording to ${path.resolve(disk.dir)}. Stop with Ctrl+C.`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return process.exit(1);
    stopping = true;
    ear?.stop();
    station.recorder.close();
    await disk?.settled();
    await web.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// The thread that looks back runs this same file, once it is bundled.
if (isMainThread) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
