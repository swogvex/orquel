import { ToolName, type Project, type ProviderId, type ToolStep } from '@orquel/ipc-contract';
import { z } from 'zod';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { decide } from '../permissions';
import type { ToolCall, ToolSpec } from '../providers/types';
import type { Db } from '../storage/db';
import { MAX_PREVIEW, type Approvals } from './approvals';
import { listDir, MAX_FILE_BYTES, readText, removeFile, resolveIn, writeText } from './files';
import { keepOriginal } from './snapshots';

const path = {
  type: 'string',
  description:
    'Path relative to the project folder, with forward slashes; "" is the folder itself.',
};
/** What the model is offered. Paths are always relative to the project; nothing outside exists. */
export const FILE_TOOLS: ToolSpec[] = [
  {
    name: 'list_files',
    description: 'Lists the files and folders in one folder of the project.',
    parameters: { type: 'object', properties: { path }, required: ['path'] },
  },
  {
    name: 'read_file',
    description: 'Reads a text file of the project (up to 1 MB).',
    parameters: { type: 'object', properties: { path }, required: ['path'] },
  },
  {
    name: 'write_file',
    description:
      'Creates a text file or replaces its whole content. The user may be asked first, and can undo it.',
    parameters: {
      type: 'object',
      properties: { path, content: { type: 'string', description: 'The complete new content.' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'delete_file',
    description: 'Sends a file to the recycle bin. The user is always asked first.',
    parameters: { type: 'object', properties: { path }, required: ['path'] },
  },
];

const Path = z.string().max(1000);
const ARGS = {
  list_files: z.object({ path: Path }),
  read_file: z.object({ path: Path }),
  write_file: z.object({ path: Path, content: z.string().max(MAX_FILE_BYTES) }),
  delete_file: z.object({ path: Path }),
} satisfies Record<ToolName, z.ZodType>;
const CATEGORY = {
  list_files: 'read',
  read_file: 'read',
  write_file: 'write',
  delete_file: 'delete',
} as const satisfies Record<ToolName, ToolStep['category']>;

/** Everything one answer's tool calls need; `untrusted` turns on after the first read. */
export interface ToolRun {
  db: Db;
  dataDir: string;
  approvals: Approvals;
  trash: (abs: string) => Promise<void>;
  provider: ProviderId;
  model: string;
  project: Project;
  conversationId: string | null;
  runId: string;
  signal: AbortSignal;
  untrusted: boolean;
  /** Each change of a call's state, for the chat. */
  onStep: (step: ToolStep) => void;
}

/**
 * Runs one call the model asked for and returns what the model reads back. Never throws: refusals
 * and failures are answers too. File content the model reads is untrusted from then on, so its
 * next sensitive action asks (decide).
 */
export async function runTool(run: ToolRun, call: ToolCall): Promise<string> {
  const known = (ToolName.options as readonly string[]).includes(call.name);
  const tool = (known ? call.name : 'read_file') as ToolName;
  const parsed = known ? ARGS[tool].safeParse(call.args) : null;
  const rawPath = parsed?.success ? parsed.data.path : '';
  const step: ToolStep = {
    id: call.id.slice(0, 200) || 'call',
    tool,
    path: rawPath,
    category: CATEGORY[tool],
    state: 'running',
    approvalId: null,
    preview: null,
    rule: '',
    error: null,
  };
  const log = (decision: 'free' | 'allowed' | 'denied' | 'blocked', result?: 'ok' | 'failed') =>
    logActivity(run.db, {
      kind: `agent.${tool}`,
      actor: run.provider,
      summary: `${tool} ${step.path}`,
      model: run.model,
      projectId: run.project.id,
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
  if (!known || !parsed?.success)
    return end('failed', `error: ${known ? 'bad arguments' : 'unknown tool'}`, 'bad-call');

  const content = String((parsed.data as Record<string, unknown>)['content'] ?? '');
  try {
    step.path = resolveIn(run.project, rawPath).rel;
  } catch {
    step.rule = 'outside';
    log('blocked');
    return end('refused', 'refused: that path is outside the project', 'outside');
  }
  const verdict = decide(run.db, {
    provider: run.provider,
    projectId: run.project.id,
    category: step.category,
    untrusted: run.untrusted,
  });
  step.rule = verdict.rule;
  if (verdict.verdict === 'deny') {
    log('blocked');
    return end('refused', 'refused: a permission rule blocks this', 'blocked');
  }
  let decision: 'free' | 'allowed' = 'free';
  if (verdict.verdict === 'ask') {
    if (tool === 'write_file') step.preview = content.slice(0, MAX_PREVIEW);
    const { id, answer: asked } = run.approvals.ask(
      {
        provider: run.provider,
        model: run.model,
        projectId: run.project.id,
        conversationId: run.conversationId,
        taskId: null,
        runId: run.runId,
        category: step.category,
        action: tool,
        resource: step.path,
        preview: step.preview,
        rule: step.rule,
        untrusted: run.untrusted,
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

  const keep = (target: Parameters<typeof keepOriginal>[4]) =>
    keepOriginal(run.db, run.dataDir, run.runId, run.project, target);
  try {
    let answer: string;
    if (tool === 'list_files') {
      const { entries, truncated } = listDir(run.project, step.path);
      answer =
        entries
          .map((e) =>
            e.kind === 'dir' ? `${e.name}/` : e.kind === 'link' ? `${e.name} (link)` : e.name,
          )
          .join('\n') + (truncated ? '\n… more entries not shown' : '');
      run.untrusted = true;
    } else if (tool === 'read_file') {
      answer = readText(run.project, step.path);
      run.untrusted = true;
    } else if (tool === 'write_file') {
      writeText(run.project, step.path, content, keep);
      answer = 'written';
    } else {
      await removeFile(run.project, step.path, run.trash, keep);
      answer = 'sent to the recycle bin';
    }
    log(decision, 'ok');
    return end('done', answer);
  } catch (error) {
    const code = error instanceof CoreError ? error.code : 'failed';
    if (!(error instanceof CoreError)) console.error('tool failed', tool, error);
    log(decision, 'failed');
    return end('failed', `error: ${code}`, code);
  }
}
