import type { Project } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse, relative, sep } from 'node:path';
import { CoreError } from './errors';
import { logActivity } from './log/activity';
import { transaction, type Db } from './storage/db';

export const MAX_PROJECTS = 100;

/** True when `child` is `parent` or inside it (case-insensitive on Windows, like the file system). */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** A whole drive (any letter, `D:\`) or a network share root (`\\server\share\`): never a project. */
export function isRoot(path: string): boolean {
  const trim = (p: string) => p.replace(/[\\/]+$/, '');
  return trim(parse(path).root) === trim(path);
}

/**
 * Folders an agent must never work in or around: Windows, the program folders, the profile itself
 * and its AppData (credentials, browser data, other apps), and Orquel's own data folder.
 * A project may live inside the profile (Desktop, Documents…), never be it or contain it.
 */
export function protectedFolders(dataDir: string): { around: string[]; inside: string[] } {
  const env = process.env;
  const home = homedir();
  const system = [
    // `||`: main passes an empty string for a variable it did not have.
    env.SystemRoot || env.windir || 'C:\\Windows',
    env.ProgramFiles || 'C:\\Program Files',
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    env.ProgramData || 'C:\\ProgramData',
    env.APPDATA || join(home, 'AppData', 'Roaming'),
    env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
    join(home, 'AppData'),
    dataDir,
  ];
  // `around`: a project may not be or contain these; `inside`: nor sit inside them.
  return { around: [home, ...system], inside: system };
}

type ProjectRow = {
  id: string;
  name: string;
  path: string;
  created_at: number;
  isolate: number;
  memory: number;
};
const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  name: r.name,
  path: r.path,
  createdAt: r.created_at,
  isolate: r.isolate === 1,
  memory: r.memory === 1,
});

export function listProjects(db: Db): Project[] {
  return (
    db
      .prepare('SELECT * FROM projects ORDER BY name COLLATE NOCASE, created_at')
      .all() as ProjectRow[]
  ).map(toProject);
}

export function getProject(db: Db, id: string): Project | null {
  return listProjects(db).find((p) => p.id === id) ?? null;
}

/** Adds a folder the user picked. Stored by its real path, so links and junctions cannot widen it. */
export function addProject(db: Db, picked: string, dataDir: string, now = Date.now()): Project {
  let path: string;
  try {
    path = realpathSync.native(picked);
    if (!statSync(path).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new CoreError('bad-folder');
  }
  const { around, inside } = protectedFolders(dataDir);
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return p;
    }
  };
  if (
    isRoot(path) ||
    around.some((f) => isInside(real(f), path)) ||
    inside.some((f) => isInside(path, real(f)))
  )
    throw new CoreError('bad-folder');
  const projects = listProjects(db);
  if (projects.some((p) => isInside(path, p.path) || isInside(p.path, path)))
    throw new CoreError('overlap');
  if (projects.length >= MAX_PROJECTS) throw new CoreError('too-many');

  const project: Project = {
    id: randomUUID(),
    name: basename(path) || path,
    path,
    createdAt: now,
    isolate: true,
    memory: false,
  };
  db.prepare('INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)').run(
    project.id,
    project.name,
    project.path,
    project.createdAt,
  );
  logActivity(db, { kind: 'project.added', actor: 'user', summary: project.name }, now);
  return project;
}

/** The switch for worktrees; a worktree already made stays until it is applied or discarded. */
export function setIsolate(db: Db, id: string, isolate: boolean): Project {
  if (!db.prepare('UPDATE projects SET isolate = ? WHERE id = ?').run(isolate ? 1 : 0, id).changes)
    throw new CoreError('not-found');
  return getProject(db, id) as Project;
}

/** Whether this project's chats send the user's memory. */
export function setMemory(db: Db, id: string, memory: boolean): Project {
  if (!db.prepare('UPDATE projects SET memory = ? WHERE id = ?').run(memory ? 1 : 0, id).changes)
    throw new CoreError('not-found');
  return getProject(db, id) as Project;
}

/** Forgets the folder and its rules; the files on disk are not touched. */
export function removeProject(db: Db, id: string, now = Date.now()): void {
  const project = getProject(db, id);
  if (!project) throw new CoreError('not-found');
  transaction(db, () => {
    db.prepare("DELETE FROM permission_rules WHERE scope = 'project' AND scope_id = ?").run(id);
    db.prepare('UPDATE conversations SET project_id = NULL WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  });
  logActivity(db, { kind: 'project.removed', actor: 'user', summary: project.name }, now);
}
