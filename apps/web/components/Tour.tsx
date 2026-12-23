'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import type { Content } from '../lib/site';
import { Logo } from './Logo';

type T = Content['inside'];
const TABS = [
  ['chats', '[c]'],
  ['tasks', '[t]'],
  ['browser', '[w]'],
  ['skills', '[s]'],
  ['spend', '[$]'],
  ['approvals', '[!]'],
  ['permissions', '[p]'],
] as const;
type Tab = (typeof TABS)[number][0];

const GLYPH: Record<string, string> = {
  run: '▶',
  wait: '○',
  retry: '⟳',
  ask: '[!]',
  done: '✓',
  fail: '×',
};
const TINT: Record<string, string> = { claude: 'claude', gpt: 'openai', gemini: 'gemini' };
const Agent = ({ name }: { name: string }) => (
  <span style={{ color: `var(--tint-${TINT[name] ?? 'other'})` }}>{name}</span>
);
const Glyph = ({ kind }: { kind: string }) => (
  <span className={`glyph kind-${kind}`} aria-hidden="true">
    {GLYPH[kind]}
  </span>
);

/** The sections of the app, drawn with sample data. */
export function Tour({ t }: { t: T }) {
  const [tab, setTab] = useState<Tab>('chats');
  const tabs = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const i = TABS.findIndex(([id]) => id === tab);
    const to = {
      ArrowRight: i + 1,
      ArrowDown: i + 1,
      ArrowLeft: i - 1,
      ArrowUp: i - 1,
      Home: 0,
      End: TABS.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = TABS.at(to % TABS.length)?.[0] ?? 'chats';
    setTab(next);
    tabs.current?.querySelector<HTMLElement>(`#tab-${next}`)?.focus();
  };
  return (
    <div className="window tour">
      <div className="window-bar">
        <Logo />
        <span className="mute">{t.sample}</span>
        <span className="window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
      <div
        ref={tabs}
        className="tour-tabs"
        role="tablist"
        aria-label={t.tabs}
        onKeyDown={onKeyDown}
      >
        {TABS.map(([id, key]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
          >
            <span aria-hidden="true">{key}</span> {t.views[id][0]}
          </button>
        ))}
      </div>
      {/* All of them share one place, so the window keeps its height. */}
      <div className="tour-views">
        {TABS.map(([id]) => (
          <div
            key={id}
            role="tabpanel"
            aria-labelledby={`tab-${id}`}
            className="tour-view"
            data-on={tab === id}
            inert={tab !== id}
          >
            <p className="tour-caption">{t.views[id][1]}</p>
            <div className={`view view-${id}`}>
              <View id={id} t={t} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function View({ id, t }: { id: Tab; t: T }) {
  switch (id) {
    case 'chats':
      return (['claude', 'gpt'] as const).map((name) => (
        <section key={name} className="chat" aria-label={name}>
          <header>
            <Agent name={name} />
          </header>
          <p className="mute">{t.chat.you} ›</p>
          <p>{t.chat.ask}</p>
          <p>
            <Agent name={name} /> <span className="mute">›</span>
          </p>
          <p>{t.chat[name]}</p>
          <p className="chat-keep">{t.chat.keep}</p>
          <p className="chat-reply">› {t.chat.reply}</p>
        </section>
      ));
    case 'tasks':
      return (
        <table>
          <thead>
            <tr>
              {t.tasks.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.tasks.rows.map(([kind = '', task, agent = '', state]) => (
              <tr key={task}>
                <td>
                  <Glyph kind={kind} />
                  {task}
                </td>
                <td>
                  <Agent name={agent} />
                </td>
                <td className={`kind-${kind}`}>{state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case 'browser':
      return (
        <>
          <div className="page">
            <p className="page-bar">
              <span className="live">https</span> rfc-editor.org/rfc/rfc9700
            </p>
            <div data-theme="day" className="page-body">
              <h3>{t.browser.page[0]}</h3>
              <p className="mute">{t.browser.page[1]}</p>
              <p className="page-mark">{t.browser.page[2]}</p>
              <p className="page-tag">{t.browser.reading}</p>
            </div>
          </div>
          <div className="page-agent">
            <p>
              <span className="mute">{t.browser.agent} · </span>
              <Agent name="gemini" />
            </p>
            <ul>
              {t.browser.steps.map(([kind = '', step]) => (
                <li key={step} className={`kind-${kind}`}>
                  <Glyph kind={kind} />
                  {step}
                </li>
              ))}
            </ul>
            <p className="chip">{t.browser.control}</p>
            <p className="note">
              <b>{t.browser.blockedTitle}</b> {t.browser.blocked}
            </p>
            <p className="mute">{t.browser.profile}</p>
          </div>
        </>
      );
    case 'skills':
      return (
        <>
          <ul className="skill-list">
            {t.skills.rows.map(([scope, name], i) => (
              <li key={name} data-on={i === 2}>
                <span className="mute">{scope}</span>
                <span>{name}</span>
              </li>
            ))}
            <li className="mute">{t.skills.order}</li>
          </ul>
          <pre className="skill-file">{t.skills.file.join('\n')}</pre>
        </>
      );
    case 'spend':
      return (
        <>
          {t.spend.rows.map(([name, spent, cap, percent, pace]) => (
            <div key={name} className="cap" data-near={Number(percent) > 90}>
              <span>{name}</span>
              <span>
                {spent} <span className="mute">{`${t.spend.of} ${cap}`}</span>
              </span>
              <meter
                min={0}
                max={100}
                high={90}
                value={Number(percent)}
                aria-label={String(name)}
              />
              <span className="mute">{pace}</span>
            </div>
          ))}
          <p className="cap-options">
            <span className="mute">{t.spend.when}</span>
            {t.spend.options.map((o, i) => (
              <span key={o} data-on={i === 0}>
                {i === 0 ? '●' : '○'} {o}
              </span>
            ))}
          </p>
        </>
      );
    case 'approvals':
      return <Approvals t={t.approvals} />;
    case 'permissions':
      return (
        <>
          <table>
            <tbody>
              {t.permissions.rows.map(([name, hint, value, kind]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td className="mute">{hint}</td>
                  <td>
                    <span className={`chip rule-${kind}`}>{value}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">{t.permissions.never}</p>
        </>
      );
  }
}

function Approvals({ t }: { t: T['approvals'] }) {
  const [answer, setAnswer] = useState<'allowed' | 'denied' | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const decide = (a: typeof answer) => {
    setAnswer(a);
    card.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <div ref={card} className="ask" tabIndex={-1} data-answer={answer}>
        <p className={answer ? undefined : 'attention'}>{t.title}</p>
        <p className="mute">{t.who}</p>
        <pre>{t.code.join('\n')}</pre>
        <div className="ask-buttons">
          {answer ? (
            <>
              <p role="status">{answer === 'allowed' ? t.allowed : t.deniedText}</p>
              <button type="button" className="button" onClick={() => decide(null)}>
                {t.reset}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button button-main"
                onClick={() => decide('allowed')}
              >
                {t.allow}
              </button>
              <button type="button" className="button" onClick={() => decide('denied')}>
                {t.deny}
              </button>
            </>
          )}
        </div>
      </div>
      <table>
        <caption>{t.log}</caption>
        <tbody>
          {t.rows.map(([time, agent = '', what, rule]) => (
            <tr key={time}>
              <td className="mute">{time}</td>
              <td>
                <Agent name={agent} />
              </td>
              <td>{what}</td>
              <td className="mute">{rule}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
