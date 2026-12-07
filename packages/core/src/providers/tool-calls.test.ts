import { describe, expect, it } from 'vitest';
import { anthropicAdapter } from './anthropic';
import { compatAdapter } from './compat';
import { googleAdapter } from './google';
import { ollamaAdapter } from './ollama';
import { openaiAdapter } from './openai';
import { unknownModel, type LoopMessage, type StreamPart, type ToolSpec } from './types';

// Tool calls in each wire format, from each provider's API reference (checked 2026-12-07): the
// tools sent, a call read from the stream, and the model's turn plus the result sent back.

type Body = Record<string, unknown>;
const capture = (respond: () => Response) => {
  const bodies: Body[] = [];
  const fetchImpl: typeof fetch = async (_input, init = {}) => {
    bodies.push(JSON.parse(String(init.body)) as Body);
    return respond();
  };
  return { bodies, fetchImpl };
};
const sse = (events: unknown[], named = false, done = false) =>
  new Response(
    events
      .map((e) => {
        const type = (e as { type?: string }).type;
        return `${named && type ? `event: ${type}\n` : ''}data: ${JSON.stringify(e)}\n\n`;
      })
      .join('') + (done ? 'data: [DONE]\n\n' : ''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const collect = async (parts: AsyncIterable<StreamPart>) => {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
};
const callsOf = (parts: StreamPart[]) => parts.find((p) => p.type === 'calls');

const tools: ToolSpec[] = [
  {
    name: 'read_file',
    description: 'Reads a file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];
const base = {
  key: 'test-key',
  baseUrl: null,
  model: 'm',
  info: { ...unknownModel('m'), tools: 'supported' as const },
  effort: null,
  signal: new AbortController().signal,
  tools,
};
const user = { role: 'user' as const, content: 'read notes' };
/** The loop's next request: the model's turn as it sent it, then the result. */
const after = (parts: StreamPart[]): LoopMessage[] => {
  const asked = callsOf(parts);
  if (asked?.type !== 'calls') throw new Error('no calls');
  return [
    user,
    { role: 'calls', raw: asked.raw, calls: asked.calls },
    { role: 'result', call: asked.calls[0] ?? { id: '', name: '', args: null }, content: 'hola' },
  ];
};

describe('tool calls on the wire', () => {
  it('Anthropic: tool_use blocks, with thinking signatures replayed', async () => {
    const { bodies, fetchImpl } = capture(() =>
      sse(
        [
          {
            type: 'message_start',
            message: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              content: [],
              model: 'm',
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 5, output_tokens: 1 },
            },
          },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: 'hm' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'signature_delta', signature: 'SIG' },
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"path":' },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '"notes.txt"}' },
          },
          { type: 'content_block_stop', index: 1 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use', stop_sequence: null },
            usage: { output_tokens: 9 },
          },
          { type: 'message_stop' },
        ],
        true,
      ),
    );
    const adapter = anthropicAdapter(fetchImpl);
    const parts = await collect(adapter.send({ ...base, messages: [user] }));
    expect(bodies[0]?.['tools']).toEqual([
      { name: 'read_file', description: 'Reads a file.', input_schema: tools[0]?.parameters },
    ]);
    expect(callsOf(parts)).toEqual({
      type: 'calls',
      raw: [
        { type: 'thinking', thinking: 'hm', signature: 'SIG' },
        { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'notes.txt' } },
      ],
      calls: [{ id: 'toolu_1', name: 'read_file', args: { path: 'notes.txt' } }],
    });
    expect(parts.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });

    await collect(adapter.send({ ...base, messages: after(parts) }));
    expect(bodies[1]?.['messages']).toEqual([
      user,
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hm', signature: 'SIG' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'notes.txt' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'hola' }] },
    ]);
  });

  it('OpenAI Responses: function_call items, replayed without ids', async () => {
    const { bodies, fetchImpl } = capture(() =>
      sse(
        [
          {
            type: 'response.completed',
            sequence_number: 1,
            response: {
              status: 'completed',
              incomplete_details: null,
              usage: { input_tokens: 3, output_tokens: 2 },
              output: [
                { type: 'reasoning', id: 'rs_1', summary: [] },
                {
                  type: 'function_call',
                  id: 'fc_1',
                  call_id: 'call_1',
                  name: 'read_file',
                  arguments: '{"path":"notes.txt"}',
                  status: 'completed',
                },
              ],
            },
          },
        ],
        true,
      ),
    );
    const adapter = openaiAdapter(fetchImpl);
    const parts = await collect(adapter.send({ ...base, messages: [user] }));
    expect(bodies[0]?.['tools']).toEqual([
      {
        type: 'function',
        name: 'read_file',
        description: 'Reads a file.',
        parameters: tools[0]?.parameters,
        strict: false,
      },
    ]);
    expect(callsOf(parts)).toMatchObject({
      calls: [{ id: 'call_1', name: 'read_file', args: { path: 'notes.txt' } }],
    });
    await collect(adapter.send({ ...base, messages: after(parts) }));
    expect(bodies[1]?.['input']).toEqual([
      user,
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'read_file',
        arguments: '{"path":"notes.txt"}',
      },
      { type: 'function_call_output', call_id: 'call_1', output: 'hola' },
    ]);
  });

  it('Chat Completions: tool_calls in pieces, with reasoning_content kept', async () => {
    const chunk = (delta: unknown, finish: string | null = null) => ({
      id: 'c',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    const { bodies, fetchImpl } = capture(() =>
      sse(
        [
          chunk({ reasoning_content: 'think' }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'call_9',
                type: 'function',
                function: { name: 'read_file', arguments: '' },
              },
            ],
          }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: '{"path":"no' } }] }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: 'tes.txt"}' } }] }),
          chunk({}, 'tool_calls'),
        ],
        false,
        true,
      ),
    );
    const adapter = compatAdapter(fetchImpl, {
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com',
    });
    const parts = await collect(adapter.send({ ...base, messages: [user] }));
    expect(bodies[0]?.['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Reads a file.',
          parameters: tools[0]?.parameters,
        },
      },
    ]);
    expect(callsOf(parts)).toMatchObject({
      calls: [{ id: 'call_9', name: 'read_file', args: { path: 'notes.txt' } }],
    });
    await collect(adapter.send({ ...base, messages: after(parts) }));
    expect(bodies[1]?.['messages']).toEqual([
      user,
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'think',
        tool_calls: [
          {
            id: 'call_9',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":"notes.txt"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_9', content: 'hola' },
    ]);
  });

  it('Gemini: functionCall parts, with the thought signature replayed', async () => {
    const { bodies, fetchImpl } = capture(() =>
      sse([
        {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: { name: 'read_file', args: { path: 'notes.txt' } },
                    thoughtSignature: 'U0lH',
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    );
    const adapter = googleAdapter(fetchImpl);
    const parts = await collect(adapter.send({ ...base, messages: [user] }));
    const sent = bodies[0] as { tools?: unknown };
    expect(sent.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'read_file',
            description: 'Reads a file.',
            parametersJsonSchema: tools[0]?.parameters,
          },
        ],
      },
    ]);
    expect(callsOf(parts)).toMatchObject({
      calls: [
        {
          id: expect.stringMatching(/^call-/) as string,
          name: 'read_file',
          args: { path: 'notes.txt' },
        },
      ],
    });
    await collect(adapter.send({ ...base, messages: after(parts) }));
    expect((bodies[1] as { contents?: unknown }).contents).toEqual([
      { role: 'user', parts: [{ text: 'read notes' }] },
      {
        role: 'model',
        parts: [
          {
            functionCall: { name: 'read_file', args: { path: 'notes.txt' } },
            thoughtSignature: 'U0lH',
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: expect.stringMatching(/^call-/) as string,
              name: 'read_file',
              response: { output: 'hola' },
            },
          },
        ],
      },
    ]);
  });

  it('Ollama: tool_calls in the message, results as tool messages', async () => {
    const { bodies, fetchImpl } = capture(
      () =>
        new Response(
          [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ function: { name: 'read_file', arguments: { path: 'notes.txt' } } }],
              },
              done: false,
            },
            { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' },
          ]
            .map((l) => JSON.stringify(l))
            .join('\n') + '\n',
          { headers: { 'content-type': 'application/x-ndjson' } },
        ),
    );
    const adapter = ollamaAdapter(fetchImpl);
    const parts = await collect(adapter.send({ ...base, messages: [user] }));
    expect(bodies[0]?.['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Reads a file.',
          parameters: tools[0]?.parameters,
        },
      },
    ]);
    expect(parts.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
    await collect(adapter.send({ ...base, messages: after(parts) }));
    expect(bodies[1]?.['messages']).toEqual([
      user,
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ function: { name: 'read_file', arguments: { path: 'notes.txt' } } }],
      },
      { role: 'tool', content: 'hola', tool_name: 'read_file' },
    ]);
  });
});
