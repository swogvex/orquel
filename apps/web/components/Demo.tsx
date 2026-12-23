'use client';

import { Obi } from '@orquel/ui/obi';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { demoAt, demoIsStill, type Decision } from '../lib/demo';
import type { Content } from '../lib/site';
import { Logo } from './Logo';

const TICK_MS = 850;
const OBI = { idle: 'idle', running: 'streaming', waiting: 'approval', done: 'done' } as const;

/** Three models on one request: one stops to ask, one keeps going, one waits for the first. */
export function Demo({ t }: { t: Content['demo'] }) {
  const [tick, setTick] = useState(0);
  const [decision, setDecision] = useState<{ value: Decision; at: number } | null>(null);
  const run = useRef<HTMLButtonElement>(null);
  const s = demoAt(tick, decision?.at ?? null);
  const still = demoIsStill(s);
  useEffect(() => {
    if (still) return;
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [still]);

  const start = () => {
    setDecision(null);
    setTick(1);
  };
  const decide = (value: Decision) => {
    setDecision({ value, at: tick });
    // The buttons go away with the question: keep the keyboard in the demo.
    run.current?.focus({ preventScroll: true });
  };
  const denied = decision?.value === 'denied';
  const busy = s.phase === 'running' || s.phase === 'waiting';
  const stateOf = (done: boolean, on: boolean) => (done ? 'done' : on ? 'running' : 'idle');

  return (
    <div className="window demo" role="group" aria-label={t.window}>
      <div className="window-bar">
        <Logo />
        <span className="window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
      <div className="demo-ask">
        <p>
          <span className="mute">{t.you} ›</span> {t.request}
        </p>
        <button
          ref={run}
          type="button"
          className="button button-main"
          // Not `disabled`: it holds the focus while the models work.
          aria-disabled={busy}
          onClick={() => !busy && start()}
        >
          {s.phase === 'idle' || busy ? t.run : t.again}
        </button>
      </div>
      <div className="demo-panels">
        <Panel
          name="claude"
          tint="claude"
          job={t.claude.job}
          state={s.asking ? 'asks' : stateOf(s.claude.after === 2, tick > 0)}
          words={t.state}
        >
          {t.claude.before.map((line, i) => (
            <Line key={line} todo={i >= s.claude.before}>
              {line}
            </Line>
          ))}
          {!s.asking && !decision && <Line todo>{t.ask.title}</Line>}
          {s.asking && (
            <li className="ask">
              <p className="attention">{t.ask.title}</p>
              <p className="mute">{t.ask.why}</p>
              <div className="ask-buttons">
                <button
                  type="button"
                  className="button button-main"
                  onClick={() => decide('allowed')}
                >
                  {t.ask.allow}
                </button>
                <button type="button" className="button" onClick={() => decide('denied')}>
                  {t.ask.deny}
                </button>
              </div>
            </li>
          )}
          {(denied ? t.claude.denied : t.claude.allowed).slice(0, s.claude.after).map((line, i) => (
            <Line key={line} glyph={denied && i === 0 ? '×' : '✓'}>
              {line}
            </Line>
          ))}
        </Panel>
        <Panel
          name="gemini"
          tint="gemini"
          job={t.gemini.job}
          state={stateOf(s.gemini === 3, tick > 0)}
          words={t.state}
        >
          {/* What it will do is known from the start; what it finds is not. */}
          {t.gemini.lines.slice(0, Math.max(2, s.gemini)).map((line, i) => (
            <Line key={line} todo={i >= s.gemini}>
              {line}
            </Line>
          ))}
        </Panel>
        <Panel
          name="gpt"
          tint="openai"
          job={t.gpt.job}
          state={tick > 0 && s.claude.after < 2 ? 'waits' : stateOf(s.gpt === 3, tick > 0)}
          words={t.state}
        >
          {t.gpt.lines.slice(0, Math.max(2, s.gpt)).map((line, i) => (
            <Line key={line} todo={i >= s.gpt}>
              {line}
            </Line>
          ))}
        </Panel>
      </div>
      <div className="demo-end">
        <Obi state={OBI[s.phase]} size={40} />
        <div className="demo-status">
          <p role="status">{t.status[s.phase]}</p>
          <p className="mute">{s.answered ? t.answer[denied ? 'denied' : 'allowed'] : t.note}</p>
        </div>
        <progress max={100} value={s.percent} aria-label={t.progress} />
      </div>
    </div>
  );
}

type State = keyof Content['demo']['state'];

function Panel(p: {
  name: string;
  tint: string;
  job: string;
  state: State;
  words: Content['demo']['state'];
  children: ReactNode;
}) {
  return (
    <div className="demo-panel" role="group" data-state={p.state} aria-label={p.name}>
      <header>
        <span>
          <b style={{ color: `var(--tint-${p.tint})` }}>{p.name}</b>{' '}
          <span className="mute">{p.job}</span>
        </span>
        <span className="demo-state">{p.words[p.state]}</span>
      </header>
      <ul>{p.children}</ul>
    </div>
  );
}

function Line({
  glyph = '✓',
  todo,
  children,
}: {
  glyph?: string;
  todo?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="line" data-todo={todo}>
      <span className="glyph" aria-hidden="true" data-glyph={glyph}>
        {todo ? '·' : glyph}
      </span>
      <span>{children}</span>
    </li>
  );
}
