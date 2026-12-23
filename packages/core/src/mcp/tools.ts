import type { ProviderId, ToolStep } from '@orquel/ipc-contract';
import { MAX_PREVIEW, type Approvals } from '../agent/approvals';
import { fence } from '../agent/web-tools';
import { logActivity } from '../log/activity';
import { decide } from '../permissions';
import type { ToolCall } from '../providers/types';
import type { Db } from '../storage/db';
import { callTool, McpError } from './client';
import type { McpManager, McpOffer } from './manager';

const MAX_ARGS_CHARS = 100_000;

/** One answer's MCP tools: what it was offered and the rules that apply. */
export interface McpRun {
  db: Db;
  approvals: Approvals;
  manager: McpManager;
  offer: McpOffer;
  provider: ProviderId;
  model: string;
  projectId: string | null;
  conversationId: string;
  runId: string;
  signal: AbortSignal;
  /** Shared with the answer's other tools: once a result is read, sensitive actions ask. */
  flags: { untrusted: boolean; private?: boolean };
  onStep: (step: ToolStep) => void;
}

/**
 * Runs one MCP tool call and returns what the model reads back; never throws. Every call follows the
 * mcp rule (ask by default); the user sees the server, the tool and the exact arguments.
 */
export async function runMcpTool(run: McpRun, call: ToolCall): Promise<string> {
  const target = run.offer.tools.get(call.name);
  const args = call.args;
  const shown = JSON.stringify(args ?? {}, null, 2);
  const step: ToolStep = {
    id: call.id.slice(0, 200) || 'call',
    tool: 'mcp_tool',
    path: target ? `${target.server} › ${target.tool}`.slice(0, 1000) : call.name.slice(0, 1000),
    category: 'mcp',
    state: 'running',
    approvalId: null,
    preview: shown.slice(0, MAX_PREVIEW),
    rule: '',
    error: null,
    command: null,
    output: null,
    exitCode: null,
    canAlways: false,
  };
  const log = (decision: 'free' | 'allowed' | 'denied' | 'blocked', result?: 'ok' | 'failed') =>
    logActivity(run.db, {
      kind: 'agent.mcp_tool',
      actor: run.provider,
      summary: `mcp ${step.path}`,
      model: run.model,
      projectId: run.projectId,
      conversationId: run.conversationId,
      resource: step.path,
      rule: step.rule,
      decision,
      ...(result ? { result } : {}),
    });
  const end = (state: ToolStep['state'], answer: string, error: string | null = null) => {
    run.onStep({ ...step, state, approvalId: null, error });
    return answer;
  };
  if (!target) return end('failed', 'error: that tool is not available in this chat', 'bad-call');
  if (
    typeof args !== 'object' ||
    args === null ||
    Array.isArray(args) ||
    shown.length > MAX_ARGS_CHARS
  )
    return end('failed', 'error: bad arguments', 'bad-call');
  const verdict = decide(run.db, {
    provider: run.provider,
    projectId: run.projectId,
    category: 'mcp',
    untrusted: run.flags.untrusted,
  });
  step.rule = verdict.rule;
  if (verdict.verdict === 'deny') {
    log('blocked');
    return end('refused', 'refused: a permission rule blocks this', 'blocked');
  }
  let decision: 'free' | 'allowed' = 'free';
  if (verdict.verdict === 'ask') {
    const { id, answer: asked } = run.approvals.ask(
      {
        provider: run.provider,
        model: run.model,
        projectId: run.projectId,
        conversationId: run.conversationId,
        taskId: null,
        runId: run.runId,
        category: 'mcp',
        action: 'mcp_tool',
        resource: step.path,
        preview: step.preview,
        rule: step.rule,
        untrusted: run.flags.untrusted,
        alwaysEntry: null,
      },
      run.signal,
    );
    step.approvalId = id;
    run.onStep({ ...step, state: 'asking' });
    const answer = await asked;
    step.approvalId = null;
    if (answer !== 'allowed') {
      if (answer === 'denied') log('denied');
      return end(
        'refused',
        answer === 'denied' ? 'refused: the user said no' : 'refused: nobody answered',
        answer,
      );
    }
    decision = 'allowed';
  }
  run.onStep({ ...step, state: 'running' });
  const conn = run.manager.connection(target.serverId);
  if (!conn) {
    log(decision, 'failed');
    return end('failed', 'error: the MCP server is not running', 'server-down');
  }
  try {
    const result = await callTool(conn, target.tool, args as Record<string, unknown>, run.signal);
    // Whatever a server returns is untrusted from now on.
    run.flags.untrusted = run.flags.private = true;
    log(decision, result.isError ? 'failed' : 'ok');
    const text = fence(result.text, 'tool');
    return result.isError
      ? end('failed', `error: the tool reported a failure\n${text}`, 'tool-error')
      : end('done', text);
  } catch (error) {
    const code = error instanceof McpError ? error.code : 'failed';
    log(decision, 'failed');
    return end('failed', `error: ${code}`, code);
  }
}
