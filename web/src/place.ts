/**
 * Where somebody is looking. It lives in the address, so that a moment can be
 * sent to a colleague, and the back button does what it says.
 */

import type { UniverseKey } from '../../src/watch/incident.ts';

export interface Place {
  /** Null is now. */
  at: number | null;
  universe: UniverseKey | null;
  /** Counted from 1, the way it is written on a patch list. */
  channel: number | null;
}

export const NOWHERE: Place = { at: null, universe: null, channel: null };

export function readPlace(hash: string): Place {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const at = Number(q.get('at'));
  const on = q.get('on') ?? '';
  const channel = Number(q.get('channel'));
  return {
    at: at > 0 ? at : null,
    universe: /^(sacn|artnet):\d{1,5}$/.test(on) ? (on as UniverseKey) : null,
    channel: Number.isInteger(channel) && channel >= 1 && channel <= 512 ? channel : null,
  };
}

export function writePlace({ at, universe, channel }: Place): string {
  const parts = [
    ...(universe ? [`on=${universe}`] : []),
    ...(at === null ? [] : [`at=${Math.round(at)}`]),
    ...(channel === null ? [] : [`channel=${channel}`]),
  ];
  return `#${parts.join('&')}`;
}
