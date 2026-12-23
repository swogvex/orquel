import { ArtifactRef } from '@orquel/ipc-contract';
import type { ModelChoice } from './ModelPalette';

/** One open conversation in the title bar. A tab with no conversation is a new one, not saved yet. */
export type Tab = {
  id: string;
  conversationId: string | null;
  /** The id the new conversation gets with its first message; fresh for every new conversation. */
  draftKey: string;
  title: string | null;
  /** Each tab talks to its own model. */
  choice: ModelChoice | null;
  /** A compare tab: the models side by side (2–4), blind mode, and where it started from. */
  compare?: Compare | undefined;
  /** An artifact tab: an HTML or Markdown block of a saved answer. */
  artifact?: ArtifactRef | undefined;
};

export type Compare = { models: ModelChoice[]; blind: boolean; source: string | null };
export const MAX_COMPARED_MODELS = 4;

/**
 * Tabs, the panels that show them (1 to 4, each one a tab), which panel has the focus, the column
 * and row sizes (fractions) and focus mode. Every tab not on a panel stays mounted, hidden, so an
 * answer it is writing keeps going.
 */
export type Layout = {
  tabs: Tab[];
  panels: string[];
  focused: number;
  cols: number[];
  rows: number[];
  focus: boolean;
};

export const MAX_PANELS = 4;
/** A panel never gets narrower or shorter than this share of the area. */
export const MIN_FRACTION = 0.2;

const uuid = () => crypto.randomUUID();
export const newTab = (choice: ModelChoice | null, conversationId: string | null = null): Tab => ({
  id: uuid(),
  conversationId,
  draftKey: uuid(),
  title: null,
  choice,
});

export function initialLayout(choice: ModelChoice | null, conversationId: string | null): Layout {
  const tab = newTab(choice, conversationId);
  return { tabs: [tab], panels: [tab.id], focused: 0, cols: [1], rows: [1], focus: false };
}

/** Columns and rows for `n` panels: side by side while each keeps ~360 px, else a 2 × 2 grid. */
export function arrangement(n: number, width: number): { cols: number; rows: number } {
  if (n <= 1) return { cols: 1, rows: 1 };
  if (n === 2) return { cols: 2, rows: 1 };
  if (n === 3 && width >= 3 * 360) return { cols: 3, rows: 1 };
  return { cols: 2, rows: 2 };
}

/** Grid cell (1-based column, row, column span) of panel `i`; a third panel alone spans the row. */
export function cell(i: number, n: number, cols: number) {
  const col = (i % cols) + 1;
  const row = Math.floor(i / cols) + 1;
  const span = n === 3 && cols === 2 && i === 2 ? 2 : 1;
  return { col, row, span };
}

/** `sizes` if it has `count` fractions, else equal ones. */
export const fractions = (sizes: number[], count: number) =>
  sizes.length === count ? sizes : Array.from({ length: count }, () => 1 / count);

export type LayoutAction =
  | { type: 'open'; conversationId: string; inNewTab?: boolean | undefined }
  | { type: 'newTab'; choice: ModelChoice | null }
  | { type: 'selectTab'; id: string }
  | { type: 'cycleTab'; step: 1 | -1 }
  | { type: 'closeTab'; id: string; choice: ModelChoice | null }
  | { type: 'split'; id?: string; choice: ModelChoice | null }
  | { type: 'closePanel'; index: number }
  /** Free mode: only the focused panel stays; the other tabs wait in the strip. */
  | { type: 'onePanel' }
  | { type: 'focusPanel'; index: number }
  | { type: 'setConversation'; tabId: string; conversationId: string | null }
  | { type: 'setTitle'; tabId: string; title: string | null }
  | { type: 'setChoice'; tabId: string; choice: ModelChoice | null }
  | { type: 'resize'; axis: 'cols' | 'rows'; index: number; fraction: number; count: number }
  | { type: 'toggleFocus' }
  | { type: 'gone'; conversationId: string }
  | { type: 'renamed'; conversationId: string; title: string }
  | { type: 'applyTemplate'; template: Template }
  | { type: 'openCompare'; source: string | null; choice: ModelChoice | null }
  | { type: 'setCompare'; tabId: string; compare: Compare }
  | { type: 'kept'; tabId: string; conversationId: string; choice: ModelChoice }
  | { type: 'openArtifact'; artifact: ArtifactRef };

