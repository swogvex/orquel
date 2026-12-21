import type { AccountInfo, ModelInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { wrap } from './keyboard';
import { formatUsd, priceFact } from './format';
import { CAP_COLUMNS, Cap, Legend } from './ProvidersView';
import { formatTokens, mainModels, providerOf } from './providers';

export type ModelChoice = { accountId: string; model: string; name: string; effort: string | null };

type Group = { account: AccountInfo; models: ModelInfo[] | 'error' | 'loading' };
type Row = { account: AccountInfo; model: ModelInfo };

type Props = {
  /** Opens the palette each time it changes (0 = not yet). */
  openRequest: number;
  accounts: AccountInfo[];
  current: ModelChoice | null;
  onChoose: (choice: ModelChoice) => void;
};

/**
 * Ctrl K: the models of every connected account with what each can do. Type to filter, arrows or a
 * click to select, Tab to the effort levels (only those the model accepts), Enter / double click /
 * "use" to take it. Click outside, Esc or × closes. Nothing here moves under the pointer: hover only
 * highlights, the effort bar keeps its place, and the list scrolls only when the keyboard moves.
 */
export function ModelPalette({ openRequest, accounts, current, onChoose }: Props) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  // null = follow the current model (or the first row) until the user selects one.
  const [active, setActive] = useState<number | null>(null);
  const [effort, setEffort] = useState<string | null>(current?.effort ?? null);
  // How the selected model's list price compares with the one in use (setting in usage › spend).
  const [priceHints, setPriceHints] = useState(true);

  const setGroup = (accountId: string, models: Group['models']) =>
    setGroups((gs) => gs.map((g) => (g.account.id === accountId ? { ...g, models } : g)));

  useEffect(() => {
    const dialog = ref.current;
    if (openRequest > 0 && !dialog?.open) {
      setQuery('');
      setActive(null);
      setEffort(current?.effort ?? null);
      dialog?.showModal();
      window.orquel.settings.get().then(
        (s) => setPriceHints(s.priceHints),
        () => undefined,
      );
      setGroups(accounts.map((account) => ({ account, models: 'loading' })));
      for (const account of accounts)
        window.orquel.models.list(account.id).then(
          (models) => setGroup(account.id, models),
          () => setGroup(account.id, 'error'),
        );
    }
    // Runs when the palette opens; accounts/current are read at that moment on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const q = query.trim().toLowerCase();
  const visible = (g: Group): ModelInfo[] => {
    if (!Array.isArray(g.models)) return [];
    // Searching looks through every model; otherwise only the main ones unless "show all".
    const list = q || showAll ? g.models : mainModels(g.models, current?.model);
    return list.filter(
      (m) =>
        !q ||
        `${m.name} ${m.id} ${g.account.provider} ${m.free ? `free ${t('palette.free')}` : ''}`
          .toLowerCase()
          .includes(q),
    );
  };
  const rows: Row[] = groups.flatMap((g) =>
    visible(g).map((model) => ({ account: g.account, model })),
  );
  const total = groups.reduce((n, g) => n + (Array.isArray(g.models) ? g.models.length : 0), 0);
  const hidden = total - rows.length;

  const currentRow = rows.findIndex(
    (r) => r.account.id === current?.accountId && r.model.id === current.model,
  );
  const cur = Math.min(active ?? (q || currentRow < 0 ? 0 : currentRow), rows.length - 1);
  const selected = rows[cur];
  const efforts = selected?.model.efforts ?? [];
  const inUse = groups.find((g) => g.account.id === current?.accountId)?.models;
  const inUseModel = Array.isArray(inUse) ? inUse.find((m) => m.id === current?.model) : undefined;
  const fact =
    selected?.model.price &&
    inUseModel?.price &&
    selected.model !== inUseModel &&
    !providerOf(selected.account.provider).cli
      ? priceFact(selected.model.price, inUseModel.price)
      : null;

  const choose = (row = selected) => {
    if (!row) return;
    const e = effort && row.model.efforts.includes(effort) ? effort : null;
    onChoose({ accountId: row.account.id, model: row.model.id, name: row.model.name, effort: e });
    ref.current?.close();
  };

  /** Keyboard moves keep the selected row in view; the pointer never scrolls the list. */
  const moveTo = (i: number) => {
    setActive(i);
    requestAnimationFrame(() =>
      document.getElementById(`${id}-opt-${i}`)?.scrollIntoView({ block: 'nearest' }),
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const move = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (move !== undefined && rows.length) {
      e.preventDefault();
      moveTo(Math.max(0, Math.min(rows.length - 1, cur + move)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !query && efforts.length) {
      // With an empty search there is no text to move through, so ← → change the effort.
      e.preventDefault();
      const levels = [null, ...efforts];
      const at = Math.max(0, levels.indexOf(effort && efforts.includes(effort) ? effort : null));
      setEffort(levels[wrap(at, e.key === 'ArrowRight' ? 1 : -1, levels.length)] ?? null);
    }
  };

  /** List price per 1M tokens, "input / output"; plans and unpriced models say so instead. */
  const priceOf = (a: AccountInfo, m: ModelInfo) => {
    if (providerOf(a.provider).cli) return t('palette.price.plan');
    if (!m.price) return t('palette.price.unknown');
    const n = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 3 });
    return `${n.format(m.price.input)} / ${n.format(m.price.output)}`;
  };
  /** Nothing to compare: what is known about the selected model's price, said plainly. */
  const priceLine = ({ account, model }: Row) =>
    providerOf(account.provider).cli
      ? t('palette.fact.plan', { name: model.name })
      : model.price
        ? t('palette.fact.price', {
            name: model.name,
            input: formatUsd(model.price.input, i18n.language),
            output: formatUsd(model.price.output, i18n.language),
          })
        : t('palette.fact.unknown', { name: model.name });
  /** "gemma3:270m, 268M · tools, reasoning · 33k context": what a screen reader needs, once. */
  const optionLabel = (a: AccountInfo, m: ModelInfo) => {
    const yes = CAP_COLUMNS.filter((c) => m[c] === 'supported').map((c) => t(`providers.col.${c}`));
    return [
      [m.name, m.params, m.free ? t('palette.free') : null].filter(Boolean).join(', '),
      yes.length ? yes.join(', ') : t('palette.noCaps'),
      `${formatTokens(m.contextTokens)} ${t('providers.col.context')}`,
      `${t('palette.price.label')}: ${priceOf(a, m)}`,
    ].join(' · ');
  };
  const multi = (a: AccountInfo) => accounts.filter((x) => x.provider === a.provider).length > 1;
  let index = -1;

  return (
    <dialog
      ref={ref}
      className="dialog palette"
      aria-labelledby={`${id}-title`}
      onClose={() => {
        // Every way of closing (Esc, ×, outside, choosing) leaves it clean for the next opening.
        setQuery('');
        setActive(null);
        setShowAll(false);
      }}
      // Click on the backdrop (outside the box) closes, like Esc and the × button.
      onClick={(e) => isBackdropClick(e) && ref.current?.close()}
    >
      <h1 id={`${id}-title`} className="visually-hidden">
        {t('palette.title')}
      </h1>
      <div className="palette-input">
        <span aria-hidden="true" className="live">
          ›
        </span>
        <input
          ref={input}
          className="field field-bare"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={selected ? `${id}-opt-${cur}` : undefined}
          aria-label={t('palette.title')}
          placeholder={t('palette.placeholder')}
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(null);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd className="kbd">ctrl k</kbd>
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => ref.current?.close()}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div
        id={`${id}-list`}
        role="listbox"
        className="palette-list"
        aria-label={t('palette.title')}
      >
        {/* Inside the scroller, so its columns always line up with the rows below. */}
        <div className="palette-row palette-head" aria-hidden="true">
          <span>{t('providers.col.model')}</span>
          {CAP_COLUMNS.map((c) => (
            <abbr key={c} className="palette-cap" title={t(`providers.col.${c}`)}>
              {t(`palette.capShort.${c}`)}
            </abbr>
          ))}
          <span className="num">{t('providers.col.context')}</span>
          <span className="num" title={t('palette.price.label')}>
            {t('palette.price.head')}
          </span>
        </div>
        {groups.map((g) => {
          const meta = providerOf(g.account.provider);
          const models = visible(g);
          // While searching, a provider with no match (and nothing loading) is left out.
          if (q && !models.length && Array.isArray(g.models)) return null;
          return (
            <div key={g.account.id} role="group" aria-label={`${meta.name} · ${g.account.alias}`}>
              <p className={`palette-group ${meta.tint}`} aria-hidden="true">
                {meta.name}
                {(multi(g.account) || meta.address === 'custom') && (
                  <span className="mute"> · {g.account.alias}</span>
                )}
              </p>
              {g.models === 'loading' && (
                <p className="palette-note mute">{t('palette.loading')}</p>
              )}
              {g.models === 'error' && <p className="palette-note danger">{t('palette.failed')}</p>}
              {Array.isArray(g.models) && !g.models.length && (
                <p className="palette-note mute">
                  {meta.local ? t('palette.noLocalModels') : t('providers.detail.noModels')}
                </p>
              )}
              {models.map((m) => {
                index++;
                const i = index;
                return (
                  <div
                    key={m.id}
                    id={`${id}-opt-${i}`}
                    role="option"
                    aria-selected={i === cur}
                    className="palette-row"
                    title={m.id}
                    aria-label={optionLabel(g.account, m)}
                    // Keep the focus in the search box so arrows and Enter keep working.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setActive(i)}
                    onDoubleClick={() => choose({ account: g.account, model: m })}
                  >
                    <span className="palette-name">
                      <span aria-hidden="true" className="live palette-mark">
                        {i === cur ? '▸' : ''}
                      </span>
                      <span className="truncate">{m.name}</span>
                      {m.params && <span className="mute palette-params">{m.params}</span>}
                      {m.free && <span className="tag">{t('palette.free')}</span>}
                    </span>
                    {CAP_COLUMNS.map((c) => (
                      <span key={c} className="palette-cap">
                        <Cap value={m[c]} />
                      </span>
                    ))}
                    <span className="num">{formatTokens(m.contextTokens)}</span>
                    <span className={`num truncate${m.price ? '' : ' mute'}`}>
                      {priceOf(g.account, m)}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
        {q && !rows.length && <p className="palette-note mute">{t('palette.noMatch')}</p>}
      </div>

      {/* One fixed line while the setting is on, filled or not, so the effort bar never moves. */}
      {priceHints && (
        <p className="palette-fact small">
          {fact && inUseModel && selected ? (
            <>
              {t(`palette.fact.${fact.key}`, {
                name: selected.model.name,
                current: inUseModel.name,
                n: fact.n,
              })}
              <span className="mute"> · {t('palette.fact.note')}</span>
            </>
          ) : selected ? (
            <span className="mute">{priceLine(selected)}</span>
          ) : (
            '\u00a0'
          )}
        </p>
      )}
      {/* Always present with one fixed height, so nothing above or below it ever jumps. */}
      <div className="palette-effort">
        <span id={`${id}-effort`} className="palette-effort-label mute">
          {t('palette.effort')}
        </span>
        {efforts.length ? (
          <div role="radiogroup" aria-labelledby={`${id}-effort`} className="effort-options">
            {[null, ...efforts].map((level) => (
              <label key={level ?? 'default'} className="effort-option">
                <input
                  type="radio"
                  name={`${id}-effort`}
                  checked={level === null ? !efforts.includes(effort ?? '') : effort === level}
                  onChange={() => setEffort(level)}
                  onKeyDown={(e) => e.key === 'Enter' && choose()}
                />
                <span>
                  {level === null
                    ? t('palette.levels.default')
                    : t(`palette.levels.${level}`, { defaultValue: level })}
                </span>
              </label>
            ))}
          </div>
        ) : (
          <span className="mute">{t('palette.noEffort')}</span>
        )}
      </div>

      {/* Help on the left (keys, then the legend), actions on the right, centred on both lines. */}
      <div className="palette-foot">
        <div className="palette-help mute small">
          <span>{t('palette.keys')}</span>
          <Legend />
        </div>
        <div className="palette-foot-actions">
          {!q && (hidden > 0 || showAll) && (
            <button
              type="button"
              className="button button-small"
              aria-pressed={showAll}
              onClick={() => {
                setShowAll((v) => !v);
                setActive(null);
                input.current?.focus();
              }}
            >
              {showAll ? t('palette.showMain') : t('palette.showAll', { count: hidden })}
            </button>
          )}
          <button
            type="button"
            className="button button-small button-primary"
            disabled={!selected}
            onClick={() => choose()}
          >
            {t('palette.use')} <span aria-hidden="true">↵</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
