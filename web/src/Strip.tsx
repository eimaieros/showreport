import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Evening } from '../../src/record/player.ts';
import type { Clock, Line } from '../../src/report.ts';
import { splitKey, type UniverseKey } from '../../src/watch/incident.ts';
import { useCanvas } from './hooks.ts';
import { readInk } from './ink.ts';
import { rowHeight, ticks } from './scale.ts';

interface Props {
  evening: Evening;
  lines: Line[];
  now: number;
  /** The right edge. Later than now while the evening is still short. */
  end: number;
  at: number | null;
  universe: UniverseKey | null;
  clock: Clock;
  move(at: number | null): void;
  pick(universe: UniverseKey): void;
}

const AXIS = 22;
const NAMES = { sacn: 'sACN', artnet: 'Art-Net' } as const;

export const universeName = (key: UniverseKey): string => {
  const { protocol, universe } = splitKey(key);
  return `${NAMES[protocol]} ${universe}`;
};

/** The whole evening, one row for each universe. */
export function Strip({ evening, lines, now, end, at, universe, clock, move, pick }: Props) {
  const { from } = evening;
  const rows = evening.activity;
  const rowsOf = (l: Line) => l.universes.map((u) => rows.findIndex((r) => r.universe === u)).filter((i) => i >= 0);
  // Some things have no universe of their own. They share a row, if there are any.
  const network = lines.some((l) => l.incidents[0]!.kind !== 'gap' && rowsOf(l).length === 0);
  const count = rows.length + (network ? 1 : 0);
  const [room, setRoom] = useState(300);
  useLayoutEffect(() => {
    const measure = () => setRoom(Math.min(360, window.innerHeight * 0.36));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const row = rowHeight(count, room, 20);
  const every = Math.ceil(13 / row);
  const plot = useRef<HTMLDivElement>(null);

  const canvas = useCanvas((c, width, height) => {
    const ink = readInk();
    const x = (t: number) => ((t - from) / (end - from)) * width;
    const bar = Math.max(2, Math.round(row * 0.5));
    const top = (i: number) => i * row + (row - bar) / 2;

    const { step, at: times } = ticks(from, end, width, 64, -new Date(from).getTimezoneOffset() * 60_000);
    c.font = `13px ${ink.font}`;
    c.textBaseline = 'alphabetic';
    for (const t of times) {
      c.fillStyle = ink.edge;
      c.fillRect(Math.round(x(t)), 0, 1, count * row + 5);
      const text = step < 60_000 ? clock.time(t) : clock.time(t).slice(0, 5);
      const w = c.measureText(text).width;
      c.fillStyle = ink.dim;
      if (x(t) - w / 2 >= 0 && x(t) + w / 2 <= width) c.fillText(text, x(t) - w / 2, height - 3);
    }

    rows.forEach((r, i) => {
      c.fillStyle = r.universe === universe ? ink.picked : ink.activity;
      for (const s of r.spans) c.fillRect(x(s.from), top(i), Math.max(1, x(s.to) - x(s.from)), bar);
    });

    // What went wrong is drawn wide enough to see, however short it was.
    for (const l of [...lines].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'note' ? -1 : 1))) {
      const kind = l.incidents[0]!.kind;
      const left = x(l.from);
      const wide = Math.max(3, x(l.to ?? now) - left);
      if (kind === 'gap') {
        hatch(c, left, 0, wide, count * row, ink.edge, ink.ground);
        continue;
      }
      const places = rowsOf(l);
      for (const i of places.length > 0 ? places : [rows.length]) {
        if (l.severity === 'note') {
          c.fillStyle = ink.text;
          c.fillRect(left, top(i) + bar - 2, wide, 2);
          continue;
        }
        c.fillStyle = ink.trouble;
        c.fillRect(left, top(i) - 1, wide, bar + 2);
        // Hollow where nothing arrived, solid where what arrived was wrong.
        if (kind === 'silent' && wide > 7 && bar > 5) {
          c.fillStyle = ink.ground;
          c.fillRect(left + 2, top(i) + 1, wide - 4, bar - 2);
        }
      }
    }
  });

  const shown = at ?? end;
  const part = Math.max(0, Math.min(1, (shown - from) / (end - from)));

  function touch(e: PointerEvent): void {
    const box = plot.current!.getBoundingClientRect();
    const hit = rows[Math.floor((e.clientY - box.top) / row)];
    if (hit) pick(hit.universe);
  }

  return (
    <section className="strip" aria-label="The evening">
      <div className="strip-names" aria-hidden="true">
        {rows.map((r, i) => (
          <span key={r.universe} style={{ height: row }} className={r.universe === universe ? 'here' : ''}>
            {i % every === 0 && universeName(r.universe)}
          </span>
        ))}
        {network && <span style={{ height: row }}>Network</span>}
      </div>
      <div className="strip-plot" ref={plot} onPointerDown={touch}>
        <canvas ref={canvas} style={{ height: count * row + AXIS }} aria-hidden="true" />
        <div className="playhead" style={{ left: `${part * 100}%`, height: count * row + 4 }} aria-hidden="true">
          <span style={{ transform: `translateX(${-part * 100}%)` }}>{clock.time(shown)}</span>
        </div>
        <input
          type="range"
          aria-label="Go to a time"
          min={from}
          max={end}
          step={1000}
          value={shown}
          aria-valuetext={at === null ? 'now' : clock.time(at)}
          onChange={(e) => {
            const t = Number(e.target.value);
            move(t >= end - 1500 ? null : t);
          }}
        />
      </div>
    </section>
  );
}

function hatch(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, line: string, ground: string): void {
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.fillStyle = ground;
  c.fillRect(x, y, w, h);
  c.strokeStyle = line;
  c.lineWidth = 2;
  c.beginPath();
  for (let i = -h; i < w; i += 7) {
    c.moveTo(x + i, y + h);
    c.lineTo(x + i + h, y);
  }
  c.stroke();
  c.restore();
}
