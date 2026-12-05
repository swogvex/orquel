import {
  PERMISSION_CHOICES,
  PermissionCategory,
  PermissionMode,
  PermissionValue,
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
  askAll: { read: 'ask', write: 'ask', delete: 'ask', execute: 'ask', network: 'blocked' },
  askSensitive: {
    read: 'free',
    write: 'ask',
    delete: 'ask',
    execute: 'allowlist',
    network: 'blocked',
  },
  autonomous: {
    read: 'free',
    write: 'free',
    delete: 'ask',
    execute: 'allowlist',
    network: 'blocked',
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
