import { useRef, useState, type ReactNode } from 'react';
import type { State } from '../../src/feed.ts';
import { duration, report, universesInWords, type Clock, type Line } from '../../src/report.ts';
import { placeOf } from './look.ts';
import { writePlace } from './place.ts';
import { Prose } from './Prose.tsx';

interface Props {
  state: State;
  lines: Line[];
  at: number | null;
  clock: Clock;
}

/** The report itself. */
export function Sheet({ state, lines, at, clock }: Props) {
  const { evening, now } = state;
  const problems = lines.filter((l) => l.severity === 'problem');
  const notes = lines.filter((l) => l.severity === 'note');
  const list = (some: Line[]) => (
    <ol className="lines">
      {some.map((l) => (
        <Entry key={l.incidents[0]!.id} line={l} clock={clock} here={at !== null && at >= l.from && at <= (l.to ?? now)} />
      ))}
    </ol>
  );

  if (evening.devices.length === 0) return <Nothing state={state} />;
  return (
    <section className="sheet">
      <h2>{problems.length === 0 ? 'No problems' : problems.length === 1 ? '1 problem' : `${problems.length} problems`}</h2>
      {problems.length === 0 && <p>Nothing has gone wrong in {duration(evening.to - evening.from)}.</p>}
      {list(problems)}
      {notes.length > 0 && (
        <>
          <h2>Good to know</h2>
          {list(notes)}
        </>
      )}
      <h2>Who was sending</h2>
      <ul className="who">
        {evening.devices.map((d) => (
          <li key={d.device}>
            <b>{d.name}</b> {d.name !== d.address && d.address}
            <br />
            <Prose>{universesInWords(d.universes)}</Prose>, {clock.time(d.from)} to{' '}
            {now - d.to < 3000 ? 'now' : clock.time(d.to)}
          </li>
        ))}
        {state.nodes.some((n) => n.answering) && (
          <li>
            <b>Art-Net nodes that answer</b>
            <br />
            {state.nodes
              .filter((n) => n.answering)
              .map((n) => n.name)
              .join(', ')}
          </li>
        )}
      </ul>
      <Take text={() => report(evening, clock, now)} name={`show-report-${new Date(evening.from).toISOString().slice(0, 10)}.md`} />
    </section>
  );
}

function Entry({ line, clock, here }: { line: Line; clock: Clock; here: boolean }) {
  return (
    <li className="line" data-severity={line.severity} data-here={here || undefined}>
      <a href={writePlace(placeOf(line))}>
        <time dateTime={new Date(line.from).toISOString()}>{clock.time(line.from)}</time>
      </a>
      <div>
        <p>
          <Prose>{line.text}</Prose>
          {line.to === null && <strong> Still going on.</strong>}
        </p>
        {line.hint && (
          <p className="hint">
            <Prose>{line.hint}</Prose>
          </p>
        )}
      </div>
    </li>
  );
}

/** Ways to take the report with you. */
function Take({ text, name }: { text: () => string; name: string }) {
  const [said, setSaid] = useState('');
  const forget = useRef(0);
  const say = (what: string) => {
    setSaid(what);
    clearTimeout(forget.current);
    forget.current = window.setTimeout(() => setSaid(''), 4000);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      say('Copied');
    } catch {
      // Browsers only allow it on https and on this computer itself. A recorder on the network is neither.
      say('This browser won’t copy from here. Download it instead.');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: 'text/markdown' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="take">
      <button type="button" onClick={copy}>
        Copy the report
      </button>
      <button type="button" onClick={download}>
        Download
      </button>
      <button type="button" onClick={() => window.print()}>
        Print
      </button>
      <span role="status">{said}</span>
    </div>
  );
}

function Nothing({ state }: { state: State }) {
  let where: ReactNode = 'This computer is not on a network.';
  if (state.listening.length > 0) where = `It listens on ${state.listening.join(' and ')}.`;
  return (
    <section className="sheet">
      <h2>Nothing has arrived yet</h2>
      <p>
        {where} Is that the lighting network? Plug this computer into the same switch as the desk, and use a cable: Wi-Fi
        often leaves multicast out.
      </p>
      <p>
        sACN universes above 32 are joined when the desk announces them. If yours doesn’t, start with{' '}
        <code>--universes 1-100</code>.
      </p>
    </section>
  );
}
