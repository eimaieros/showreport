import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Feed, Frame, State } from '../../src/feed.ts';
import type { Point } from '../../src/record/player.ts';
import type { UniverseKey } from '../../src/watch/incident.ts';
import { latest } from './latest.ts';
import { readPlace, writePlace, type Place } from './place.ts';

/** The last state there was, and whether there still is contact. */
export function useFeedState(feed: Feed): { state: State | null; lost: boolean } {
  const [known, setKnown] = useState<{ state: State | null; lost: boolean }>({ state: null, lost: false });
  useEffect(
    () => feed.subscribe((state) => setKnown((k) => (state ? { state, lost: false } : { ...k, lost: true }))),
    [feed],
  );
  return known;
}

type Change = Partial<Place> | ((place: Place) => Partial<Place>);

/** `go` moves without leaving a trace in the history. Links leave one, and count as a visit. */
export function usePlace(): { place: Place; go(change: Change): void; visit: number } {
  const [place, setPlace] = useState(() => readPlace(location.hash));
  const [visit, setVisit] = useState(0);
  const written = useRef(0);
  useEffect(() => {
    const read = () => {
      clearTimeout(written.current);
      setPlace(readPlace(location.hash));
      setVisit((n) => n + 1);
    };
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const go = useCallback(
    (change: Change) => setPlace((p) => ({ ...p, ...(typeof change === 'function' ? change(p) : change) })),
    [],
  );
  useEffect(() => {
    // Safari gives up after a hundred changes in half a minute, and dragging is a lot of changes.
    clearTimeout(written.current);
    written.current = window.setTimeout(() => {
      const hash = writePlace(place);
      if (hash === (location.hash || '#')) return;
      // Leaving the report leaves a way back to it. Everything after that is one visit.
      if (location.hash.length < 2) history.pushState(null, '', hash);
      else history.replaceState(null, '', hash);
    }, 300);
  }, [place]);
  return { place, go, visit };
}

/** The levels on a universe: as they come in, or as they were at some moment. */
export function useFrame(feed: Feed, universe: UniverseKey | null, at: number | null): Frame | null {
  const [frame, setFrame] = useState<Frame | null>(null);
  const live = at === null;
  const wantsPast = useRef(!live);
  wantsPast.current = !live;
  useEffect(() => (live && universe ? feed.follow(universe, setFrame) : undefined), [feed, universe, live]);

  const ask = useMemo(
    () =>
      latest(
        (q: { universe: UniverseKey; at: number }) => feed.frame(q.universe, q.at),
        // An answer about the past that comes after somebody went back to now is of no use.
        (answer) => wantsPast.current && setFrame(answer),
      ),
    [feed],
  );
  useEffect(() => {
    if (universe && at !== null) ask({ universe, at });
  }, [ask, universe, at]);
  return frame?.universe === universe ? frame : null;
}

export interface Trace {
  from: number;
  to: number;
  lines: { device: string; points: Point[] }[];
}

/** What is shown on either side of the playhead. */
export const REACH = 30_000;
/** What is fetched on either side, so that a small move has its answer already. */
const FETCH = 55_000;

/** One channel of everyone on a universe, around some moment. */
export function useTrace(
  feed: Feed,
  universe: UniverseKey | null,
  devices: string,
  channel: number,
  at: number,
  live: boolean,
): Trace | null {
  const [trace, setTrace] = useState<(Trace & { of: string }) | null>(null);
  const of = `${universe} ${devices} ${channel}`;
  const ask = useMemo(
    () =>
      latest(async (q: { of: string; universe: UniverseKey; devices: string[]; channel: number; from: number; to: number }) => {
        const lines = await Promise.all(
          q.devices.map(async (device) => ({
            device,
            points: await feed.channel(q.universe, device, q.channel - 1, q.from, q.to),
          })),
        );
        return { of: q.of, from: q.from, to: q.to, lines };
      }, setTrace),
    [feed],
  );
  // Now is always new. A moment in the past only needs asking for again once the playhead nears the edge.
  const step = live ? 1000 : FETCH - REACH;
  const centre = Math.round(at / step) * step;
  useEffect(() => {
    if (!universe || !devices) return;
    ask({ of, universe, devices: devices.split(' '), channel, from: centre - FETCH, to: centre + FETCH });
  }, [ask, of, universe, devices, channel, centre]);
  return trace?.of === of ? trace : null;
}

/** Redraws a canvas when its size changes, sharp on any screen. */
export function useCanvas(
  draw: (c: CanvasRenderingContext2D, width: number, height: number) => void,
): RefObject<HTMLCanvasElement | null> {
  const ref = useRef<HTMLCanvasElement>(null);
  const latestDraw = useRef(draw);
  latestDraw.current = draw;
  const paint = useCallback(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const { clientWidth: width, clientHeight: height } = canvas;
    // On a phone, the half that isn't shown has no size.
    if (width === 0 || height === 0) return;
    const sharp = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * sharp) || canvas.height !== Math.round(height * sharp)) {
      canvas.width = Math.round(width * sharp);
      canvas.height = Math.round(height * sharp);
    }
    const c = canvas.getContext('2d')!;
    c.setTransform(sharp, 0, 0, sharp, 0, 0);
    c.clearRect(0, 0, width, height);
    latestDraw.current(c, width, height);
  }, []);
  useEffect(paint);
  useEffect(() => {
    const watch = new ResizeObserver(paint);
    if (ref.current) watch.observe(ref.current);
    // The first drawing may have come before the typeface.
    document.fonts.ready.then(paint);
    return () => watch.disconnect();
  }, [paint]);
  return ref;
}
