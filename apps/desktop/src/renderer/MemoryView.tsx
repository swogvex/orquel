import {
  MAX_MEMORY_CHARS,
  MAX_MEMORY_FACT,
  MAX_MEMORY_FACTS,
  type MemoryFact,
  type MemoryView as Memory,
  type ProviderId,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { formatWhen } from './format';
import { arrowFocus } from './keyboard';
import { askLicence, useGate } from './access';
import { PROVIDERS } from './providers';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: Memory };
const PROBLEMS = ['too-many', 'too-big', 'not-found'] as const;
const problemOf = (error: unknown) => PROBLEMS.find((c) => String(error).includes(c)) ?? 'failed';

/**
 * Memory: facts the user writes once, sent only in chats of projects that turn it on ([p]), never to
 * a provider unticked here, and always shown under the answers that used them.
 */
export function MemoryView() {
  const { free } = useGate();
  const { t, i18n } = useTranslation();
  const id = useId();
  const [memory, setMemory] = useState<Load>({ state: 'loading' });
  const [message, setMessage] = useState({ text: '', error: false });
  const [editing, setEditing] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<MemoryFact | null>(null);

  const load = useCallback(() => {
    window.orquel.memory.list().then(
      (data) => setMemory({ state: 'ok', data }),
      () => setMemory({ state: 'error' }),
    );
  }, []);
  useEffect(load, [load]);

  const say = (text: string, error = false) => setMessage({ text, error });
  const facts = memory.state === 'ok' ? memory.data.facts : [];
  const used = facts.reduce((n, f) => n + f.text.length, 0);
  const full = facts.length >= MAX_MEMORY_FACTS || used >= MAX_MEMORY_CHARS;
  /** Saves a new fact (no id) or a change; resolves true when kept. */
  const save = async (text: string, factId?: string) => {
    if (free && !factId) {
      askLicence();
      return false;
    }
    return window.orquel.memory.save({ ...(factId ? { id: factId } : {}), text }).then(
      () => {
        say(t(factId ? 'memory.saved' : 'memory.added'));
        load();
        return true;
      },
      (error: unknown) => {
        say(t(`memory.problem.${problemOf(error)}`), true);
        return false;
      },
    );
  };
  const exclude = (provider: ProviderId, excluded: boolean) => {
    // The box follows the click at once; a save that fails puts it back.
    setMemory((m) =>
      m.state === 'ok'
        ? {
            state: 'ok',
            data: {
              ...m.data,
              excluded: excluded
                ? [...m.data.excluded, provider]
                : m.data.excluded.filter((p) => p !== provider),
            },
          }
        : m,
    );
    window.orquel.memory.setExcluded(provider, excluded).then(
      (data) => setMemory({ state: 'ok', data }),
      () => {
        say(t('memory.problem.failed'), true);
        load();
      },
    );
  };

  return (
    <div className="settings-column settings-column-wide skills-page memory-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('memory.title')}</h1>
          <p className="page-subtitle">{t('memory.subtitle')}</p>
        </div>
      </header>

      <div className="page-grid">
        <section className="page-main skills-main" aria-labelledby={`${id}-list`}>
          <div className="section-head">
            <h2 id={`${id}-list`} className="section-title">
              {t('memory.listTitle')}
              {memory.state === 'ok' && (
                <span className="mute small">
                  {' · '}
                  {t('memory.usage', {
                    count: facts.length,
                    max: MAX_MEMORY_FACTS,
                    used: used.toLocaleString(i18n.language),
                    total: MAX_MEMORY_CHARS.toLocaleString(i18n.language),
                  })}
                </span>
              )}
            </h2>
            <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
              {message.text}
            </p>
          </div>
          {memory.state === 'ok' && (
            <FactEditor
              clearOnSave
              label={t('memory.newLabel')}
              placeholder={t('memory.newPlaceholder')}
              submit={t('memory.add')}
              room={MAX_MEMORY_CHARS - used}
              disabled={full}
              onSave={(text) => save(text)}
            />
          )}
          {full && <p className="attention small memory-full">{t('memory.full')}</p>}
          {memory.state === 'loading' ? (
            <p className="list-state" aria-busy="true">
              {t('memory.loading')}
            </p>
          ) : memory.state === 'error' ? (
            <div className="list-state">
              <p className="danger">{t('memory.error')}</p>
              <button type="button" className="button" onClick={load}>
                {t('common.retry')}
              </button>
            </div>
          ) : facts.length === 0 ? (
            <div className="list-state">
              <p>{t('memory.empty')}</p>
              <p className="mute small">{t('memory.emptyExample')}</p>
            </div>
          ) : (
            <ul className="memory-list" onKeyDown={(e) => arrowFocus(e)}>
              {facts.map((f) =>
                editing === f.id ? (
                  <li key={f.id} className="memory-row memory-row-editing">
                    <FactEditor
                      label={t('memory.editLabel')}
                      initial={f.text}
                      submit={t('memory.save')}
                      room={MAX_MEMORY_CHARS - used + f.text.length}
                      onSave={(text) =>
                        save(text, f.id).then((ok) => {
                          if (ok) setEditing(null);
                          return ok;
                        })
                      }
                      onCancel={() => setEditing(null)}
                    />
                  </li>
                ) : (
                  <li key={f.id} className="memory-row">
                    <span className="memory-text">{f.text}</span>
                    <span className="mute small nowrap memory-when">
                      {formatWhen(f.updatedAt, i18n.language, t)}
                    </span>
                    <span className="memory-actions">
                      <button
                        type="button"
                        className="button button-small"
                        aria-label={t('memory.editFact', { text: f.text })}
                        onClick={() => setEditing(f.id)}
                      >
                        {t('memory.edit')}
                      </button>
                      <button
                        type="button"
                        className="button button-small"
                        aria-label={t('memory.removeFact', { text: f.text })}
                        onClick={() => setToRemove(f)}
                      >
                        {t('memory.remove')}
                      </button>
                    </span>
                  </li>
                ),
              )}
            </ul>
          )}
        </section>

        <div className="page-side">
          <section className="skill-card" aria-labelledby={`${id}-where`}>
            <h2 id={`${id}-where`} className="section-title">
              {t('memory.where.title')}
            </h2>
            <p className="mute">{t('memory.where.body')}</p>
            <p className="mute small">{t('memory.where.shown')}</p>
          </section>
          {memory.state === 'ok' && (
            <fieldset className="skill-card memory-providers">
              <legend className="section-title">{t('memory.providers.title')}</legend>
              <p className="mute small">{t('memory.providers.body')}</p>
              <div className="memory-provider-list">
                {PROVIDERS.map((p) => {
                  const off = memory.data.excluded.includes(p.id);
                  return (
                    <label key={p.id} className="check memory-provider">
                      <input
                        type="checkbox"
                        checked={!off}
                        onChange={(e) => exclude(p.id, !e.target.checked)}
                      />
                      <span className="truncate" title={p.name}>
                        {p.name}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={toRemove !== null}
        title={t('memory.removeDialog.title')}
        confirmLabel={t('memory.removeDialog.confirm')}
        onConfirm={() =>
          toRemove
            ? window.orquel.memory.remove(toRemove.id).then(() => {
                say(t('memory.removed'));
                setToRemove(null);
                load();
              })
            : Promise.resolve()
        }
        onClose={() => setToRemove(null)}
      >
        <p className="memory-quote">{toRemove?.text}</p>
        <p>{t('memory.removeDialog.body')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** One fact being written: a counter that turns amber near the limit, Enter saves, Esc cancels. */
function FactEditor({
  label,
  placeholder,
  initial = '',
  submit,
  room,
  disabled = false,
  clearOnSave = false,
  onSave,
  onCancel,
}: {
  label: string;
  placeholder?: string;
  initial?: string;
  submit: string;
  /** Characters left for the whole memory, this fact included. */
  room: number;
  disabled?: boolean;
  /** Empty again once saved (a new fact); never before, so nothing typed meanwhile is lost. */
  clearOnSave?: boolean;
  /** Resolves true when kept. */
  onSave: (text: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const length = text.trim().length;
  const max = Math.min(MAX_MEMORY_FACT, room);
  const over = length > max;
  const valid = length > 0 && !over && text.trim() !== initial;
  const send = () => {
    if (!valid || busy) return;
    setBusy(true);
    const sent = text;
    void onSave(sent.trim())
      .then((ok) => ok && clearOnSave && setText((now) => (now === sent ? '' : now)))
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="memory-editor"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="visually-hidden" htmlFor={`${id}-text`}>
        {label}
      </label>
      <textarea
        id={`${id}-text`}
        className="field memory-field"
        rows={1}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={over}
        aria-describedby={`${id}-count`}
        autoFocus={initial !== ''}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          } else if (e.key === 'Escape' && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="memory-editor-row">
        <span
          id={`${id}-count`}
          className={over ? 'small danger' : length > max * 0.9 ? 'small attention' : 'small mute'}
        >
          {t('memory.count', { length, max })}
        </span>
        <span className="memory-editor-actions">
          {onCancel && (
            <button type="button" className="button button-small" onClick={onCancel}>
              {t('common.cancel')}
            </button>
          )}
          <button
            type="submit"
            className="button button-small button-primary"
            disabled={!valid || busy || disabled}
          >
            {submit}
          </button>
        </span>
      </div>
    </form>
  );
}
