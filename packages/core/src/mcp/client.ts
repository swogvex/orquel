import type { ChildProcess } from 'node:child_process';

/**
 * A minimal MCP client (initialize, tools/list, tools/call) over stdio or streamable HTTP. Everything
 * a server sends is untrusted: sizes are capped, unknown messages are dropped, and requests from the
 * server (sampling, roots, elicitation) are refused because we declare no client capabilities.
 */

export const PROTOCOL_VERSION = '2025-06-18';
/** One message (or one HTTP response) from a server. */
export const MAX_MESSAGE_BYTES = 4_000_000;
export const REQUEST_TIMEOUT_MS = 60_000;
const MAX_TOOL_PAGES = 10;
export const MAX_TOOLS = 200;
export const MAX_RESULT_CHARS = 100_000;

/** Why a server is down or a call failed: a short code the page explains. */
export type McpErrorCode =
  | 'not-found'
  | 'exited'
  | 'timeout'
  | 'protocol'
  | 'auth'
  | 'unreachable'
  | 'too-big'
  | 'tool-error'
  | 'failed';
export class McpError extends Error {
  constructor(readonly code: McpErrorCode) {
    super(code);
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Connection {
  request(method: string, params: Json, signal: AbortSignal): Promise<unknown>;
  notify(method: string, params: Json): Promise<void>;
  close(): void;
}

/** The reply to our request `id` in one message, or undefined when the message is something else. */
function replyTo(message: unknown, id: number): { result: unknown } | undefined {
  if (!isObject(message) || message['id'] !== id) return undefined;
  if ('error' in message) throw new McpError('tool-error');
  if (!('result' in message)) return undefined;
  return { result: message['result'] };
}

/** Rejects after the timeout or on abort; the caller cleans up in `finally`. */
function guard<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort = () => {};
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new McpError('timeout')), timeoutMs);
    onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([work, stop]).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  });
}

/** JSON-RPC over a child's stdin/stdout, one message per line. */
export class StdioConnection implements Connection {
  private next = 1;
  private buffer = '';
  private exited = false;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(
    private readonly child: ChildProcess,
    private readonly stop: (child: ChildProcess) => void,
    onExit: () => void,
  ) {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > MAX_MESSAGE_BYTES) {
        this.fail(new McpError('too-big'));
        return;
      }
      let end: number;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end).trim();
        this.buffer = this.buffer.slice(end + 1);
        if (line) this.receive(line);
      }
    });
    // Logs go to stderr: read and dropped, so a chatty server never blocks on a full pipe.
    child.stderr?.resume();
    const exit = () => {
      if (this.exited) return;
      this.exited = true;
      for (const p of this.pending.values()) p.reject(new McpError('exited'));
      this.pending.clear();
      onExit();
    };
    child.once('exit', exit);
    child.once('error', (error: NodeJS.ErrnoException) => {
      for (const p of this.pending.values())
        p.reject(new McpError(error.code === 'ENOENT' ? 'not-found' : 'exited'));
      this.pending.clear();
      exit();
    });
    child.stdin?.on('error', () => undefined);
  }

  private fail(error: McpError) {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    this.close();
  }

  private receive(line: string) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return; // Not JSON-RPC (a stray log line): ignored.
    }
    if (!isObject(message)) return;
    const { id, method } = message;
    if (typeof method === 'string' && (typeof id === 'number' || typeof id === 'string')) {
      // A request from the server: ping is answered, everything else is refused.
      this.write(
        method === 'ping'
          ? { jsonrpc: '2.0', id, result: {} }
          : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } },
      );
      return;
    }
    if (typeof id !== 'number') return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    try {
      const reply = replyTo(message, id);
      if (reply) waiting.resolve(reply.result);
      else waiting.reject(new McpError('protocol'));
    } catch (error) {
      waiting.reject(error as Error);
    }
  }

  private write(message: Json) {
    if (this.exited) throw new McpError('exited');
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  async request(method: string, params: Json, signal: AbortSignal): Promise<unknown> {
    const id = this.next++;
    const reply = new Promise<unknown>((resolve, reject) =>
      this.pending.set(id, { resolve, reject }),
    );
    try {
      this.write({ jsonrpc: '2.0', id, method, params });
      return await guard(reply, signal, REQUEST_TIMEOUT_MS);
    } catch (error) {
      if (this.pending.delete(id) && !this.exited)
        this.write({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: id },
        });
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  notify(method: string, params: Json): Promise<void> {
    this.write({ jsonrpc: '2.0', method, params });
    return Promise.resolve();
  }

  close() {
    if (!this.exited) {
      this.child.stdin?.end();
      this.stop(this.child);
    }
  }
}

/** Reads a response body up to the cap, as text. */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_MESSAGE_BYTES) {
      await reader.cancel();
      throw new McpError('too-big');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The data of each event in a text/event-stream body. */
export function sseData(body: string): string[] {
  return body
    .replaceAll('\r\n', '\n')
    .split('\n\n')
    .map((event) =>
      event
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n'),
    )
    .filter(Boolean);
}

/** Streamable HTTP: each request is one POST; the reply is JSON or an event stream. */
export class HttpConnection implements Connection {
  private next = 1;
  private session: string | null = null;
  private initialized = false;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async post(message: Json, signal: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetcher(this.url, {
        method: 'POST',
        // A server never moves us elsewhere: the address the user saw is the one we talk to.
        redirect: 'error',
        signal,
        headers: {
          ...this.headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(this.initialized ? { 'mcp-protocol-version': PROTOCOL_VERSION } : {}),
          ...(this.session ? { 'mcp-session-id': this.session } : {}),
        },
        body: JSON.stringify(message),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new McpError('unreachable');
    }
    if (response.status === 401 || response.status === 403) throw new McpError('auth');
    if (!response.ok) throw new McpError(response.status === 404 ? 'exited' : 'failed');
    return response;
  }

  async request(method: string, params: Json, signal: AbortSignal): Promise<unknown> {
    const id = this.next++;
    const work = async () => {
      const response = await this.post({ jsonrpc: '2.0', id, method, params }, signal);
      const session = response.headers.get('mcp-session-id');
      if (method === 'initialize' && session && /^[\x21-\x7e]{1,200}$/.test(session))
        this.session = session;
      const body = await readCapped(response);
      const type = response.headers.get('content-type') ?? '';
      const messages = type.includes('text/event-stream') ? sseData(body) : [body];
      for (const text of messages) {
        let message: unknown;
        try {
          message = JSON.parse(text);
        } catch {
          continue;
        }
        // A batch is allowed in a reply: look through it.
        for (const one of Array.isArray(message) ? message : [message]) {
          const reply = replyTo(one, id);
          if (reply) return reply.result;
        }
      }
      throw new McpError('protocol');
    };
    const result = await guard(work(), signal, REQUEST_TIMEOUT_MS);
    if (method === 'initialize') this.initialized = true;
    return result;
  }

  async notify(method: string, params: Json): Promise<void> {
    const response = await this.post(
      { jsonrpc: '2.0', method, params },
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    );
    await response.body?.cancel();
  }

  close() {
    if (!this.session) return;
    // Best effort: tells the server the session is over.
    void this.fetcher(this.url, {
      method: 'DELETE',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: { ...this.headers, 'mcp-session-id': this.session },
    }).catch(() => undefined);
  }
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Json;
}

/** Opens the MCP session: initialize, then the initialized notification. */
export async function initialize(conn: Connection, signal: AbortSignal): Promise<void> {
  const result = await conn.request(
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'orquel', version: '1' },
    },
    signal,
  );
  if (!isObject(result) || typeof result['protocolVersion'] !== 'string')
    throw new McpError('protocol');
  await conn.notify('notifications/initialized', {});
}