const patchTab = (l: Layout, id: string, patch: Partial<Tab>): Layout => ({
  ...l,
  tabs: l.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
});
/** Shows tab `id`: focuses the panel that has it, or puts it in the focused panel. */
const show = (l: Layout, id: string): Layout => {
  const at = l.panels.indexOf(id);
  if (at >= 0) return { ...l, focused: at };
  return { ...l, panels: l.panels.map((p, i) => (i === l.focused ? id : p)) };
};
const fresh = (): Partial<Tab> => ({ conversationId: null, draftKey: uuid(), title: null });

export function layoutReducer(l: Layout, a: LayoutAction): Layout {
  switch (a.type) {
    case 'open': {
      const existing = l.tabs.find((t) => t.conversationId === a.conversationId);
      if (existing) return show(l, existing.id);
      const focusedTab = l.panels[l.focused];
      // A compare or artifact tab is not a conversation: the conversation opens beside it.
      const comparing = l.tabs.some((t) => t.id === focusedTab && (t.compare || t.artifact));
      if (!a.inNewTab && !comparing && focusedTab)
        return patchTab(l, focusedTab, { conversationId: a.conversationId, title: null });
      const choice = l.tabs.find((t) => t.id === focusedTab)?.choice ?? null;
      const tab = newTab(choice, a.conversationId);
      return show({ ...l, tabs: [...l.tabs, tab] }, tab.id);
    }
    case 'newTab': {
      const tab = newTab(a.choice);
      return show({ ...l, tabs: [...l.tabs, tab] }, tab.id);
    }
    case 'selectTab':
      return l.tabs.some((t) => t.id === a.id) ? show(l, a.id) : l;
    case 'cycleTab': {
      const current = l.tabs.findIndex((t) => t.id === l.panels[l.focused]);
      const next = l.tabs[(current + a.step + l.tabs.length) % l.tabs.length];
      return next ? show(l, next.id) : l;
    }
    case 'closeTab': {
      const index = l.tabs.findIndex((t) => t.id === a.id);
      if (index < 0) return l;
      const tabs = l.tabs.filter((t) => t.id !== a.id);
      // The last tab closing leaves one new conversation, never an empty window.
      if (!tabs.length) return initialLayout(a.choice, null);
      const at = l.panels.indexOf(a.id);
      if (at < 0) return { ...l, tabs };
      // Its panel shows the neighbouring tab that is not on screen yet, or closes.
      const hidden = tabs.filter((t) => !l.panels.includes(t.id));
      const neighbour = hidden.find((t) => l.tabs.indexOf(t) > index) ?? hidden[hidden.length - 1];
      if (neighbour)
        return { ...l, tabs, panels: l.panels.map((p) => (p === a.id ? neighbour.id : p)) };
      return { ...layoutReducer(l, { type: 'closePanel', index: at }), tabs };
    }
    case 'split': {
      if (l.panels.length >= MAX_PANELS) return l;
      if (a.id && l.panels.includes(a.id)) return show(l, a.id);
      const id = a.id ?? l.tabs.find((t) => !l.panels.includes(t.id))?.id;
      const tab = id ? null : newTab(a.choice);
      const tabs = tab ? [...l.tabs, tab] : l.tabs;
      const panels = [...l.panels, id ?? tab?.id ?? ''];
      return { ...l, tabs, panels, focused: panels.length - 1 };
    }
    case 'onePanel': {
      const id = l.panels[l.focused] ?? l.panels[0];
      return l.panels.length > 1 && id ? { ...l, panels: [id], focused: 0 } : l;
    }
    case 'closePanel': {
      if (l.panels.length <= 1 || !l.panels[a.index]) return l;
      const panels = l.panels.filter((_, i) => i !== a.index);
      const focused = Math.min(a.index < l.focused ? l.focused - 1 : l.focused, panels.length - 1);
      return { ...l, panels, focused };
    }
    case 'focusPanel':
      return a.index >= 0 && a.index < l.panels.length && a.index !== l.focused
        ? { ...l, focused: a.index }
        : l;
    case 'setConversation':
      return patchTab(
        l,
        a.tabId,
        a.conversationId === null ? fresh() : { conversationId: a.conversationId },
      );
    case 'setTitle':
      return patchTab(l, a.tabId, { title: a.title });
    case 'setChoice':
      return patchTab(l, a.tabId, { choice: a.choice });
    case 'resize': {
      // Moves the line after track `index`; both neighbours keep at least MIN_FRACTION.
      const sizes = [...fractions(l[a.axis], a.count)];
      const before = sizes.slice(0, a.index).reduce((s, x) => s + x, 0);
      const pair = (sizes[a.index] ?? 0) + (sizes[a.index + 1] ?? 0);
      const left = Math.min(Math.max(a.fraction - before, MIN_FRACTION), pair - MIN_FRACTION);
      sizes[a.index] = left;
      sizes[a.index + 1] = pair - left;
      return { ...l, [a.axis]: sizes };
    }
    case 'toggleFocus':
      return { ...l, focus: !l.focus };
    case 'gone':
      return {
        ...l,
        tabs: l.tabs.map((t) => (t.conversationId === a.conversationId ? { ...t, ...fresh() } : t)),
      };
    case 'applyTemplate': {
      // New conversations in the template's shape; the tabs already open stay in the strip.
      const tabs = a.template.panels.map((choice) => newTab(choice));
      return {
        ...l,
        tabs: [...l.tabs, ...tabs],
        panels: tabs.map((t) => t.id),
        focused: 0,
        cols: a.template.cols,
        rows: a.template.rows,
        focus: a.template.focus,
      };
    }
    case 'openCompare': {
      const tab: Tab = {
        ...newTab(a.choice),
        compare: { models: a.choice ? [a.choice] : [], blind: false, source: a.source },
      };
      return show({ ...l, tabs: [...l.tabs, tab] }, tab.id);
    }
    case 'openArtifact': {
      const { messageId, index } = a.artifact;
      const existing = l.tabs.find(
        (t) => t.artifact?.messageId === messageId && t.artifact.index === index,
      );
      if (existing) return show(l, existing.id);
      const tab: Tab = { ...newTab(null), artifact: { messageId, index } };
      return show({ ...l, tabs: [...l.tabs, tab] }, tab.id);
    }
    case 'setCompare':
      return patchTab(l, a.tabId, { compare: a.compare });
    case 'kept':
      // The compare tab becomes the conversation the answer went to, with that answer's model.
      // If it was open in another tab, that one (without the new answer) closes.
      return l.tabs
        .filter((t) => t.conversationId === a.conversationId && t.id !== a.tabId)
        .reduce(
          (now, t) => layoutReducer(now, { type: 'closeTab', id: t.id, choice: a.choice }),
          patchTab(l, a.tabId, {
            compare: undefined,
            conversationId: a.conversationId,
            choice: a.choice,
            title: null,
          }),
        );
    case 'renamed':
      return {
        ...l,
        tabs: l.tabs.map((t) =>
          t.conversationId === a.conversationId ? { ...t, title: a.title } : t,
        ),
      };
  }
}

