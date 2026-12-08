import type { Project } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { CoreError } from '../errors';
import { isInside } from '../projects';
import { writeFileAtomic } from '../storage/backup';

/** Largest file an agent reads or writes in one go. */
export const MAX_FILE_BYTES = 1_000_000;
/** Largest file an agent may overwrite or delete: its original is copied first, for undo. */
export const MAX_ORIGINAL_BYTES = 50_000_000;
export const MAX_LIST = 500;

// Windows device names (CON, NUL, COM1…) open a device, not a file, whatever folder they are in.
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

const outside = () => new CoreError('outside');

/** The project's folder as it is now: refused if it was moved, deleted or swapped for a link. */
function projectRoot(project: Project): string {
  let real: string;
  try {
    real = realpathSync.native(project.path);
    if (!statSync(real).isDirectory()) throw outside();
  } catch {
    throw outside();
  }
  if (real.toLowerCase() !== project.path.toLowerCase()) throw outside();
  return real;
}

export interface InProject {
  abs: string;
  /** Normalised, with forward slashes; '' is the project folder itself. */
  rel: string;
}

/**
 * Where `rel` lands inside the project, checked again on every call (a link can appear at any time).
 * Refused: absolute paths, `..`, drive letters, alternate data streams (`a:b`), device names, names
 * Windows would silently change (trailing dot or space), and any existing part whose real path leaves
 * the project (a symlink or junction pointing out).
 * shortcut: a folder swapped for a junction between this check and the file call is not caught;
 * close it with handle-based checks if agents ever share a folder with untrusted local processes.
 */
/** Past this many folders the scan gives up and counts as "may leave": the command then asks. */
const MAX_SCAN_DIRS = 20_000;

/**
 * Whether a link or junction under `root` leads outside all of `inside` (or cannot be followed).
 * Programs like findstr /s, rg or tree walk into links; the file tools never do. Links that stay
 * inside (pnpm's own in node_modules) are fine. shortcut: hard links are not looked for (pnpm makes
 * every package file one); revisit if a tool can make them without asking.
 */
export async function linkLeaves(root: string, inside: string[]): Promise<boolean> {
  const stack = [root];
  for (let dirs = 0; stack.length; dirs++) {
    if (dirs >= MAX_SCAN_DIRS) return true;
    const dir = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable for us is unreadable for the command too
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isSymbolicLink()) {
        const real = await realpath(path).catch(() => null);
        if (!real || !inside.some((r) => isInside(real, r))) return true;
      } else if (e.isDirectory() && e.name.toLowerCase() !== '.git') stack.push(path);
    }
  }
  return false;
}

export function resolveIn(project: Project, rel: string): InProject {
  const root = projectRoot(project);
  if (rel.length > 1000 || rel.includes('\0') || isAbsolute(rel) || /^[a-z]:/i.test(rel))
    throw outside();
  const parts = rel.split(/[\\/]+/).filter((p) => p !== '' && p !== '.');
  if (
    parts.some(
      (p) =>
        p === '..' ||
        // git's own folder: hooks and config there run programs; agents never touch it.
        p.toLowerCase() === '.git' ||
        // 8.3 short names (GIT~1) reach a folder by another name: never accepted.
        /~\d/.test(p) ||
        // Bidi and other invisible format characters make a name read as another one.
        /\p{Cf}/u.test(p) ||
        p.includes(':') ||
        /[<>"|?*\x00-\x1f]/.test(p) ||
        /[ .]$/.test(p) ||
        RESERVED.test(p),
    )
  )
    throw outside();
  const abs = join(root, ...parts);
  // The deepest part that exists, by its real path, must still be inside the project.
  for (let probe = abs; ;) {
    let real: string | undefined;
    try {
      real = realpathSync.native(probe);
    } catch {
      const up = dirname(probe);
      if (up === probe) throw outside();
      probe = up;
      continue;
    }
    if (!isInside(real, root)) throw outside();
    // By its real (long) name, nothing on the way may be git's folder either.
    if (
      relative(root, real)
        .split(sep)
        .some((s) => s.toLowerCase() === '.git')
    )
      throw outside();
    break;
  }
  return { abs, rel: parts.join('/') };
}

export interface Entry {
  name: string;
  kind: 'file' | 'dir' | 'link';
  /** Bytes, files only. */
  size: number | null;
}

/** One folder's entries, sorted; links are listed, never followed. */
export function listDir(project: Project, rel: string): { entries: Entry[]; truncated: boolean } {
  const { abs } = resolveIn(project, rel);
  let dirents;
  try {
    dirents = readdirSync(abs, { withFileTypes: true });
  } catch {
    throw new CoreError('not-found');
  }
  const entries = dirents
    .map((d): Entry => {
      const kind = d.isSymbolicLink() ? 'link' : d.isDirectory() ? 'dir' : 'file';
      let size: number | null = null;
      if (kind === 'file')
        try {
          size = lstatSync(join(abs, d.name)).size;
        } catch {
          // gone meanwhile
        }
      return { name: d.name, kind, size };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { entries: entries.slice(0, MAX_LIST), truncated: entries.length > MAX_LIST };
}

/** A file's stats, or null when nothing is there; folders are refused. */
function fileAt(abs: string) {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) throw new CoreError('not-a-file');
  return st;
}

/** A text file's content. Binary files and files over MAX_FILE_BYTES are refused. */
export function readText(project: Project, rel: string): string {
  const { abs } = resolveIn(project, rel);
  const st = fileAt(abs);
  if (!st) throw new CoreError('not-found');
  if (st.size > MAX_FILE_BYTES) throw new CoreError('too-big-file');
  // A hard link shares its content with a file that may live outside the project.
  if (st.nlink > 1) throw outside();
  const buf = readFileSync(abs);
  if (buf.includes(0)) throw new CoreError('binary');
  return buf.toString('utf8');
}

/**
 * Creates or replaces a text file, atomically (a fresh temp file, then rename: a crash leaves the
 * old file or the new one, never half of it). `before` runs first, to keep the original for undo.
 */
export function writeText(
  project: Project,
  rel: string,
  content: string,
  before: (target: InProject) => void,
): InProject {
  const target = resolveIn(project, rel);
  if (target.rel === '') throw new CoreError('not-a-file');
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new CoreError('too-big-file');
  const st = fileAt(target.abs);
  if (st && st.size > MAX_ORIGINAL_BYTES) throw new CoreError('too-big-file');
  before(target);
  mkdirSync(dirname(target.abs), { recursive: true });
  writeFileAtomic(target.abs, content, `${target.abs}.orquel-${randomUUID()}.tmp`);
  return target;
}

/**
 * Sends a file to the recycle bin (never a permanent delete). Folders are refused.
 * shortcut: files only; deleting a folder would need its whole tree kept for undo.
 */
export async function removeFile(
  project: Project,
  rel: string,
  trash: (abs: string) => Promise<void>,
  before: (target: InProject) => void,
): Promise<InProject> {
  const target = resolveIn(project, rel);
  if (target.rel === '') throw new CoreError('not-a-file');
  const st = fileAt(target.abs);
  if (!st) throw new CoreError('not-found');
  if (st.size > MAX_ORIGINAL_BYTES) throw new CoreError('too-big-file');
  before(target);
  await trash(target.abs);
  return target;
}
