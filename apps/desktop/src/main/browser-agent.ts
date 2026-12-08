import type { BrowseElement } from '@orquel/ipc-contract';
import type { WebContents } from 'electron';

/** Page text sent to the model, and elements numbered per read. */
export const MAX_TEXT = 30_000;
export const MAX_REFS = 400;
/** Each DevTools command; a page that hangs one does not hold the agent forever. */
const COMMAND_MS = 15_000;

/** Roles an agent can act on; the AX tree names them the same in every page. */
const INTERACTIVE = new Set([
  'link',
  'button',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'switch',
  'slider',
  'spinbutton',
  'listbox',
]);
const BLOCKS = new Set(['heading', 'paragraph', 'listitem', 'row', 'article', 'section', 'main']);

export type Ref = { backendNodeId: number; role: string; name: string };
type AXValue = { value?: unknown };
export type AXNode = {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  childIds?: string[];
  backendDOMNodeId?: number;
};

const str = (v: AXValue | undefined) =>
  typeof v?.value === 'string' ? v.value.replace(/\s+/g, ' ').trim() : '';

/**
 * Text of the page and its numbered elements, from the accessibility tree (not page scripts, which
 * could lie about what an element is). Cross-origin frames are left out.
 */
export function snapshot(nodes: AXNode[]): { text: string; refs: Map<number, Ref> } {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const refs = new Map<number, Ref>();
  const lines: string[] = [];
  let line = '';
  let size = 0;
  const flush = () => {
    const t = line.trim();
    if (t) {
      lines.push(t);
      size += t.length + 1;
    }
    line = '';
  };
  const childOf = new Set(nodes.flatMap((n) => n.childIds ?? []));
  const roots = nodes.filter((n) => !childOf.has(n.nodeId));
  const walk = (node: AXNode, depth: number) => {
    if (size > MAX_TEXT || depth > 200) return;
    const role = str(node.role);
    const name = str(node.name);
    if (!node.ignored && INTERACTIVE.has(role) && node.backendDOMNodeId) {
      if (refs.size < MAX_REFS) {
        const n = refs.size + 1;
        refs.set(n, { backendNodeId: node.backendDOMNodeId, role, name: name.slice(0, 300) });
        line += ` [${n}] ${role}${name ? ` "${name.slice(0, 200)}"` : ''} `;
      }
      // Its name already says what it holds.
      return;
    }
    if (!node.ignored && role === 'StaticText' && name) line += ` ${name}`;
    const block = BLOCKS.has(role);
    if (block) flush();
    if (!node.ignored && role === 'heading' && name) {
      lines.push(`# ${name}`);
      size += name.length + 3;
      return;
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child, depth + 1);
    }
    if (block) flush();
  };
  for (const root of roots) walk(root, 0);
  flush();
  let text = lines.join('\n');
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n… (page cut here)`;
  return { text, refs };
}

/**
 * What an element is, read in an isolated world: page scripts cannot change the DOM methods it uses
 * there, so a page cannot hide that a button sends a form or that a field takes a password.
 */
const INSPECT = `function () {
  const el = this;
  const tag = (el.tagName || '').toLowerCase();
  const type = (el.getAttribute && el.getAttribute('type') || '').toLowerCase();
  const form = !!(el.closest && el.closest('form'));
  const submit = (tag === 'button' && type !== 'button' && type !== 'reset' && form) ||
    (tag === 'input' && (type === 'submit' || type === 'image'));
  const link = el.closest && el.closest('a');
  const download = !!(link && link.hasAttribute('download'));
  const auto = (el.getAttribute && el.getAttribute('autocomplete') || '').toLowerCase();
  const names = ((el.getAttribute && (el.getAttribute('name') || '') + ' ' + (el.id || '')) || '').toLowerCase();
  const secret = type === 'password' || /(^|\\s)(cc-|one-time-code|current-password|new-password)/.test(auto) ||
    /(card.?num|cc.?num|cvc|cvv|security.?code)/.test(names);
  const upload = tag === 'input' && type === 'file';
  const editable = el.isContentEditable || tag === 'textarea' ||
    (tag === 'input' && !['button','submit','image','checkbox','radio','file','hidden','reset','range','color'].includes(type));
  return { submit, download, secret, upload, editable };
}`;

/**
 * Replaces the field's content with what is typed next (in the isolated world too). False when the
 * page moved the focus elsewhere (to slip the text into another field).
 */
const SELECT = `function () {
  this.focus();
  if (typeof this.select === 'function') this.select();
  else { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  const a = document.activeElement;
  return a === this || (this.isContentEditable && this.contains(a));
}`;

/**
 * Whether a click at (x, y) lands on the element: false when the page laid something over it (an
 * invisible submit button, say), so a click checked as harmless never hits what was not checked.
 */
const HIT = `function (x, y) {
  const hit = document.elementFromPoint(x, y);
  return !!hit && (hit === this || this.contains(hit));
}`;

/** DevTools for one tab, attached on first use. */
export function devtools(wc: WebContents) {
  const send = async <T>(method: string, params?: object): Promise<T> => {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    let timer: NodeJS.Timeout | undefined;
    try {
      return (await Promise.race([
        wc.debugger.sendCommand(method, params),
        new Promise((_r, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), COMMAND_MS);
        }),
      ])) as T;
    } finally {
      clearTimeout(timer);
    }
  };
  /** Runs `fn` on the element in a world of its own (pristine DOM methods). */
  const onElement = async <T>(
    backendNodeId: number,
    fn: string,
    args: unknown[] = [],
  ): Promise<T> => {
    const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    const { executionContextId } = await send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId: frameTree.frame.id, worldName: 'orquel-agent' },
    );
    const { object } = await send<{ object: { objectId?: string } }>('DOM.resolveNode', {
      backendNodeId,
      executionContextId,
    });
    if (!object.objectId) throw new Error('gone');
    const { result } = await send<{ result: { value?: T } }>('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    return result.value as T;
  };
  const highlight = (backendNodeId: number) =>
    send('DOM.enable')
      .then(() => send('Overlay.enable'))
      .then(() =>
        send('Overlay.highlightNode', {
          backendNodeId,
          highlightConfig: {
            contentColor: { r: 94, g: 234, b: 212, a: 0.18 },
            borderColor: { r: 15, g: 143, b: 125, a: 1 },
          },
        }),
      )
      .catch(() => undefined);

  return {
    async read(): Promise<{ text: string; refs: Map<number, Ref> }> {
      await send('Accessibility.enable');
      const { nodes } = await send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree');
      return snapshot(nodes);
    },
    async inspect(ref: Ref): Promise<BrowseElement> {
      const facts = await onElement<{
        submit: boolean;
        download: boolean;
        secret: boolean;
        upload: boolean;
        editable: boolean;
      }>(ref.backendNodeId, INSPECT);
      return {
        role: ref.role.slice(0, 64),
        name: ref.name.slice(0, 300),
        submit: facts.submit === true,
        download: facts.download === true,
        // A file chooser is never opened for an agent: treated like a secret field.
        secret: facts.secret === true || facts.upload === true,
        editable: facts.editable === true,
      };
    },
    async click(ref: Ref): Promise<void> {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.backendNodeId });
      const { quads } = await send<{ quads: number[][] }>('DOM.getContentQuads', {
        backendNodeId: ref.backendNodeId,
      });
      const q = quads[0];
      if (!q || q.length < 8) throw new Error('gone');
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = q;
      const x = (x1 + x2 + x3 + x4) / 4;
      const y = (y1 + y2 + y3 + y4) / 4;
      if ((await onElement<boolean>(ref.backendNodeId, HIT, [x, y])) !== true)
        throw new Error('covered');
      await highlight(ref.backendNodeId);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    },
    async type(ref: Ref, text: string, enter: boolean): Promise<void> {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.backendNodeId });
      await highlight(ref.backendNodeId);
      if ((await onElement<boolean>(ref.backendNodeId, SELECT)) !== true)
        throw new Error('covered');
      await send('Input.insertText', { text });
      if (enter)
        for (const type of ['keyDown', 'keyUp'])
          await send('Input.dispatchKeyEvent', {
            type,
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            ...(type === 'keyDown' ? { text: '\r' } : {}),
          });
    },
    hideHighlight: () => send('Overlay.hideHighlight').catch(() => undefined),
  };
}