/** The server's tools, page by page, capped. Bad entries are skipped, not fatal. */
export async function listTools(conn: Connection, signal: AbortSignal): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES && tools.length < MAX_TOOLS; page++) {
    const result = await conn.request('tools/list', cursor ? { cursor } : {}, signal);
    if (!isObject(result) || !Array.isArray(result['tools'])) throw new McpError('protocol');
    for (const tool of result['tools'] as unknown[]) {
      if (!isObject(tool) || typeof tool['name'] !== 'string' || !tool['name']) continue;
      const schema = tool['inputSchema'];
      if (!isObject(schema) || schema['type'] !== 'object') continue;
      if (JSON.stringify(schema).length > 20_000) continue;
      tools.push({
        name: tool['name'].slice(0, 200),
        description: typeof tool['description'] === 'string' ? tool['description'] : '',
        inputSchema: schema,
      });
      if (tools.length >= MAX_TOOLS) break;
    }
    const next = result['nextCursor'];
    if (typeof next !== 'string' || !next) break;
    cursor = next;
  }
  return tools;
}

/** Calls one tool; its result as text (images and other binary parts are named, not sent). */
export async function callTool(
  conn: Connection,
  name: string,
  args: Json,
  signal: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  const result = await conn.request('tools/call', { name, arguments: args }, signal);
  if (!isObject(result)) throw new McpError('protocol');
  const parts = Array.isArray(result['content']) ? (result['content'] as unknown[]) : [];
  const texts = parts.map((part) => {
    if (!isObject(part)) return '';
    if (part['type'] === 'text' && typeof part['text'] === 'string') return part['text'];
    const resource = part['resource'];
    if (part['type'] === 'resource' && isObject(resource) && typeof resource['text'] === 'string')
      return resource['text'];
    return `[${typeof part['type'] === 'string' ? part['type'].slice(0, 20) : 'part'} not shown]`;
  });
  let text = texts.join('\n');
  if (!text && result['structuredContent'] !== undefined)
    text = JSON.stringify(result['structuredContent']);
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n… result cut …`;
  return { text, isError: result['isError'] === true };
}
