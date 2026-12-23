import { useEffect, useRef, useState } from 'react';
import type { Feed, Frame } from '../../src/feed.ts';
import type { Clock, Line } from '../../src/report.ts';
import { splitKey, type UniverseKey } from '../../src/watch/incident.ts';
import { useFrame, useTrace } from './hooks.ts';
import { senderInk } from './ink.ts';
import { Lamps } from './Lamps.tsx';
import { disagreements, telling } from './look.ts';
import type { Place } from './place.ts';
import { Prose } from './Prose.tsx';
import { universeName } from './Strip.tsx';
import { Tape } from './Tape.tsx';

interface Props {
  feed: Feed;
  place: Place;
  universe: UniverseKey;
  universes: UniverseKey[];
  lines: Line[];
  now: number;
  clock: Clock;
  playing: boolean;
  play(on: boolean): void;
  go(change: Partial<Place>): void;
  /** Goes up when somebody follows a link to a moment. */
  visit: number;
}

/** What the lights were being told at one moment. */
export function Look({ feed, place, universe, universes, lines, now, clock, playing, play, go, visit }: Props) {
  const { at } = place;
  const live = at === null;
  const shown = at ?? now;
  const frame = useFrame(feed, universe, at);
  const [picked, setPicked] = useState<string | null>(null);

  // Until somebody picks a channel, it is the one that shows most of what happened.
  const [suggested, setSuggested] = useState(1);
  const suggestedFor = useRef('');
  const here = `${universe} ${visit}`;
  useEffect(() => {
    if (!frame || frame.sources.length === 0 || suggestedFor.current === here) return;
    if (at !== null && frame.at !== at) return;
    suggestedFor.current = here;
    setSuggested(telling(frame));
    setPicked(null);
  }, [frame, here, at]);
  const channel = place.channel ?? suggested;

  const sources = frame?.sources ?? [];
  const hasPriority = splitKey(universe).protocol === 'sacn';
  const devices = sources.map((s) => s.device);
  const trace = useTrace(feed, universe, devices.join(' '), channel, shown, live);
  const best = [...sources].sort((a, b) => Number(b.live) - Number(a.live) || b.priority - a.priority)[0];
  const source = sources.find((s) => s.device === picked) ?? best;
  const there = sources.filter((s) => s.live);
  const differ = frame && there.length > 1 ? disagreements(frame) : [];
  const count = differ.filter(Boolean).length;
  const happening = lines.filter(
    (l) => shown >= l.from && shown <= (l.to ?? now) && (l.universes.length === 0 || l.universes.includes(universe)),
  );

  return (
    <section className="look" aria-labelledby="when">
      <div className="when">
        <h2 id="when">{live ? 'Now' : clock.time(at)}</h2>
        {!live && (
          <>
            <button type="button" onClick={() => play(!playing)}>
              {playing ? 'Stop' : 'Play'}
            </button>
            <button type="button" onClick={() => go({ at: null })}>
              Now
            </button>
          </>
        )}
        <label>
          <span className="unseen">Universe</span>
          <select value={universe} onChange={(e) => go({ universe: e.target.value as UniverseKey, channel: null })}>
            {universes.map((u) => (
              <option key={u} value={u}>
                {universeName(u)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {frame && sources.length === 0 && <p>Nobody had sent this universe yet.</p>}
      {source && (
        <>
          <fieldset className="senders">
            <legend className="unseen">Whose levels to show</legend>
            {sources.map((s, i) => (
              <label key={s.device} style={{ color: senderInk(i) }}>
                <input type="radio" name="sender" checked={s === source} onChange={() => setPicked(s.device)} />
                <b>{s.name}</b>
                <span>{!s.live ? 'is not sending' : hasPriority ? `sends at priority ${s.priority}` : 'is sending'}</span>
              </label>
            ))}
          </fieldset>
          <Lamps
            levels={source.levels}
            held={!source.live}
            marked={differ}
            channel={channel}
            pick={(c) => c !== channel && go({ channel: c })}
          />
          {there.length === 0 && <p>Nobody is sending. Most lights hold the last thing they were told, which is this.</p>}
          {count > 0 && (
            <p>
              They disagree on {count} channel{count > 1 && 's'}, ringed in amber.
            </p>
          )}
          {happening.map((l) => (
            <p key={l.incidents[0]!.id} className="happening" data-severity={l.severity}>
              <Prose>{l.text}</Prose>
            </p>
          ))}
          <Channel frame={frame!} channel={channel} pick={(c) => go({ channel: c })} />
          <Tape
            trace={trace}
            devices={devices}
            at={shown}
            live={live}
            clock={clock}
            move={(t) => {
              play(false);
              go({ at: t >= now - 500 ? null : t });
            }}
          />
        </>
      )}
    </section>
  );
}

function Channel({ frame, channel, pick }: { frame: Frame; channel: number; pick(channel: number): void }) {
  return (
    <div className="channel">
      <label>
        Channel{' '}
        <input
          type="number"
          min={1}
          max={512}
          value={channel}
          onChange={(e) => {
            const c = Number(e.target.value);
            if (Number.isInteger(c) && c >= 1 && c <= 512) pick(c);
          }}
        />
      </label>
      {frame.sources.map((s, i) => (
        <span key={s.device}>
          <i style={{ background: senderInk(i) }} />
          {s.name} <b>{s.live ? s.levels[channel - 1] : 'silent'}</b>
        </span>
      ))}
    </div>
  );
}
