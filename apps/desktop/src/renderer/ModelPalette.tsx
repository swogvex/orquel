import type { AccountInfo, ModelInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CAP_COLUMNS, Cap, Legend } from './ProvidersView';
import { formatTokens, providerOf } from './providers';

export type ModelChoice = { accountId: string; model: string; name: string; effort: string | null };

type Group = { account: AccountInfo; models: ModelInfo[] | 'error' | 'loading' };

type Props = {
  open: boolean;
  accounts: AccountInfo[];
  current: ModelChoice | null;
  onChoose: (choice: ModelChoice) => void;
  onClose: () => void;
};

/**
 * Ctrl K: every model of every connected account, with what each can do. Type to filter, arrows to
 * move, Tab to the effort levels (only those the model accepts), Enter to use.
 */
export function ModelPalette({ open, accounts, current, onChoose, onClose }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [query, setQuery] = useState('');
  // null = follow the current model (or the first row) until the user moves.
  const [active, setActive] = useState<number | null>(null);
  const [effort, setEffort] = useState<string | null>(current?.effort ?? null);

  const setGroup = (accountId: string, models: Group['models']) =>
    setGroups((gs) => gs.map((g) => (g.account.id === accountId ? { ...g, models } : g)));

  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) {
      setQuery('');
      setActive(null);
      setEffort(current?.effort ?? null);
      dialog?.showModal();
      setGroups(accounts.map((account) => ({ account, models: 'loading' })));
      for (const account of accounts)
        window.orquel.models.list(account.id).then(
          (models) => setGroup(account.id, models),
          () => setGroup(account.id, 'error'),
        );
    }
    if (!open && dialog?.open) dialog.close();
    // Runs when the palette opens; accounts/current are read at that moment on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const q = query.trim().toLowerCase();
  const rows = groups.flatMap((g) =>
    Array.isArray(g.models)
      ? g.models
          .filter((m) => !q || `${m.name} ${m.id} ${g.account.provider}`.toLowerCase().includes(q))
          .map((m) => ({ account: g.account, model: m }))
      : [],
  );
  const currentRow = rows.findIndex(
    (r) => r.account.id === current?.accountId && r.model.id === current.model,
  );
  const cur = Math.min(active ?? (q || currentRow < 0 ? 0 : currentRow), rows.length - 1);
  const selected = rows[cur];

  useEffect(() => {
    document.getElementById(`${id}-opt-${cur}`)?.scrollIntoView({ block: 'nearest' });
  }, [cur, id]);

  const choose = () => {
    if (!selected) return;
    const e = effort && selected.model.efforts.includes(effort) ? effort : null;
    onChoose({
      accountId: selected.account.id,
      model: selected.model.id,
      name: selected.model.name,
      effort: e,
    });
    ref.current?.close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move !== undefined && rows.length) {
      e.preventDefault();
      setActive((cur + move + rows.length) % rows.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose();
    }
  };

  const multi = (a: AccountInfo) => accounts.filter((x) => x.provider === a.provider).length > 1;
  let index = -1;

  return (
    <dialog ref={ref} className="dialog palette" aria-label={t('palette.title')} onClose={onClose}>
      <div className="palette-input">
        <span aria-hidden="true" className="live">
          ›
        </span>
        <input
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
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd className="mute small">ctrl k</kbd>
      </div>

      <div className="palette-head mute small" aria-hidden="true">
        <span>{t('providers.col.model')}</span>
        <span className="palette-caps">
          {CAP_COLUMNS.map((c) => (
            <abbr key={c} title={t(`providers.col.${c}`)}>
              {t(`palette.capShort.${c}`)}
            </abbr>
          ))}
        </span>
        <span className="num">{t('providers.col.context')}</span>
      </div>

      <div
        id={`${id}-list`}
        role="listbox"
        className="palette-list"
        aria-label={t('palette.title')}
      >
        {groups.map((g) => {
          const meta = providerOf(g.account.provider);
          return (
            <div key={g.account.id} role="group" aria-label={`${meta.name} · ${g.account.alias}`}>
              <p className={`palette-group ${meta.tint}`} aria-hidden="true">
                {meta.name}
                {multi(g.account) && <span className="mute"> · {g.account.alias}</span>}
              </p>
              {g.models === 'loading' && (
                <p className="palette-note mute">{t('palette.loading')}</p>
              )}
              {g.models === 'error' && <p className="palette-note danger">{t('palette.failed')}</p>}
              {Array.isArray(g.models) &&
                g.models
                  .filter(
                    (m) =>
                      !q || `${m.name} ${m.id} ${g.account.provider}`.toLowerCase().includes(q),
                  )
                  .map((m) => {
                    index++;
                    const i = index;
                    const isActive = i === cur;
                    return (
                      <div
                        key={m.id}
                        id={`${id}-opt-${i}`}
                        role="option"
                        aria-selected={isActive}
                        className="palette-row"
                        onMouseMove={() => setActive(i)}
                        onClick={() => {
                          setActive(i);
                          const e = effort && m.efforts.includes(effort) ? effort : null;
                          onChoose({
                            accountId: g.account.id,
                            model: m.id,
                            name: m.name,
                            effort: e,
                          });
                          ref.current?.close();
                        }}
                      >
                        <span className="palette-name">
                          <span aria-hidden="true" className="live palette-mark">
                            {isActive ? '▸' : ''}
                          </span>
                          {m.name}
                        </span>
                        <span className="palette-caps">
                          {CAP_COLUMNS.map((c) => (
                            <span key={c}>
                              <Cap value={m[c]} />
                            </span>
                          ))}
                        </span>
                        <span className="num">{formatTokens(m.contextTokens)}</span>
                      </div>
                    );
                  })}
            </div>
          );
        })}
        {q && !rows.length && <p className="palette-note mute">{t('palette.noMatch')}</p>}
      </div>

      {selected && selected.model.efforts.length > 0 && (
        <fieldset className="palette-effort">
          <legend className="mute">{t('palette.effort')}</legend>
          {[null, ...selected.model.efforts].map((level) => (
            <label key={level ?? 'default'} className="effort-option">
              <input
                type="radio"
                name={`${id}-effort`}
                checked={effort === level}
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
          <span className="mute small palette-effort-note">{t('palette.effortNote')}</span>
        </fieldset>
      )}

      <div className="palette-foot mute small">
        <span>{t('palette.keys')}</span>
        <Legend />
      </div>
    </dialog>
  );
}