// ── session: the layout is kept per PC and comes back at the next start ──

const SESSION_KEY = 'orquel.workspace';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isFractions = (v: unknown, max: number): v is number[] =>
  Array.isArray(v) &&
  v.length <= max &&
  v.every((x) => typeof x === 'number' && x >= MIN_FRACTION && x <= 1);
const toChoice = (v: unknown): ModelChoice | null => {
  const c = v as Partial<ModelChoice> | null;
  return c &&
    isText(c.accountId, 100) &&
    isText(c.model, 200) &&
    isText(c.name, 200) &&
    (c.effort === null || isText(c.effort, 16))
    ? { accountId: c.accountId, model: c.model, name: c.name, effort: c.effort }
    : null;
};

const toArtifact = (v: unknown) => ArtifactRef.safeParse(v).data;

const toCompare = (v: unknown): Compare | undefined => {
  const c = v as Partial<Record<keyof Compare, unknown>> | null | undefined;
  if (!c || !Array.isArray(c.models)) return undefined;
  return {
    models: c.models
      .map(toChoice)
      .filter((m): m is ModelChoice => m !== null)
      .slice(0, MAX_COMPARED_MODELS),
    blind: c.blind === true,
    source: isId(c.source) ? c.source : null,
  };
};

/** The saved layout, or null when missing or not valid (then the app starts with one tab). */
export function parseSession(raw: unknown): Layout | null {
  const s = raw as Partial<Record<keyof Layout, unknown>> | null;
  if (!s || !Array.isArray(s.tabs) || !Array.isArray(s.panels)) return null;
  const tabs: Tab[] = [];
  for (const t of s.tabs.slice(0, 50) as Partial<Record<keyof Tab, unknown>>[]) {
    if (!isId(t.id) || !isId(t.draftKey)) return null;
    if (t.conversationId !== null && !isId(t.conversationId)) return null;
    tabs.push({
      id: t.id,
      conversationId: t.conversationId,
      draftKey: t.draftKey,
      title: null,
      choice: toChoice(t.choice),
      compare: toCompare(t.compare),
      artifact: toArtifact(t.artifact),
    });
  }
  const ids = new Set(tabs.map((t) => t.id));
  const panels = [...new Set(s.panels.filter(isId))].filter((p) => ids.has(p)).slice(0, MAX_PANELS);
  if (!tabs.length || !panels.length || ids.size !== tabs.length) return null;
  const focused = typeof s.focused === 'number' ? Math.trunc(s.focused) : 0;
  return {
    tabs,
    panels,
    focused: Math.min(Math.max(focused, 0), panels.length - 1),
    cols: isFractions(s.cols, 3) ? s.cols : [],
    rows: isFractions(s.rows, 2) ? s.rows : [],
    focus: s.focus === true,
  };
}

