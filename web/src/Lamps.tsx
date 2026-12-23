import type { PointerEvent } from 'react';
import { useCanvas } from './hooks.ts';
import { readInk } from './ink.ts';

const COLUMNS = 32;
const ROWS = 16;
const MARGIN = 30;

interface Props {
  levels: Uint8Array;
  /** Nobody is sending these any more. */
  held: boolean;
  /** Channels to point out. */
  marked: boolean[];
  channel: number;
  pick(channel: number): void;
}

let shades: string[] | null = null;

/** One colour for each level. The lowest are lifted a little: 1 is not 0, and you should see that. */
function shade(level: number): string {
  if (!shades) {
    const { raised, lamp } = readInk();
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const dark = rgb(raised);
    const light = rgb(lamp);
    shades = Array.from({ length: 256 }, (_, v) => {
      const part = v === 0 ? 0 : 0.14 + (0.86 * v) / 255;
      return `rgb(${dark.map((d, i) => Math.round(d + (light[i]! - d) * part)).join(' ')})`;
    });
  }
  return shades[level]!;
}

/** The 512 channels of a universe, as lamps. */
export function Lamps({ levels, held, marked, channel, pick }: Props) {
  const canvas = useCanvas((c, width) => {
    const ink = readInk();
    const cell = (width - MARGIN) / COLUMNS;
    const radius = cell * 0.4;
    c.font = `12px ${ink.font}`;
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    c.fillStyle = ink.dim;
    for (let r = 0; r < ROWS; r += 4) c.fillText(String(r * COLUMNS + 1), MARGIN - 7, (r + 0.5) * cell);
    c.lineWidth = Math.max(1.5, radius * 0.3);
    for (let i = 0; i < 512; i++) {
      const x = MARGIN + ((i % COLUMNS) + 0.5) * cell;
      const y = (Math.floor(i / COLUMNS) + 0.5) * cell;
      c.beginPath();
      if (held && levels[i]! > 0) {
        c.arc(x, y, radius - c.lineWidth / 2, 0, 7);
        c.strokeStyle = shade(levels[i]!);
        c.stroke();
      } else {
        c.arc(x, y, radius, 0, 7);
        c.fillStyle = shade(levels[i]!);
        c.fill();
      }
      if (marked[i]) {
        c.beginPath();
        c.arc(x, y, radius + 0.5, 0, 7);
        c.strokeStyle = ink.trouble;
        c.stroke();
      }
    }
    const x = MARGIN + ((channel - 1) % COLUMNS) * cell;
    const y = Math.floor((channel - 1) / COLUMNS) * cell;
    c.strokeStyle = ink.text;
    c.lineWidth = 2;
    c.strokeRect(x, y, cell, cell);
  });

  function touch(e: PointerEvent<HTMLCanvasElement>): void {
    if (e.type === 'pointermove' && e.buttons === 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const cell = (box.width - MARGIN) / COLUMNS;
    const column = Math.max(0, Math.min(COLUMNS - 1, Math.floor((e.clientX - box.left - MARGIN) / cell)));
    const row = Math.max(0, Math.min(ROWS - 1, Math.floor((e.clientY - box.top) / cell)));
    pick(row * COLUMNS + column + 1);
  }

  // The number next to it does the same for a keyboard, and says the level.
  return <canvas ref={canvas} className="lamps" onPointerDown={touch} onPointerMove={touch} aria-hidden="true" />;
}
