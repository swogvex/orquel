import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PROTOCOL_VERSION } from '../mcp/client';
import type { ToolCall, ToolSpec } from '../providers/types';

/**
 * Orquel's own tools for a CLI that runs the user's plan. The CLI's tools stay off; it reaches these
 * over MCP, and every call goes through the same rules, approvals and log as any other model's.
 * One server per answer: only this PC can connect (127.0.0.1), only with the answer's random token,
 * and it is gone when the answer ends.
 */
export interface ToolServer {
  url: string;
  token: string;
  close(): void;
}

/** The name CLIs see in front of each tool. */
export const TOOL_SERVER = 'orquel';
/** The variable that carries the token: a command line can be read by other programs. */
export const TOKEN_ENV = 'ORQUEL_TOOLS_TOKEN';
/** A file the model writes travels in one call (the file tools take up to 1 MB of text). */
const MAX_BODY = 8 * 1024 * 1024;
/** An approval may wait for hours; without a sign of progress CLIs give up after one to five minutes. */
const KEEP_ALIVE_MS = 15_000;

type Message = { id?: unknown; method?: unknown; params?: unknown };
const digest = (text: string) => createHash('sha256').update(text).digest();

async function readBody(req: IncomingMessage): Promise<Message | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try {
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return typeof message === 'object' && message !== null && !Array.isArray(message)
      ? message
      : null;
  } catch {
    return null;
  }
}

export async function startToolServer(
  tools: ToolSpec[],
  run: (call: ToolCall) => Promise<string>,
): Promise<ToolServer> {
  const token = randomBytes(32).toString('hex');
  const expected = digest(`Bearer ${token}`);
  const names = new Set(tools.map((t) => t.name));

  const callTool = async (id: unknown, params: unknown, res: ServerResponse) => {
    const {
      name,
      arguments: args,
      _meta: meta,
    } = (params ?? {}) as {
      name?: unknown;
      arguments?: unknown;
      _meta?: { progressToken?: unknown };
    };
    const send = (message: object) =>
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', ...message })}\n\n`);
    const progressToken = meta?.progressToken;
    let progress = 0;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': working\n\n');
    const alive = setInterval(() => {
      if (progressToken === undefined) res.write(': working\n\n');
      else
        send({
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message: 'working' },
        });
    }, KEEP_ALIVE_MS);
    try {
      const text =
        typeof name === 'string' && names.has(name)
          ? await run({ id: randomUUID(), name, args: args ?? {} })
          : 'error: that tool is not available in this chat';
      send({ id, result: { content: [{ type: 'text', text }], isError: false } });
      res.end();
    } finally {
      clearInterval(alive);
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // A web page always sends its origin; no CLI does.
    const allowed =
      req.headers.origin === undefined &&
      timingSafeEqual(digest(req.headers.authorization ?? ''), expected);
    if (!allowed) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const message = await readBody(req);
    if (!message) return void res.writeHead(400).end();
    const { id, method, params } = message;
    if (id === undefined || id === null) return void res.writeHead(202).end();
    if (method === 'tools/call') return callTool(id, params, res);
    const result =
      method === 'initialize'
        ? {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: TOOL_SERVER, version: '1' },
          }
        : method === 'tools/list'
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.parameters,
              })),
            }
          : method === 'ping'
            ? {}
            : null;
    const reply = result ? { result } : { error: { code: -32601, message: 'not offered' } };
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    token,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
