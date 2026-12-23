import { ToolName, type ProviderId, type ToolStep } from '@orquel/ipc-contract';
import { statSync } from 'node:fs';
import { z } from 'zod';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { decide } from '../permissions';
import type { ToolCall, ToolSpec } from '../providers/types';
import type { Db } from '../storage/db';
import { MAX_PREVIEW, type Approvals } from './approvals';
import { getProject } from '../projects';
import {
  linkLeaves,
  listDir,
  MAX_FILE_BYTES,
  readText,
  removeFile,
  resolveIn,
  writeText,
} from './files';
import {
  checkCommand,
  classify,
  commandLine,
  findProgram,
  isAllowed,
  isGitRead,
  MAX_ARGS,
  onlyReads,
  parseEntry,
  runProgram,
} from './commands';
import { quietGitArgs, quietGitEnv } from './git';
import { keepOriginal } from './snapshots';
import type { Workspace } from './worktrees';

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
  {
    name: 'run_command',
    description:
      'Runs one program in the project folder, without a shell: give the program name and each ' +
      'argument separately (no pipes, redirection or "&&"). Commands on the user allow list ' +
      'run at once; others wait for the user. Stops after 2 minutes. Returns the exit code and ' +
      'output. File changes made by a command cannot be undone.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Program name found on PATH, e.g. "git" or "pnpm".',
        },
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments, one per item.' },
        cwd: { ...path, description: 'Folder to run in, relative to the project; "" is its root.' },
      },
      required: ['command', 'args'],
    },
  },
];

/** The file tools this runner handles (browser tools: web-tools.ts). */
export const FILE_TOOL_NAMES = [
  'list_files',
  'read_file',
  'write_file',
  'delete_file',
  'run_command',
] as const satisfies readonly ToolName[];
type FileTool = (typeof FILE_TOOL_NAMES)[number];

const Path = z.string().max(1000);
const ARGS = {
  list_files: z.object({ path: Path }),
  read_file: z.object({ path: Path }),
  write_file: z.object({ path: Path, content: z.string().max(MAX_FILE_BYTES) }),
  delete_file: z.object({ path: Path }),
  run_command: z.object({
    command: z.string().max(64),
    args: z.array(z.string().max(4000)).max(MAX_ARGS).default([]),
    cwd: Path.default(''),
  }),
} satisfies Record<FileTool, z.ZodType>;
const CATEGORY = {
  list_files: 'read',
  read_file: 'read',
  write_file: 'write',
  delete_file: 'delete',
  run_command: 'execute',
} as const satisfies Record<FileTool, ToolStep['category']>;

/** Everything one answer's tool calls need; `untrusted` turns on after the first read. */
export interface ToolRun {
  db: Db;
  dataDir: string;
  approvals: Approvals;
  trash: (abs: string) => Promise<void>;
  provider: ProviderId;
  model: string;
  /** The project folder, or the chat's worktree of it once it has one. */
  project: Workspace;
  /** Makes (or finds) the chat's worktree before its first change; null: change the folder itself. */
  isolate?: (() => Promise<Workspace | null>) | undefined;
  conversationId: string | null;
  runId: string;
  signal: AbortSignal;
  untrusted: boolean;
  /** The model has read this person's files or a command's output: opening a page then asks. */
  private?: boolean;
  /** The model changed a file in this run: listed commands (which may run project scripts) ask. */
  wrote: boolean;
  /** Each change of a call's state, for the chat. */
  onStep: (step: ToolStep) => void;
}

/**
 * Runs one call the model asked for and returns what the model reads back. Never throws: refusals
 * and failures are answers too. File content the model reads is untrusted from then on, so its
 * next sensitive action asks (decide).
 */
