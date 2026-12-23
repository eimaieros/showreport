/** The evening so far: what an earlier run left on the disk, and what this one has seen. */

import type { Evening } from './record/player.ts';
import { compareKeys, type Incident, type UniverseKey } from './watch/incident.ts';
import type { Watcher } from './watch/watcher.ts';

export function live(watcher: Watcher, from: number, to: number): Evening {
  const activity = new Map<UniverseKey, { from: number; to: number }[]>();
  const devices = new Map<string, Evening['devices'][number]>();
  for (const s of watcher.sources) {
    const first = s.spans[0]!.from;
    const last = s.spans.at(-1)!.to ?? to;
    const d = devices.get(s.device);
    if (d) {
      Object.assign(d, { name: s.name, address: s.address, from: Math.min(d.from, first), to: Math.max(d.to, last) });
      d.universes.push(s.universe);
    } else {
      const { device, name, address } = s;
      devices.set(device, { device, name, address, from: first, to: last, universes: [s.universe] });
    }
    const spans = activity.get(s.universe) ?? [];
    activity.set(s.universe, spans);
    for (const span of s.spans) spans.push({ from: span.from, to: span.to ?? to });
  }
  return {
    from,
    to,
    incidents: [...watcher.incidents].sort((a, b) => a.openedAt - b.openedAt || a.id - b.id),
    devices: [...devices.values()].map((d) => ({ ...d, universes: d.universes.sort(compareKeys) })),
    activity: sorted(activity),
  };
}

/** Two runs of one evening, with the time between them that nobody recorded. */
export function join(before: Evening, now: Evening): Evening {
  const activity = new Map(before.activity.map((a) => [a.universe, [...a.spans]]));
  for (const a of now.activity) activity.set(a.universe, [...(activity.get(a.universe) ?? []), ...a.spans]);

  const devices = new Map(before.devices.map((d) => [d.device, d]));
  for (const d of now.devices) {
    const known = devices.get(d.device);
    const universes = [...new Set([...(known?.universes ?? []), ...d.universes])].sort(compareKeys);
    devices.set(d.device, { ...d, from: known?.from ?? d.from, universes });
  }

  // Whatever was going on when the recorder stopped, nobody saw it end.
  const ended = before.incidents.map((i) => (i.closedAt === null ? { ...i, closedAt: before.to } : i));
  const incidents: Incident[] = [...ended, ...now.incidents];
  if (now.from - before.to > 5000) {
    incidents.push({ id: 0, kind: 'gap', openedAt: before.to, closedAt: now.from });
  }
  return {
    from: before.from,
    to: now.to,
    incidents: incidents.sort((a, b) => a.openedAt - b.openedAt || a.id - b.id),
    devices: [...devices.values()],
    activity: sorted(activity),
  };
}

/** Sorts, and joins stretches that touch: two senders on one universe are one stretch of activity. */
function sorted(activity: Map<UniverseKey, { from: number; to: number }[]>): Evening['activity'] {
  return [...activity]
    .map(([universe, spans]) => {
      const merged: { from: number; to: number }[] = [];
      for (const s of spans.sort((a, b) => a.from - b.from)) {
        const last = merged.at(-1);
        if (last && s.from - last.to < 1500) last.to = Math.max(last.to, s.to);
        else merged.push({ ...s });
      }
      return { universe, spans: merged };
    })
    .sort((a, b) => compareKeys(a.universe, b.universe));
}
