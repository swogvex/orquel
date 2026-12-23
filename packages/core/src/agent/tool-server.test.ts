import { request } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import type { ToolCall } from '../providers/types';
import { startToolServer, type ToolServer } from './tool-server';

const tools = [{ name: 'read_file', description: 'Reads', parameters: { type: 'object' } }];
let server: ToolServer | null = null;
afterEach(() => {
  server?.close();
  server = null;
  vi.useRealTimers();
});

async function start(run: (call: ToolCall) => Promise<string> = () => Promise.resolve('text')) {
  const calls: ToolCall[] = [];
  const live = (server = await startToolServer(tools, (call) => (calls.push(call), run(call))));
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(live.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${live.token}`, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { live, calls, post };
}
const call = (name: string, extra: object = {}) => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name, arguments: { path: 'a.txt' }, ...extra },
});
const messages = async (res: Response) =>
  (await res.text())
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);

it('lists the tools of this answer and runs them', async () => {
  const { calls, post } = await start();
  const list = await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
  expect(list).toMatchObject({
    id: 1,
    result: { tools: [{ name: 'read_file', inputSchema: { type: 'object' } }] },
  });
  expect(await messages(await post(call('read_file')))).toEqual([
    {
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: 'text' }], isError: false },
    },
  ]);
  expect(calls).toMatchObject([{ name: 'read_file', args: { path: 'a.txt' } }]);
  // A notification gets no answer; an unknown method says so.
  expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  expect(
    await (await post({ jsonrpc: '2.0', id: 2, method: 'resources/list' })).json(),
  ).toMatchObject({ error: { code: -32601 } });
});

it('refuses anyone without the token, web pages, and tools it did not offer', async () => {
  const { live, calls, post } = await start();
  const no = [
    await fetch(live.url, { method: 'POST', body: JSON.stringify(call('read_file')) }),
    await post(call('read_file'), { authorization: 'Bearer wrong' }),
    await post(call('read_file'), { authorization: `Bearer ${live.token}x` }),
    await fetch(live.url),
  ];
  expect(no.map((r) => r.status)).toEqual([401, 401, 401, 401]);
  // `fetch` cannot set Origin; a browser always does.
  const status = await new Promise((resolve) => {
    const headers = { authorization: `Bearer ${live.token}`, origin: 'https://evil.example' };
    request(live.url, { method: 'POST', headers }, (r) => resolve(r.statusCode)).end('{}');
  });
  expect(status).toBe(401);
  expect((await post('not json')).status).toBe(400);
  expect((await post([call('read_file')])).status).toBe(400);
  expect((await messages(await post(call('run_command'))))[0]).toMatchObject({
    result: { content: [{ text: expect.stringContaining('not available') as string }] },
  });
  expect(calls).toEqual([]);
});

it('reports progress while the user decides, so no CLI gives up', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let decide: (text: string) => void = () => {};
  const { calls, post } = await start(() => new Promise((r) => (decide = r)));
  const waiting = post(call('read_file', { _meta: { progressToken: 'p1' } }));
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  vi.advanceTimersByTime(31_000);
  decide('at last');
  const got = await messages(await waiting);
  expect(got.map((m) => m['method'] ?? 'result')).toEqual([
    'notifications/progress',
    'notifications/progress',
    'result',
  ]);
  expect(got[1]).toMatchObject({ params: { progressToken: 'p1', progress: 2 } });
});

it('is gone when the answer ends', async () => {
  const { live, post } = await start();
  live.close();
  await expect(post(call('read_file'))).rejects.toThrow();
});
