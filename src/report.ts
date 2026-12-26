/** Turns incidents into sentences a person on a break can read. */

import type { Evening } from './record/player.ts';
import { compareKeys, severity, splitKey, universeKey, type Incident, type UniverseKey } from './watch/incident.ts';

export interface Line {
  from: number;
  /** Null while it is still going on. */
  to: number | null;
  severity: 'problem' | 'note';
  text: string;
  /** Where to look first. */
  hint: string | null;
  universes: UniverseKey[];
  incidents: Incident[];
}

const PROTOCOL = { sacn: 'sACN', artnet: 'Art-Net' } as const;

/** 1.4 s, 48 s, 2 min 10 s, 1 h 05 min. */
export function duration(ms: number): string {
  if (ms < 9950) return `${(Math.max(ms, 100) / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m} min` : `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

function list(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** "sACN universes 1 to 6 and 10", "Art-Net universe 0". */
export function universesInWords(keys: UniverseKey[]): string {
  const parts: string[] = [];
  for (const protocol of ['sacn', 'artnet'] as const) {
    const numbers = [...new Set(keys)]
      .map(splitKey)
      .filter((k) => k.protocol === protocol)
      .map((k) => k.universe)
      .sort((a, b) => a - b);
    if (numbers.length === 0) continue;
    const runs: string[] = [];
    for (let i = 0; i < numbers.length; i++) {
      const first = numbers[i]!;
      while (numbers[i + 1] === numbers[i]! + 1) i++;
      const last = numbers[i]!;
      if (last - first > 1) runs.push(`${first} to ${last}`);
      else runs.push(...(last === first ? [`${first}`] : [`${first}`, `${last}`]));
    }
    parts.push(`${PROTOCOL[protocol]} universe${numbers.length > 1 ? 's' : ''} ${list(runs)}`);
  }
  return list(parts);
}

/** Further apart than this, two things are never one. */
const APART = 5000;

/**
 * One switch restarting takes six universes with it. That is one thing that
 * happened, so it gets one line.
 */
function together(a: Incident, b: Incident, now: number): boolean {
  // A media server that dies stops sending and stops answering.
  if (a.kind === 'node' && b.kind === 'silent') return together(b, a, now);
  if (a.kind === 'silent' && b.kind === 'node') {
    return a.source.address === b.address && Math.abs(a.openedAt - b.openedAt) < APART;
  }
  if (a.kind !== b.kind) return false;
  const endA = a.closedAt ?? now;
  const endB = b.closedAt ?? now;
  const overlap = a.openedAt <= endB && b.openedAt <= endA;
  const inStep = Math.abs(a.openedAt - b.openedAt) < 2000 && Math.abs(endA - endB) < 2000;
  if (a.kind === 'silent' && b.kind === 'silent') {
    return a.source.device === b.source.device && a.covered === b.covered && inStep;
  }
  if (a.kind === 'loss' && b.kind === 'loss') return a.source.device === b.source.device && overlap;
  if (a.kind === 'conflict' && b.kind === 'conflict') {
    const names = (x: typeof a) => x.sources.map((s) => s.device).sort().join();
    return names(a) === names(b) && inStep && a.channels > 0 === b.channels > 0;
  }
  if (a.kind === 'takeover' && b.kind === 'takeover') {
    return a.source.device === b.source.device && a.over.device === b.over.device && inStep;
  }
  return false;
}

/** When nothing has been sent for this long, the evening is over. */
const OVER = 10 * 60_000;
/** How long a crew takes to switch everything off. */
const GET_OUT = 15 * 60_000;

/** The last time anybody sent anything. */
function lastSent(e: Evening): number {
  let last = -Infinity;
  for (const { spans } of e.activity) for (const s of spans) last = Math.max(last, s.to);
  return last;
}

/**
 * At the end of the night everything is switched off, and to a recorder that
 * looks like a disaster. These are the silences that belong to it. Until ten
 * minutes have gone by it could still be one, and is reported as one.
 */
function goodnight(e: Evening, now: number): Incident[] {
  const last = lastSent(e);
  const everyoneGone = e.to - last > 2000;
  if (!everyoneGone || now - last < OVER) return [];
  return e.incidents.filter(
    (i) => (i.kind === 'silent' || i.kind === 'node') && i.closedAt === null && i.openedAt > last - GET_OUT,
  );
}

function sayGoodnight(e: Evening, off: Incident[]): Line {
  const from = Math.min(...off.map((i) => i.openedAt));
  const to = Math.max(lastSent(e), ...off.map((i) => i.openedAt));
  const names = new Map<string, string>();
  for (const i of off) {
    if (i.kind === 'silent') names.set(i.source.address, i.source.name);
    else if (i.kind === 'node' && !names.has(i.address)) names.set(i.address, `node ${i.name}`);
  }
  const who = names.size > 4 ? `${names.size} senders and nodes` : list([...names.values()]);
  const within = to - from > 5000 ? ` within ${duration(to - from)}` : '';
  return {
    from,
    to,
    severity: 'note',
    text: `The evening ended: ${who} stopped${within}, and nothing has been sent since.`,
    hint: 'If it was not supposed to end here, this is the one to look into.',
    universes: universesOf(off),
    incidents: off,
  };
}

/** The universes on which it could be seen. */
function universesOf(g: Incident[]): UniverseKey[] {
  const keys = g.flatMap((i) => {
    if (i.kind === 'node') return i.outputs.map((u) => universeKey('artnet', u));
    return 'universe' in i ? [i.universe] : [];
  });
  return [...new Set(keys)].sort(compareKeys);
}

/** Everything that happened, one line each. `now` is when somebody asks. */
export function lines(e: Evening, now = e.to): Line[] {
  const off = new Set(goodnight(e, now));
  const groups: Incident[][] = [];
  // They come in order, so once something starts well after everyone in a group
  // was over, nothing later belongs to it either. A bad cable makes thousands of
  // these in a night, and this runs on a phone.
  let near: { group: Incident[]; within: Incident[] }[] = [];
  for (const i of [...e.incidents].sort((a, b) => a.openedAt - b.openedAt || a.id - b.id)) {
    if (off.has(i)) continue;
    const reaches = (x: Incident) => i.openedAt - Math.max(x.openedAt, x.closedAt ?? e.to) < APART;
    for (const n of near) n.within = n.within.filter(reaches);
    near = near.filter((n) => n.within.length > 0);
    const found = near.find((n) => n.within.some((x) => together(x, i, e.to)));
    if (found) {
      found.group.push(i);
      found.within.push(i);
    } else {
      const group = [i];
      groups.push(group);
      near.push({ group, within: [i] });
    }
  }
  const all = groups.map((g): Line => {
    const kind = (g.find((i) => i.kind !== 'node') ?? g[0]!).kind;
    const main = g.filter((i) => i.kind === kind);
    const from = Math.min(...g.map((i) => i.openedAt));
    const open = g.some((i) => i.closedAt === null);
    const to = open ? null : Math.max(...g.map((i) => i.closedAt!));
    return {
      from,
      to,
      severity: severity(main[0]!),
      ...say(main, to === null ? null : to - from),
      universes: universesOf(g),
      incidents: g,
    };
  });
  return off.size > 0 ? [...all, sayGoodnight(e, [...off])] : all;
}

const who = (s: { name: string; address: string }) => (s.name === s.address ? s.name : `${s.name} (${s.address})`);

/** `lasted` is null while it is still going on. */
function say(group: Incident[], lasted: number | null): { text: string; hint: string | null } {
  const i = group[0]!;
  const where = universesInWords(group.flatMap((x) => ('universe' in x ? [x.universe] : [])));
  const forTime = lasted === null ? '' : ` for ${duration(lasted)}`;
  const still = lasted === null ? ' and has not come back' : '';

  switch (i.kind) {
    case 'silent': {
      const s = who(i.source);
      if (i.covered) {
        return {
          text: `${s} stopped sending ${where}${forTime}${still}. ${i.covered} was still sending.`,
          hint: 'The other source kept the lights going. Find out why this one stopped before you need it.',
        };
      }
      return {
        text: `${s} stopped sending ${where}${forTime}${still}. Nothing else was sending.`,
        hint: 'Check the power and the network cable of the sender, and the switch it is on.',
      };
    }
    case 'conflict': {
      const names = list(i.sources.map(who));
      const channels = Math.max(...group.map((x) => (x.kind === 'conflict' ? x.channels : 0)));
      const text = `${names} ${i.sources.length > 2 ? 'all' : 'both'} sent ${where}${forTime || ' and still do'}, at the same priority (${i.sources[0]!.priority}).`;
      if (channels === 0) {
        return {
          text: `${text} Their levels matched, so nothing showed.`,
          hint: 'It will show as soon as one of them changes. Give the spare a lower priority.',
        };
      }
      return {
        text: `${text} They disagreed on up to ${channels} channel${channels > 1 ? 's' : ''}, so lights may have jumped between the two.`,
        hint:
          i.sources[0]!.priority === 100 && splitKey(i.universe).protocol === 'artnet'
            ? 'Art-Net has no priorities. Turn off the output of the one that should not be there.'
            : 'Turn off the output of the one that should not be there, or give it a lower priority.',
      };
    }
    case 'takeover':
      return {
        text: `${who(i.source)} took over ${where}${forTime || ' and still has it'}. Its priority is ${i.source.priority}, above ${i.over.name} at ${i.over.priority}.`,
        hint: 'Fine if this was meant to happen. If it was not, lower its priority.',
      };
    case 'loss': {
      let lost = 0;
      let received = 0;
      for (const x of group) {
        if (x.kind !== 'loss') continue;
        lost += x.lost;
        received += x.received;
      }
      const part = (100 * lost) / (lost + received);
      return {
        text: `${part < 10 ? part.toFixed(1) : Math.round(part)}% of the packets from ${who(i.source)} on ${where} never arrived${forTime ? `,${forTime}` : ' and it is still going on'}. Fades may have stuttered.`,
        hint: 'Look for Wi-Fi on the way, a damaged cable, or a switch that floods every port with multicast.',
      };
    }
    case 'node': {
      const feeds = i.outputs.length > 0 ? ` It feeds ${universesInWords(universesOf([i]))}.` : '';
      return {
        text: `Node ${who(i)} stopped answering${forTime}${still}.${feeds}`,
        hint: 'Check its power and its cable. Lights behind it may have held their last look.',
      };
    }
    case 'garbage':
      return {
        text: `${i.address} sent ${i.count === 1 ? 'a packet' : `${i.count} packets`} to the ${PROTOCOL[i.protocol]} port that ${i.count === 1 ? "isn't" : "aren't"} ${PROTOCOL[i.protocol]} (${i.why}).`,
        hint: 'Harmless to the lights, but something is on this network that does not belong there.',
      };
    case 'busy':
      return {
        text: `This computer was too busy and missed ${i.missed} packets that had arrived. Some of the loss reported around this time is its own.`,
        hint: 'Close other programs, or run the recorder on a computer that has nothing else to do.',
      };
    case 'unwritten':
      return {
        text: `The recording could not be written to the disk${forTime}${lasted === null ? ' and still can’t be' : ''}: ${i.why}.`,
        hint: 'Make room on it. This report goes on without it, but the levels of that time may be gone.',
      };
    case 'gap':
      return { text: `The recorder was off${forTime}. Nothing is known about this time.`, hint: null };
  }
}

export interface Clock {
  time(at: number): string;
  day(at: number): string;
}

export function clock(timeZone?: string): Clock {
  const zone = timeZone ? { timeZone } : {};
  const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', hourCycle: 'h23', ...zone });
  const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', ...zone });
  return { time: (at) => time.format(at), day: (at) => day.format(at) };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The whole report, as Markdown that also reads well as plain text in an email. */
export function report(evening: Evening, c: Clock = clock(), now = evening.to): string {
  const all = lines(evening, now);
  const problems = all.filter((l) => l.severity === 'problem');
  const notes = all.filter((l) => l.severity === 'note');
  const universes = evening.activity.map((a) => a.universe);
  const out: string[] = [];

  out.push(`# Show report, ${c.day(evening.from)}`, '');
  out.push(`${c.time(evening.from)} to ${c.time(evening.to)} (${duration(evening.to - evening.from)}).`);
  out.push(`${count(universes.length, 'universe')}, ${count(evening.devices.length, 'sender')}.`, '');

  out.push(problems.length === 0 ? '## No problems' : `## ${count(problems.length, 'problem')}`, '');
  for (const l of problems) out.push(...entry(l, c), '');
  if (notes.length > 0) {
    out.push('## Good to know', '');
    for (const l of notes) out.push(...entry(l, c), '');
  }

  const touched = new Set(problems.flatMap((l) => l.universes));
  const fine = universes.filter((u) => !touched.has(u));
  if (fine.length > 0 && problems.length > 0) out.push(`No problems on ${universesInWords(fine)}.`, '');

  out.push('## Who was sending', '');
  for (const d of evening.devices) {
    out.push(`- ${who(d)}: ${universesInWords(d.universes)}, ${c.time(d.from)} to ${c.time(d.to)}`);
  }
  return `${out.join('\n').trimEnd()}\n`;
}

function entry(l: Line, c: Clock): string[] {
  return [`**${c.time(l.from)}** ${l.text}`, ...(l.hint ? [l.hint] : [])];
}
