import {
  PERMISSION_CHOICES,
  PermissionCategory,
  PermissionMode,
  PermissionValue,
  type ProviderId,
  type PermissionRow,
  type PermissionScope,
  type PermissionSetInput,
  type PermissionView,
} from '@orquel/ipc-contract';
import { CoreError } from './errors';
import { logActivity } from './log/activity';
import { getProject } from './projects';
import type { Db } from './storage/db';

/** What each mode allows when no rule says otherwise. Deleting always asks; the network stays shut. */
export const MODE_DEFAULTS: Record<PermissionMode, Record<PermissionCategory, PermissionValue>> = {
  askAll: {
    read: 'ask',
    write: 'ask',
    delete: 'ask',
    execute: 'ask',
    network: 'blocked',
    browse: 'ask',
    act: 'ask',
    mcp: 'ask',
  },
  askSensitive: {
    read: 'free',
    write: 'ask',
    delete: 'ask',
    execute: 'allowlist',
    network: 'blocked',
    browse: 'free',
    act: 'ask',
    mcp: 'ask',
  },
  autonomous: {
    read: 'free',
    write: 'free',
    delete: 'ask',
    execute: 'allowlist',
    network: 'blocked',
    browse: 'free',
    act: 'free',
    mcp: 'ask',
  },
};

const scopeId = (scope: PermissionScope) => (scope.kind === 'global' ? '' : scope.id);

function ruleAt(db: Db, scope: PermissionScope, category: string): PermissionValue | null {
  const row = db
    .prepare('SELECT value FROM permission_rules WHERE scope = ? AND scope_id = ? AND category = ?')
    .get(scope.kind, scopeId(scope), category) as { value: string } | undefined;
  return row ? (row.value as PermissionValue) : null;
}

export function getMode(db: Db): PermissionMode {
  const parsed = PermissionMode.safeParse(ruleAt(db, { kind: 'global' }, 'mode'));
  return parsed.success ? parsed.data : 'askSensitive';
}

/** The rule that applies: the most specific one set along `chain`, else the mode's default. */
export function resolve(
  db: Db,
  chain: PermissionScope[],
  category: PermissionCategory,
): Pick<PermissionRow, 'value' | 'from'> {
  for (const scope of chain) {
    const value = ruleAt(db, scope, category);
    // A stored value outside today's choices (e.g. from a newer build) is ignored, never widened.
    if (value && PERMISSION_CHOICES[category].includes(value)) return { value, from: scope.kind };
  }
  return { value: MODE_DEFAULTS[getMode(db)][category], from: 'mode' };
}

/** Rows for one scope as the settings page shows them: its own rules, or where it inherits from. */
export function getPermissions(db: Db, scope: PermissionScope): PermissionView {
  if (scope.kind === 'project' && !getProject(db, scope.id)) throw new CoreError('not-found');
  const chain: PermissionScope[] = scope.kind === 'global' ? [scope] : [scope, { kind: 'global' }];
  const rows = PermissionCategory.options.map((category) => ({
    category,
    ...resolve(db, chain, category),
  }));
  return { mode: getMode(db), rows };
}

export function setPermission(db: Db, input: PermissionSetInput, now = Date.now()): PermissionView {
  const { scope, category, value } = input;
  if (scope.kind === 'project' && !getProject(db, scope.id)) throw new CoreError('not-found');
  if (value === null)
    db.prepare(
      'DELETE FROM permission_rules WHERE scope = ? AND scope_id = ? AND category = ?',
    ).run(scope.kind, scopeId(scope), category);
  else {
    if (!PERMISSION_CHOICES[category].includes(value)) throw new CoreError('failed');
    db.prepare(
      `INSERT INTO permission_rules (scope, scope_id, category, value, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (scope, scope_id, category) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(scope.kind, scopeId(scope), category, value, now);
  }
  logActivity(
    db,
    {
      kind: 'permission.changed',
      actor: 'user',
      summary: `${scope.kind}${scope.kind === 'global' ? '' : ` ${scope.id}`} · ${category} = ${value ?? 'inherit'}`,
    },
    now,
  );
  return getPermissions(db, scope);
}

export function setMode(db: Db, mode: PermissionMode, now = Date.now()): void {
  db.prepare(
    `INSERT INTO permission_rules (scope, scope_id, category, value, updated_at) VALUES ('global', '', 'mode', ?, ?)
     ON CONFLICT (scope, scope_id, category) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(mode, now);
  logActivity(db, { kind: 'permission.mode', actor: 'user', summary: mode }, now);
}

/** "Sensitive" (owner, 2026-12-05): after untrusted content, these always ask. */
const SENSITIVE: readonly PermissionCategory[] = ['delete', 'execute', 'network', 'mcp'];

export interface DecideInput {
  provider: ProviderId;
  /** null: a browser action in a chat without a project (provider and global rules apply). */
  projectId: string | null;
  category: PermissionCategory;
  /** The agent has read untrusted content (files, tool output, web) in this run. */
  untrusted: boolean;
  /** Execute only: the command is on the allow list. */
  allowlisted?: boolean;
  /** Execute only: the command runs nothing the project brings (git reads, searches, versions). */
  onlyReads?: boolean;
}
export interface Decision {
  verdict: 'allow' | 'ask' | 'deny';
  /** What decided it: the rule's scope or the mode, or a safety rule that overrode a free rule. */
  rule: PermissionRow['from'] | 'askAll' | 'untrusted';
}

/**
 * Whether an agent action runs, asks or is refused: project > provider > global > mode. Safety rules
 * win over any rule: "ask everything" lets nothing run free, deleting and the network never run free,
 * and after untrusted content a sensitive action always asks.
 */
export function decide(db: Db, input: DecideInput): Decision {
  const { value, from } = resolve(
    db,
    [
      ...(input.projectId ? [{ kind: 'project' as const, id: input.projectId }] : []),
      { kind: 'provider', id: input.provider },
      { kind: 'global' },
    ],
    input.category,
  );
  if (value === 'blocked') return { verdict: 'deny', rule: from };
  const free = value === 'free' || (value === 'allowlist' && input.allowlisted === true);
  if (!free || input.category === 'delete' || input.category === 'network')
    return { verdict: 'ask', rule: from };
  if (getMode(db) === 'askAll') return { verdict: 'ask', rule: 'askAll' };
  // Listed commands that only read stay free; tests and builds run the project's own code, which may
  // be what the untrusted text wants to start.
  const listed = input.category === 'execute' && !!input.allowlisted && !!input.onlyReads;
  if (input.untrusted && SENSITIVE.includes(input.category) && !listed)
    return { verdict: 'ask', rule: 'untrusted' };
  return { verdict: 'allow', rule: from };
}
