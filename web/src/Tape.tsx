import { useRef, type PointerEvent } from 'react';
import type { Clock } from '../../src/report.ts';
import { REACH, useCanvas, type Trace } from './hooks.ts';
import { readInk, senderInk } from './ink.ts';
import { ticks } from './scale.ts';

interface Props {
  trace: Trace | null;
  /** The senders in the order of their colours. */
  devices: string[];
  at: number;
  live: boolean;
  clock: Clock;
  move(at: number): void;
}

const AXIS = 20;

/** One channel in the minute around the playhead. The head stands still, and the tape can be pulled past it. */
export function Tape({ trace, devices, at, live, clock, move }: Props) {
  const pulled = useRef<{ x: number; at: number } | null>(null);
  const from = live ? at - 2 * REACH : at - REACH;

  const canvas = useCanvas((c, width, height) => {
    const ink = readInk();
    const x = (t: number) => ((t - from) / (2 * REACH)) * width;
    const floor = height - AXIS;
    const y = (level: number) => 4 + (floor - 8) * (1 - level / 255);

    c.font = `13px ${ink.font}`;
    const zone = -new Date(from).getTimezoneOffset() * 60_000;
    for (const t of ticks(from, from + 2 * REACH, width, 80, zone).at) {
      c.fillStyle = ink.edge;
      c.fillRect(Math.round(x(t)), 0, 1, floor);
      const text = clock.time(t);
      const w = c.measureText(text).width;
      c.fillStyle = ink.dim;
      if (x(t) - w / 2 >= 0 && x(t) + w / 2 <= width) c.fillText(text, x(t) - w / 2, height - 3);
    }
    c.fillStyle = ink.edge;
    c.fillRect(0, floor, width, 1);

    for (const line of [...(trace?.lines ?? [])].reverse()) {
      c.beginPath();
      c.strokeStyle = senderInk(devices.indexOf(line.device));
      c.lineWidth = 2;
      c.lineJoin = 'round';
      line.points.forEach((p, i) => {
        if (p.level === null) return;
        const before = line.points[i - 1];
        const next = line.points[i + 1];
        if (before?.level == null) c.moveTo(x(p.at), y(p.level));
        else c.lineTo(x(p.at), y(p.level));
        // A level stays what it is until it changes.
        c.lineTo(x(next?.at ?? Math.min(trace!.to, live ? at : Infinity)), y(p.level));
      });
      c.stroke();
    }

    c.fillStyle = ink.text;
    c.fillRect(Math.round(x(at)) - (live ? 2 : 1), 0, 2, floor);
  });

  function pull(e: PointerEvent<HTMLCanvasElement>): void {
    if (e.type === 'pointerdown') {
      e.currentTarget.setPointerCapture(e.pointerId);
      pulled.current = { x: e.clientX, at };
    } else if (e.type === 'pointermove' && pulled.current) {
      const perPixel = (2 * REACH) / e.currentTarget.clientWidth;
      move(pulled.current.at - (e.clientX - pulled.current.x) * perPixel);
    } else if (e.type !== 'pointermove') pulled.current = null;
  }

  return (
    <canvas
      ref={canvas}
      className="tape"
      aria-hidden="true"
      onPointerDown={pull}
      onPointerMove={pull}
      onPointerUp={pull}
      onPointerCancel={pull}
    />
  );
}