export function loadSession(): Layout | null {
  try {
    return parseSession(JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

export function saveSession(l: Layout): void {
  try {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        ...l,
        tabs: l.tabs.map((t) => ({
          id: t.id,
          conversationId: t.conversationId,
          draftKey: t.draftKey,
          choice: t.choice,
          compare: t.compare,
          artifact: t.artifact,
        })),
      }),
    );
  } catch {
    // Not remembered across restarts; the layout still works now.
  }
}

// ── templates: named layouts ("code", "research") to start from ──

/** A saved layout: how many panels, the model of each, their sizes and focus mode. */
export type Template = {
  name: string;
  panels: (ModelChoice | null)[];
  cols: number[];
  rows: number[];
  focus: boolean;
};
const TEMPLATES_KEY = 'orquel.templates';
export const MAX_TEMPLATES = 20;

export function templateOf(l: Layout, name: string): Template {
  return {
    name: name.trim().slice(0, 40),
    panels: l.panels.map((id) => l.tabs.find((t) => t.id === id)?.choice ?? null),
    cols: l.cols,
    rows: l.rows,
    focus: l.focus,
  };
}

export function parseTemplates(raw: unknown): Template[] {
  if (!Array.isArray(raw)) return [];
  const out: Template[] = [];
  for (const item of raw.slice(0, MAX_TEMPLATES)) {
    const t = item as Partial<Record<keyof Template, unknown>> | null;
    if (!t || !isText(t.name, 40) || !t.name.trim() || !Array.isArray(t.panels)) continue;
    if (t.panels.length < 1 || t.panels.length > MAX_PANELS) continue;
    out.push({
      name: t.name,
      panels: t.panels.map(toChoice),
      cols: isFractions(t.cols, 3) ? t.cols : [],
      rows: isFractions(t.rows, 2) ? t.rows : [],
      focus: t.focus === true,
    });
  }
  return out;
}

export function loadTemplates(): Template[] {
  try {
    return parseTemplates(JSON.parse(localStorage.getItem(TEMPLATES_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

/** Saving a name that exists replaces it. */
export function saveTemplates(list: Template[]): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list.slice(0, MAX_TEMPLATES)));
  } catch {
    // Not kept; the layout still applies now.
  }
}
