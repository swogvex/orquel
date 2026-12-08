import type { Project } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { writeFileAtomic } from '../storage/backup';
import type { Db } from '../storage/db';
import { resolveIn, type InProject } from './files';
import type { Workspace } from './worktrees';

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const runDir = (dataDir: string, runId: string) => {
  // The id names a folder: only our own UUIDs, never anything that could climb out.
  if (!RUN_ID.test(runId)) throw new CoreError('failed');
  return join(dataDir, 'snapshots', runId);
};

/**
 * Keeps a file's original the first time an agent changes it in a run (later changes in the same
 * run keep that first copy). A file that did not exist is noted, so undo removes it.
 */
export function keepOriginal(
  db: Db,
  dataDir: string,
  runId: string,
  project: Workspace,
  target: InProject,
  now = Date.now(),
): void {
  const dir = runDir(dataDir, runId);
  const known = db
    .prepare('SELECT 1 FROM snapshots WHERE run_id = ? AND project_id = ? AND path = ?')
    .get(runId, project.id, target.rel);
  if (known) return;
  let stored: string | null = null;
  if (existsSync(target.abs)) {
    mkdirSync(dir, { recursive: true });
    stored = randomUUID();
    copyFileSync(target.abs, join(dir, stored), constants.COPYFILE_EXCL);
  }
  db.prepare(
    'INSERT INTO snapshots (run_id, project_id, path, existed, stored, created_at, worktree_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(runId, project.id, target.rel, stored ? 1 : 0, stored, now, project.worktreeId ?? null);
}

/** Files an agent changed in a run, for "undo agent changes". */
export function changedIn(db: Db, runId: string, projectId: string): string[] {
  return (
    db
      .prepare('SELECT path FROM snapshots WHERE run_id = ? AND project_id = ? ORDER BY path')
      .all(runId, projectId) as { path: string }[]
  ).map((r) => r.path);
}

/**
 * Puts every file a run changed back as it was: originals are restored, files the agent created go
 * to the recycle bin (the user may have edited them since; nothing is deleted for good).
 */
export async function undoRun(
  db: Db,
  dataDir: string,
  runId: string,
  project: Project,
  trash: (abs: string) => Promise<void>,
  now = Date.now(),
): Promise<{ restored: number; removed: number }> {
  const dir = runDir(dataDir, runId);
  const rows = db
    .prepare('SELECT path, stored FROM snapshots WHERE run_id = ? AND project_id = ?')
    .all(runId, project.id) as { path: string; stored: string | null }[];
  if (!rows.length) throw new CoreError('not-found');
  let restored = 0;
  let removed = 0;
  for (const row of rows) {
    const { abs } = resolveIn(project, row.path);
    if (row.stored) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileAtomic(
        abs,
        readFileSync(join(dir, row.stored)),
        `${abs}.orquel-${randomUUID()}.tmp`,
      );
      restored++;
    } else if (existsSync(abs)) {
      await trash(abs);
      removed++;
    }
    // Done file by file: if one fails, the ones already put back are not redone on the next try.
    db.prepare('DELETE FROM snapshots WHERE run_id = ? AND project_id = ? AND path = ?').run(
      runId,
      project.id,
      row.path,
    );
  }
  if (!db.prepare('SELECT 1 FROM snapshots WHERE run_id = ?').get(runId))
    rmSync(dir, { recursive: true, force: true });
  logActivity(
    db,
    {
      kind: 'agent.undo',
      actor: 'user',
      summary: `${restored} restored, ${removed} removed`,
      projectId: project.id,
      result: 'ok',
    },
    now,
  );
  return { restored, removed };
}
