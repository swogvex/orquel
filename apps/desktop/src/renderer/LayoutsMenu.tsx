import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { arrowFocus } from './keyboard';
import {
  loadTemplates,
  MAX_TEMPLATES,
  saveTemplates,
  templateOf,
  type Layout,
  type LayoutAction,
  type Template,
} from './layout';

/**
 * "layouts" in the title bar: apply a saved layout (it opens new conversations in that shape),
 * save the current one under a name, or delete one. Saved per PC.
 */
export function LayoutsMenu({
  layout,
  dispatch,
}: {
  layout: Layout;
  dispatch: (a: LayoutAction) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [templates, setTemplates] = useState<Template[]>(loadTemplates);
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const store = (list: Template[]) => {
    setTemplates(list);
    saveTemplates(list);
  };
  const show = () => {
    flushSync(() => setOpen(true));
    const source = trigger.current;
    if (source) menu.current?.showPopover({ source });
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
  };
  const run = (act: () => void) => {
    menu.current?.hidePopover();
    act();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="title-tool"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? menu.current?.hidePopover() : show())}
      >
        {t('layouts.title')} <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={menu}
        popover="auto"
        className="menu"
        onToggle={(e) => {
          if (e.newState !== 'closed') return;
          setOpen(false);
          if (menu.current?.contains(document.activeElement)) trigger.current?.focus();
        }}
      >
        <div
          role="menu"
          aria-label={t('layouts.title')}
          onKeyDown={(e) => {
            arrowFocus(e);
            if (e.key === 'Tab') menu.current?.hidePopover();
          }}
        >
          {open && (
            <>
              {templates.map((tpl) => (
                <button
                  key={`use-${tpl.name}`}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
                  onClick={() => run(() => dispatch({ type: 'applyTemplate', template: tpl }))}
                >
                  <span className="truncate">{tpl.name}</span>
                  <span className="menu-hint mute small" aria-hidden="true">
                    {t('layouts.panels', { count: tpl.panels.length })}
                  </span>
                </button>
              ))}
              {templates.length > 0 && <hr className="menu-separator" />}
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={templates.length >= MAX_TEMPLATES}
                onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
                onClick={() => run(() => setNaming(true))}
              >
                {t('layouts.save')}
              </button>
              {templates.length > 0 && <hr className="menu-separator" />}
              {templates.map((tpl) => (
                <button
                  key={`delete-${tpl.name}`}
                  type="button"
                  role="menuitem"
                  className="menu-item danger"
                  onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
                  onClick={() => run(() => store(templates.filter((x) => x !== tpl)))}
                >
                  {t('layouts.delete', { name: tpl.name })}
                </button>
              ))}
            </>
          )}
        </div>
      </div>
      <NameDialog
        open={naming}
        id={id}
        taken={templates.map((x) => x.name)}
        onSave={(name) => {
          const tpl = templateOf(layout, name);
          store([tpl, ...templates.filter((x) => x.name !== tpl.name)]);
          setNaming(false);
        }}
        onClose={() => setNaming(false)}
      />
    </>
  );
}

/** Asks for the layout's name; Enter saves, Esc / × / a click outside cancels. */
function NameDialog({
  open,
  id,
  taken,
  onSave,
  onClose,
}: {
  open: boolean;
  id: string;
  taken: string[];
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) {
      setName('');
      dialog?.showModal();
      // Dialogs open in their first field.
      input.current?.focus();
    }
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  const clean = name.trim();
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={`${id}-name-title`}
      onClick={(e) => isBackdropClick(e) && ref.current?.close()}
      onClose={onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) onSave(clean);
        }}
      >
        <div className="dialog-top">
          <h1 id={`${id}-name-title`} className="dialog-title">
            {t('layouts.nameTitle')}
          </h1>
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
        <div className="dialog-body">
          <label htmlFor={`${id}-name`} className="field-label">
            {t('layouts.nameLabel')}
          </label>
          <input
            ref={input}
            id={`${id}-name`}
            className="field"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p className="mute small" role="status">
            {taken.includes(clean) ? t('layouts.replaces') : t('layouts.nameHint')}
          </p>
        </div>
        <div className="dialog-actions">
          <span className="dialog-status" />
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={!clean}>
            {t('layouts.saveButton')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
