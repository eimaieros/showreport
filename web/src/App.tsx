import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Feed } from '../../src/feed.ts';
import { clock as makeClock, lines as makeLines, type Line } from '../../src/report.ts';
import { useFeedState, usePlace } from './hooks.ts';
import { Look } from './Look.tsx';
import { NOWHERE, writePlace } from './place.ts';
import { Sheet } from './Sheet.tsx';
import { Strip } from './Strip.tsx';

/** A strip shorter than this would stretch a few seconds over the whole screen. */
const SHORTEST = 2 * 60_000;

export function App({ feed, intro, length = SHORTEST }: { feed: Feed; intro?: ReactNode; length?: number }) {
  const { state, lost } = useFeedState(feed);
  const { place, go, visit } = usePlace();
  const [playing, setPlaying] = useState(false);
  const clock = useMemo(() => makeClock(), []);
  const lines = useMemo(() => (state ? makeLines(state.evening, state.now) : []), [state]);
  const now = state?.now ?? 0;

  // Following a link is choosing a moment to look at, and not to run on from.
  useEffect(() => setPlaying(false), [visit]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let next = requestAnimationFrame(function step(t) {
      const passed = t - last;
      last = t;
      go((p) => (p.at === null ? p : { at: p.at + passed }));
      next = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(next);
  }, [playing, go]);
  const caughtUp = place.at !== null && place.at >= now && now > 0;
  useEffect(() => {
    if (caughtUp) go({ at: null });
  }, [caughtUp, go]);
  useEffect(() => {
    if (place.at === null) setPlaying(false);
  }, [place.at]);

  if (!state) {
    return <main className="wait">{lost ? 'Can’t reach the recorder. Trying again.' : 'Finding the recorder.'}</main>;
  }

  const { evening } = state;
  const universes = evening.activity.map((a) => a.universe);
  const universe = place.universe && universes.includes(place.universe) ? place.universe : universes[0];
  const looking = place.universe !== null;

  return (
    <div className="page" data-looking={looking}>
      <header>
        <div>
          <h1>Show report</h1>
          <p>
            {clock.day(evening.from)}, {clock.time(evening.from)} to {lost ? '' : 'now, '}
            {clock.time(now)}
          </p>
        </div>
        {intro}
      </header>
      {lost && (
        <p className="lost" role="status">
          Lost contact with the recorder at {clock.time(now)}. It may well be recording still. Trying again.
        </p>
      )}
      {universe && (
        <>
          <Strip
            evening={evening}
            lines={lines}
            now={now}
            end={Math.max(now, evening.from + length)}
            at={place.at ?? (looking || now < evening.from + length ? now : null)}
            universe={looking ? universe : null}
            clock={clock}
            move={(at) => {
              setPlaying(false);
              go({ at: at !== null && at >= now ? null : at, universe });
            }}
            pick={(u) => go({ universe: u, channel: null })}
          />
          <nav className="views">
            <a href="#" aria-current={!looking || undefined}>
              Report
            </a>
            <a href={writePlace({ ...NOWHERE, universe })} aria-current={looking || undefined}>
              Levels
            </a>
          </nav>
        </>
      )}
      <main>
        <Sheet state={state} lines={lines} at={looking ? place.at : null} clock={clock} />
        {universe && (
          <Look
            feed={feed}
            place={place}
            universe={universe}
            universes={universes}
            lines={lines}
            now={now}
            clock={clock}
            playing={playing}
            play={setPlaying}
            go={go}
            visit={visit}
          />
        )}
      </main>
      <News lines={lines} />
      <footer>
        {state.listening.length > 0 && <>Listening on {state.listening.join(' and ')}. </>}
        {state.bytes !== null && <>Recorded so far: {(state.bytes / 1e6).toFixed(0)} MB. </>}
        <a href="https://github.com/eimaieros/showreport">showreport</a>, by Rodrigo Figueiredo.
      </footer>
    </div>
  );
}

/** Reads out what goes wrong while somebody has the page open. */
function News({ lines }: { lines: Line[] }) {
  const known = useRef<Set<number> | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const problems = lines.filter((l) => l.severity === 'problem');
    const fresh = known.current && problems.find((l) => !known.current!.has(l.incidents[0]!.id));
    known.current = new Set(problems.map((l) => l.incidents[0]!.id));
    if (fresh) setSaid(fresh.text);
  }, [lines]);
  return (
    <p className="unseen" role="status">
      {said}
    </p>
  );
}
