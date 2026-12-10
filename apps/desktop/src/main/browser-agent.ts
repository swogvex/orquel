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
 * What an element is. It runs in an isolated world, where page scripts cannot change the DOM methods
 * it uses, so a page cannot hide that a button sends a form or that a field takes a secret. Labels
 * count too: a field called "card number" is secret whatever its type, and so is text drawn as dots.
 */
const FACTS = `function facts(el) {
  const tag = (el.tagName || '').toLowerCase();
  const attr = (n) => ((el.getAttribute && el.getAttribute(n)) || '').toLowerCase();
  const type = attr('type');
  const form = !!(el.form || (el.closest && el.closest('form')));
  const submit = (tag === 'button' && type !== 'button' && type !== 'reset' && form) ||
    (tag === 'input' && (type === 'submit' || type === 'image'));
  const link = el.closest && el.closest('a');
  const download = !!(link && link.hasAttribute('download'));
  const labels = el.labels ? [...el.labels].map((l) => l.textContent || '').join(' ') : '';
  const names = [attr('name'), el.id || '', attr('aria-label'), attr('placeholder'), labels]
    .join(' ').toLowerCase();
  const dots = getComputedStyle(el).webkitTextSecurity;
  const secret = type === 'password' || type === 'file' ||
    /(^|\\s)(cc-|one-time-code|current-password|new-password)/.test(attr('autocomplete')) ||
    /(password|passcode|card.?num|cc.?num|cvc|cvv|security.?code|one.?time.?code)/.test(names) ||
    (!!dots && dots !== 'none');
  const editable = el.isContentEditable || tag === 'textarea' ||
    (tag === 'input' && !['button','submit','image','checkbox','radio','file','hidden','reset','range','color'].includes(type));
  return { submit, download, secret, editable };
}`;

const INSPECT = `function () { ${FACTS}; return facts(this); }`;

/**
 * Checks the element and clicks it in one step, so the page has no moment to turn it into something
 * else between the check and the click. The click goes to the element itself, never to a point on
 * screen: nothing laid over it can take it, and it works while the tab is not on screen.
 */
const CLICK = `function (allow) { ${FACTS};
  const f = facts(this);
  if ((f.submit && allow !== 'submit') || (f.download && allow !== 'download')) return 'changed';
  this.click();
  return 'ok';
}`;

/**
 * Checks the field and sets its text in one step, on the field itself (never wherever the focus
 * is): a page that moves the focus, or turns the field into a password field on focus, gets nothing.
 */
const TYPE = `function (text) { ${FACTS};
  const f = facts(this);
  if (f.secret) return 'secret';
  if (!f.editable) return 'not-editable';
  if (this.isContentEditable) this.textContent = text;
  else {
    const proto = this.tagName.toLowerCase() === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(this, text);
  }
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok';
}`;

/** Enter goes to the field only while it has the focus. */
const FOCUS = `function () { this.focus(); return document.activeElement === this; }`;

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
  /** Shows where the agent acts and brings the element into view. */
  const reach = (backendNodeId: number) =>
    send('DOM.scrollIntoViewIfNeeded', { backendNodeId })
      .then(() => send('DOM.enable'))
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
  /** Throws the element's verdict when it is not "ok" (changed, secret, not-editable). */
  const done = (verdict: unknown) => {
    if (verdict !== 'ok') throw new Error(typeof verdict === 'string' ? verdict : 'gone');
  };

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
        editable: boolean;
      }>(ref.backendNodeId, INSPECT);
      return {
        role: ref.role.slice(0, 64),
        name: ref.name.slice(0, 300),
        submit: facts.submit === true,
        download: facts.download === true,
        // A file chooser is never opened for an agent: a file input counts as secret.
        secret: facts.secret === true,
        editable: facts.editable === true,
      };
    },
    /** `allow`: what the user said yes to for this click (sending a form, or a download). */
    async click(ref: Ref, allow: 'submit' | 'download' | null): Promise<void> {
      await reach(ref.backendNodeId);
      done(await onElement(ref.backendNodeId, CLICK, [allow]));
    },
    async type(ref: Ref, text: string, enter: boolean): Promise<void> {
      await reach(ref.backendNodeId);
      done(await onElement(ref.backendNodeId, TYPE, [text]));
      if (!enter) return;
      done((await onElement(ref.backendNodeId, FOCUS)) === true ? 'ok' : 'changed');
      for (const type of ['keyDown', 'keyUp'])
        await send('Input.dispatchKeyEvent', {
          type,
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          ...(type === 'keyDown' ? { text: '\r' } : {}),
        });
    },
    /**
     * Calls `onAddress` with the address each response really came from (a name can resolve to one
     * address when it is checked and another when Chromium connects: DNS rebinding).
     */
    async watch(onAddress: (ip: string) => void): Promise<void> {
      wc.debugger.on(
        'message',
        (_e, method, params: { response?: { remoteIPAddress?: string } }) => {
          const ip = params.response?.remoteIPAddress;
          if (method === 'Network.responseReceived' && ip) onAddress(ip);
        },
      );
      await send('Network.enable');
    },
    hideHighlight: () => send('Overlay.hideHighlight').catch(() => undefined),
  };
}
