import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  arrangement,
  cell,
  fractions,
  MAX_PANELS,
  type Layout,
  type LayoutAction,
  type Tab,
} from './layout';

/** Drag type for a tab: dropped on the panels area it opens in a panel of its own. */
const TAB_DRAG = 'application/x-orquel-tab';
export const panelDomId = (tabId: string) => `panel-${tabId}`;

type TabsProps = {
  layout: Layout;
  dispatch: (a: LayoutAction) => void;
  live: ReadonlySet<string>;
  onNew: () => void;
  onClose: (id: string) => void;
};

/**
 * Open conversations in the title bar. Click shows a tab (in the focused panel, or focuses the panel
 * that has it); middle click or × closes it; ← → move between tabs; a tab can be dragged onto the
 * panels to open it beside the others.
 */
export function Tabs({ layout, dispatch, live, onNew, onClose }: TabsProps) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const focusedTab = layout.panels[layout.focused];
  const title = (tab: Tab) =>
    tab.compare
      ? t('compare.title')
      : (tab.title ?? (tab.conversationId ? t('tabs.loading') : t('chat.newConversation')));

  // The selected tab is always in view: when it changes and when the strip gets narrower.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const reveal = () =>
      el
        .querySelector<HTMLElement>('[aria-selected="true"]')
        ?.closest('.tab')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [focusedTab, layout.tabs.length]);

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      tabs.at(next % tabs.length)?.focus();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      const id = tabs[i]?.dataset.tab;
      if (id) onClose(id);
    }
  };

  return (
    <div className="tabs">
      <div
        ref={strip}
        className="tab-strip"
        role="tablist"
        aria-label={t('tabs.label')}
        onKeyDown={onKey}
      >
        {layout.tabs.map((tab) => {
          const selected = tab.id === focusedTab;
          const onScreen = layout.panels.includes(tab.id);
          const writing = tab.conversationId !== null && live.has(tab.conversationId);
          return (
            <div
              key={tab.id}
              role="presentation"
              className="tab"
              data-selected={selected || undefined}
              data-shown={onScreen || undefined}
            >
              <button
                type="button"
                role="tab"
                className="tab-button"
                data-tab={tab.id}
                aria-selected={selected}
                aria-controls={onScreen ? panelDomId(tab.id) : undefined}
                tabIndex={selected ? 0 : -1}
                title={title(tab)}
                aria-description={t('tabs.keys')}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(TAB_DRAG, tab.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => dispatch({ type: 'selectTab', id: tab.id })}
                onAuxClick={(e) => {
                  if (e.button === 1) onClose(tab.id);
                }}
                onMouseDown={(e) => {
                  // Middle click closes instead of starting Windows' auto-scroll.
                  if (e.button === 1) e.preventDefault();
                }}
              >
                <span
                  aria-hidden="true"
                  className={writing ? 'tab-dot live dot-streaming' : 'tab-dot'}
                >
                  {writing || selected ? '●' : '○'}
                </span>
                <span className="truncate">{title(tab)}</span>
                {writing && <span className="visually-hidden">{t('tabs.writing')}</span>}
              </button>
              {/* Pointer only: a tablist holds tabs alone. From the keyboard, Delete or Ctrl W
                  closes the tab (said in its description). */}
              <span
                aria-hidden="true"
                className="tab-close"
                title={t('tabs.closeHint')}
                onClick={() => onClose(tab.id)}
              >
                ×
              </span>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="tab-new"
        aria-label={t('tabs.new')}
        title={t('tabs.newHint')}
        onClick={onNew}
      >
        +
      </button>
    </div>
  );
}

type PanelsProps = {
  layout: Layout;
  dispatch: (a: LayoutAction) => void;
  /** Draws one tab's chat; `shown` is false for tabs not on a panel (kept mounted, hidden). */
  render: (tab: Tab, shown: boolean, index: number) => ReactNode;
  onDropTab: (id: string, panel: number | null) => void;
};

/**
 * Up to four panels in one grid: side by side, or 2 × 2 when they would get narrower than ~360 px.
 * The lines between them move with the pointer or, focused, with the arrow keys. Every tab's chat
 * is a direct child of the grid, so changing the layout never remounts (or interrupts) one.
 */
export function Panels({ layout, dispatch, render, onDropTab }: PanelsProps) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = layout.panels.length;
  const { cols, rows } = arrangement(n, width);
  const colSizes = fractions(layout.cols, cols);
  const rowSizes = fractions(layout.rows, rows);
  // A 1 px track between panels holds each dividing line.
  const tracks = (sizes: number[]) => sizes.map((f) => `minmax(0, ${f}fr)`).join(' 1px ');
  const style: CSSProperties = {
    gridTemplateColumns: tracks(colSizes),
    gridTemplateRows: tracks(rowSizes),
  };

  const drag = (axis: 'cols' | 'rows', index: number, count: number) => (e: PointerEvent) => {
    const el = area.current;
    if (!el || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => {
      const r = el.getBoundingClientRect();
      const fraction =
        axis === 'cols' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
      dispatch({ type: 'resize', axis, index, fraction, count });
    };
    const target = e.currentTarget as HTMLElement;
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const divider = (axis: 'cols' | 'rows', index: number, sizes: number[], place: CSSProperties) => {
    const at = sizes.slice(0, index + 1).reduce((s, x) => s + x, 0);
    const step = (delta: number) =>
      dispatch({ type: 'resize', axis, index, fraction: at + delta, count: sizes.length });
    return (
      <div
        key={`${axis}-${index}`}
        role="separator"
        tabIndex={0}
        className={axis === 'cols' ? 'divider divider-v' : 'divider divider-h'}
        aria-orientation={axis === 'cols' ? 'vertical' : 'horizontal'}
        aria-label={t(axis === 'cols' ? 'panels.dividerV' : 'panels.dividerH')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at * 100)}
        style={place}
        onPointerDown={drag(axis, index, sizes.length)}
        onDoubleClick={() =>
          dispatch({
            type: 'resize',
            axis,
            index,
            fraction: (index + 1) / sizes.length,
            count: sizes.length,
          })
        }
        onKeyDown={(e) => {
          const back = axis === 'cols' ? 'ArrowLeft' : 'ArrowUp';
          const forward = axis === 'cols' ? 'ArrowRight' : 'ArrowDown';
          if (e.key === back || e.key === forward) {
            e.preventDefault();
            step(e.key === back ? -0.05 : 0.05);
          }
        }}
      />
    );
  };

  const hasTab = (e: DragEvent) => e.dataTransfer.types.includes(TAB_DRAG);
  return (
    <div
      ref={area}
      className="panels"
      data-count={n}
      data-dropping={dropping || undefined}
      style={style}
      onDragOver={(e) => {
        if (!hasTab(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        const id = e.dataTransfer.getData(TAB_DRAG);
        if (!id) return;
        e.preventDefault();
        const panel = (e.target as HTMLElement).closest<HTMLElement>('[data-panel]');
        onDropTab(id, panel ? Number(panel.dataset.panel) : null);
      }}
    >
      {layout.tabs.map((tab) => {
        const index = layout.panels.indexOf(tab.id);
        const shown = index >= 0;
        const c = shown ? cell(index, n, cols) : null;
        return (
          <div
            key={tab.id}
            id={panelDomId(tab.id)}
            className="panel"
            data-panel={shown ? index : undefined}
            data-focused={(n > 1 && index === layout.focused) || undefined}
            hidden={!shown}
            style={
              c
                ? {
                    gridColumn: `${2 * c.col - 1} / span ${2 * c.span - 1}`,
                    gridRow: 2 * c.row - 1,
                  }
                : undefined
            }
            onFocusCapture={() => shown && dispatch({ type: 'focusPanel', index })}
            onPointerDownCapture={() => shown && dispatch({ type: 'focusPanel', index })}
          >
            {render(tab, shown, index)}
          </div>
        );
      })}
      {Array.from({ length: cols - 1 }, (_, j) =>
        // With three panels in 2 × 2 the third spans the bottom row: the line stops above it.
        divider('cols', j, colSizes, {
          gridColumn: 2 * (j + 1),
          gridRow: n === 3 && rows === 2 ? 1 : '1 / -1',
        }),
      )}
      {rows > 1 && divider('rows', 0, rowSizes, { gridRow: 2, gridColumn: '1 / -1' })}
      {dropping && n < MAX_PANELS && (
        <p className="drop-hint" aria-hidden="true">
          {t('panels.dropHint')}
        </p>
      )}
    </div>
  );
}