export async function runTool(run: ToolRun, call: ToolCall): Promise<string> {
  const known = (FILE_TOOL_NAMES as readonly string[]).includes(call.name);
  const tool = (known ? call.name : 'read_file') as FileTool;
  const parsed = known ? ARGS[tool].safeParse(call.args) : null;
  const data = parsed?.success ? (parsed.data as Record<string, unknown>) : {};
  const rawPath = String(data['cwd'] ?? data['path'] ?? '');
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
    command: null,
    output: null,
    exitCode: null,
    canAlways: CATEGORY[tool] === 'read' || CATEGORY[tool] === 'write',
  };
  const log = (decision: 'free' | 'allowed' | 'denied' | 'blocked', result?: 'ok' | 'failed') =>
    logActivity(run.db, {
      kind: `agent.${tool}`,
      actor: run.provider,
      summary: `${tool} ${step.command ?? step.path}`,
      model: run.model,
      projectId: run.project.id,
      conversationId: run.conversationId,
      resource: step.command ?? step.path,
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

  const content = String(data['content'] ?? '');
  let target: ReturnType<typeof resolveIn>;
  try {
    target = resolveIn(run.project, rawPath);
    step.path = target.rel;
  } catch {
    step.rule = 'outside';
    log('blocked');
    return end('refused', 'refused: that path is outside the project', 'outside');
  }
  // Commands: what the program is decides the category, and whether "always" may be offered.
  const command = String(data['command'] ?? '');
  const args = (data['args'] ?? []) as string[];
  let alwaysAsk = false;
  let program = '';
  if (tool === 'run_command') {
    step.command = commandLine(command, args);
    try {
      checkCommand(command, args);
    } catch {
      return end('failed', 'error: give a plain program name and separate arguments', 'bad-call');
    }
    const kind = classify(command, args);
    if (kind.kind === 'blocked') {
      step.rule = 'command';
      log('blocked');
      return end('refused', 'refused: this program is never run by agents', 'blocked');
    }
    step.category = kind.category;
    alwaysAsk = kind.alwaysAsk;
    step.canAlways = kind.category === 'execute' && !alwaysAsk;
    try {
      program = findProgram(command, run.project.path);
    } catch {
      return end('failed', `error: ${command} was not found on this computer`, 'not-found');
    }
  }
  const listed = tool === 'run_command' && isAllowed(run.db, command, args);
  // Nothing to add when it is on the list already and asks for another reason.
  if (listed) step.canAlways = false;
  const verdict = decide(run.db, {
    provider: run.provider,
    projectId: run.project.id,
    category: step.category,
    untrusted: run.untrusted,
    allowlisted:
      listed &&
      !run.wrote &&
      // A listed read walks into links; one that leads out of the project makes it ask.
      !(await linkLeaves(run.project.path, [
        run.project.path,
        getProject(run.db, run.project.id)?.path ?? run.project.path,
      ])),
    onlyReads: onlyReads(command, args),
  });
  step.rule = alwaysAsk && verdict.verdict === 'allow' ? 'install' : verdict.rule;
  if (verdict.verdict === 'deny') {
    log('blocked');
    return end('refused', 'refused: a permission rule blocks this', 'blocked');
  }
  let decision: 'free' | 'allowed' = 'free';
  if (verdict.verdict === 'ask' || alwaysAsk) {
    if (tool === 'write_file') step.preview = content.slice(0, MAX_PREVIEW);
    let alwaysEntry: string | null = null;
    if (step.canAlways && tool === 'run_command')
      try {
        alwaysEntry = parseEntry(step.command ?? '').join(' ');
      } catch {
        step.canAlways = false;
      }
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
        resource: step.command ?? step.path,
        preview: step.preview,
        rule: step.rule,
        untrusted: run.untrusted,
        alwaysEntry,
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
  // Before the copy is made: that takes seconds, and the card must not look unanswered.
  run.onStep({ ...step, state: 'running' });
  // The first change of a chat in a git project moves it into its own worktree (reads before it saw
  // the same files: the worktree starts from the folder as it is, uncommitted changes included).
  if (run.isolate && step.category !== 'read') {
    try {
      const ws = await run.isolate();
      if (ws) {
        run.project = ws;
        target = resolveIn(ws, step.path);
      }
      run.isolate = undefined;
    } catch {
      log(decision, 'failed');
      return end('failed', 'error: the separate copy of the project could not be made', 'worktree');
    }
  }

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
      run.untrusted = run.private = true;
    } else if (tool === 'read_file') {
      answer = readText(run.project, step.path);
      run.untrusted = run.private = true;
    } else if (tool === 'write_file') {
      writeText(run.project, step.path, content, keep);
      run.wrote = true;
      answer = 'written';
    } else if (tool === 'delete_file') {
      await removeFile(run.project, step.path, run.trash, keep);
      run.wrote = true;
      answer = 'sent to the recycle bin';
    } else {
      if (!statSync(target.abs).isDirectory()) throw new CoreError('not-a-folder');
      // Free git reads start nothing the repository's config names; one the user allowed is as typed.
      const quiet = decision === 'free' && isGitRead(command, args);
      const result = await runProgram(
        program,
        quiet ? quietGitArgs(args) : args,
        target.abs,
        run.signal,
        undefined,
        quiet ? await quietGitEnv(program, target.abs) : undefined,
      );
      // A command may change anything in the folder, and its output is text from outside.
      run.wrote = true;
      run.untrusted = run.private = true;
      step.exitCode = result.exitCode;
      step.output = result.output.slice(-20_000);
      if (run.signal.aborted) throw new CoreError('failed');
      answer =
        (result.timedOut ? 'stopped: it ran past 2 minutes\n' : '') +
        `exit code: ${result.exitCode ?? 'none'}\n${result.output}`;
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
