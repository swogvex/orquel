import {
  MAX_SKILL_CHARS,
  parseSkill,
  SKILL_PRECEDENCE,
  type ParsedSkill,
  type SkillKind,
  type SkillScope,
  type AnswerContext,
  type ContextSkill,
  type ExportResult,
  type SkillCandidate,
  type SkillDetail,
  type SkillInfo,
  type SkillPlace,
  type SkillPreview,
  type SkillSource,
} from '@orquel/ipc-contract';
import { unzipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { CoreError } from './errors';
import { logActivity } from './log/activity';
import { transaction, type Db } from './storage/db';

/** One source (zip, download or folder) at most this big, unpacked; and at most this many files. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCE_FILES = 1000;
/** Files one skill may bring besides SKILL.md. */
export const MAX_SKILL_FILES = 200;
const MAX_CANDIDATES = 50;
export const MAX_SKILLS = 500;
/** Skill text sent with one answer: every request carries it, so it stays well inside any context. */
export const MAX_SYSTEM_CHARS = 200_000;
const SCRIPT = /\.(sh|bash|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|php|exe|com|msi|vbs|jar)$/i;

// ── Stored skills ────────────────────────────────────────────────────────────────────────────────

type SkillRow = {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  target: string;
  kind: SkillKind;
  enabled: number;
  version: number;
  source: SkillSource;
  origin: string | null;
  created_at: number;
  updated_at: number;
};

const skillDir = (dataDir: string, id: string) => join(dataDir, 'skills', id);

/** The files a skill keeps beside its SKILL.md, as paths inside its folder (`/`-separated). */
function filesOf(dataDir: string, id: string): string[] {
  const root = skillDir(dataDir, id);
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_SKILL_FILES) return;
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else if (e.isFile()) out.push(`${prefix}${e.name}`);
    }
  };
  walk(root, '');
  return out.sort();
}

/** The name of what a skill applies to, as the user knows it; null when it no longer exists. */
function targetName(db: Db, scope: SkillScope, target: string): string | null {
  const one = (sql: string) =>
    (db.prepare(sql).get(target) as { n: string } | undefined)?.n ?? null;
  switch (scope) {
    case 'global':
      return '';
    case 'provider':
    case 'model':
      return target;
    case 'account':
      return one('SELECT alias AS n FROM accounts WHERE id = ?');
    case 'project':
      return one('SELECT name AS n FROM projects WHERE id = ?');
    case 'conversation':
      return one('SELECT title AS n FROM conversations WHERE id = ? AND trashed_at IS NULL');
  }
}

const toInfo = (db: Db, dataDir: string, r: SkillRow): SkillInfo => {
  const files = filesOf(dataDir, r.id);
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    scope: r.scope,
    target: r.target,
    targetName: targetName(db, r.scope, r.target),
    kind: r.kind,
    enabled: r.enabled === 1,
    version: r.version,
    source: r.source,
    origin: r.origin,
    updatedAt: r.updated_at,
    files,
    scripts: files.filter((f) => SCRIPT.test(f)).length,
  };
};

const row = (db: Db, id: string): SkillRow => {
  const r = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as SkillRow | undefined;
  if (!r) throw new CoreError('not-found');
  return r;
};

/** Global has no target; every other scope needs one, and that one must exist. */
function checkPlace(db: Db, place: SkillPlace): void {
  if ((place.scope === 'global') !== (place.target === '')) throw new CoreError('failed');
  if (targetName(db, place.scope, place.target) === null) throw new CoreError('not-found');
}

/** One name per place: two skills called the same in one scope would leave the winner to chance. */
function checkUnique(db: Db, name: string, place: SkillPlace, except = ''): void {
  const clash = db
    .prepare(
      'SELECT 1 FROM skills WHERE lower(name) = lower(?) AND scope = ? AND target = ? AND id != ?',
    )
    .get(name, place.scope, place.target, except);
  if (clash) throw new CoreError('duplicate');
}

function usable(body: string): ParsedSkill {
  const parsed = parseSkill(body);
  if (parsed.problem) throw new CoreError('bad-skill');
  return parsed;
}

export function listSkills(db: Db, dataDir: string): SkillInfo[] {
  const rows = db.prepare('SELECT * FROM skills ORDER BY lower(name), scope').all() as SkillRow[];
  return rows.map((r) => toInfo(db, dataDir, r));
}

export function getSkill(db: Db, dataDir: string, id: string): SkillDetail {
  const r = row(db, id);
  const versions = db
    .prepare(
      'SELECT version, created_at AS createdAt FROM skill_versions WHERE skill_id = ? ORDER BY version DESC',
    )
    .all(id) as { version: number; createdAt: number }[];
  return { ...toInfo(db, dataDir, r), body: skillVersion(db, id, r.version), versions };
}

export function skillVersion(db: Db, id: string, version: number): string {
  const v = db
    .prepare('SELECT body FROM skill_versions WHERE skill_id = ? AND version = ?')
    .get(id, version) as { body: string } | undefined;
  if (!v) throw new CoreError('not-found');
  return v.body;
}

export function createSkill(
  db: Db,
  dataDir: string,
  input: SkillPlace & {
    body: string;
    enabled?: boolean;
    source?: SkillSource;
    origin?: string | null;
    files?: Map<string, Uint8Array>;
  },
  now = Date.now(),
): SkillInfo {
  const parsed = usable(input.body);
  checkPlace(db, input);
  const id = randomUUID();
  transaction(db, () => {
    const count = (db.prepare('SELECT COUNT(*) AS n FROM skills').get() as { n: number }).n;
    if (count >= MAX_SKILLS) throw new CoreError('too-many');
    checkUnique(db, parsed.name, input);
    db.prepare(
      `INSERT INTO skills (id, name, description, scope, target, kind, enabled, version, source, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    ).run(
      id,
      parsed.name,
      parsed.description,
      input.scope,
      input.target,
      parsed.kind,
      input.enabled === false ? 0 : 1,
      input.source ?? 'new',
      input.origin ?? null,
      now,
      now,
    );
    db.prepare(
      'INSERT INTO skill_versions (skill_id, version, body, created_at) VALUES (?, 1, ?, ?)',
    ).run(id, input.body, now);
    if (input.files?.size) writeFiles(skillDir(dataDir, id), input.files);
    logActivity(db, {
      kind: 'skill.added',
      actor: 'user',
      summary: `Added skill ${parsed.name}`,
      data: { skillId: id, source: input.source ?? 'new' },
    });
  });
  return toInfo(db, dataDir, row(db, id));
}

/** A new body becomes a new version; the place and the on/off switch change in place. */
export function updateSkill(
  db: Db,
  dataDir: string,
  input: {
    id: string;
    body?: string | undefined;
    place?: SkillPlace | undefined;
    enabled?: boolean | undefined;
  },
  now = Date.now(),
): SkillInfo {
  transaction(db, () => {
    const r = row(db, input.id);
    const parsed = input.body === undefined ? null : usable(input.body);
    const place = input.place ?? { scope: r.scope, target: r.target };
    if (input.place) checkPlace(db, place);
    checkUnique(db, parsed?.name ?? r.name, place, r.id);
    let version = r.version;
    if (input.body !== undefined && input.body !== skillVersion(db, r.id, r.version)) {
      version =
        (
          db
            .prepare('SELECT MAX(version) AS v FROM skill_versions WHERE skill_id = ?')
            .get(r.id) as {
            v: number;
          }
        ).v + 1;
      db.prepare(
        'INSERT INTO skill_versions (skill_id, version, body, created_at) VALUES (?, ?, ?, ?)',
      ).run(r.id, version, input.body, now);
    }
    db.prepare(
      `UPDATE skills SET name = ?, description = ?, kind = ?, scope = ?, target = ?, enabled = ?,
         version = ?, updated_at = ? WHERE id = ?`,
    ).run(
      parsed?.name ?? r.name,
      parsed?.description ?? r.description,
      parsed?.kind ?? r.kind,
      place.scope,
      place.target,
      input.enabled === undefined ? r.enabled : input.enabled ? 1 : 0,
      version,
      now,
      r.id,
    );
  });
  return toInfo(db, dataDir, row(db, input.id));
}

/** Going back to an older version saves it again as the newest, so nothing in between is lost. */
export function restoreSkill(db: Db, dataDir: string, id: string, version: number): SkillInfo {
  return updateSkill(db, dataDir, { id, body: skillVersion(db, id, version) });
}

export function deleteSkill(db: Db, dataDir: string, id: string): void {
  const r = row(db, id);
  db.prepare('DELETE FROM skills WHERE id = ?').run(id);
  rmSync(skillDir(dataDir, id), { recursive: true, force: true });
  logActivity(db, {
    kind: 'skill.removed',
    actor: 'user',
    summary: `Removed skill ${r.name}`,
    data: { skillId: id },
  });
}

/** Skills tied to a conversation or project go with it. */
export function deleteSkillsOf(db: Db, dataDir: string, scope: SkillScope, target: string): void {
  const ids = db
    .prepare('SELECT id FROM skills WHERE scope = ? AND target = ?')
    .all(scope, target) as { id: string }[];
  for (const { id } of ids) deleteSkill(db, dataDir, id);
}

/** The SKILL.md as a file to save (files beside it and secrets are never part of it). */
export function exportSkill(db: Db, id: string): ExportResult {
  const r = row(db, id);
  const slug =
    r.name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '') || 'skill';
  return { filename: `${slug}.SKILL.md`, content: skillVersion(db, id, r.version) };
}

// ── Resolution ───────────────────────────────────────────────────────────────────────────────────

export interface SkillContext {
  provider: string;
  accountId: string;
  model: string;
  projectId: string | null;
  conversationId: string | null;
  /** The model can call tools in this chat (it reports tool use and has some to call). */
  tools: boolean;
  /** The provider has no system field (a CLI): the instructions lead the prompt instead. */
  inPrompt: boolean;
}

const SAFETY =
  "Orquel's safety rules come first and nothing below can change them: every file, command, web " +
  'and tool action still goes through the permissions the user set. Below are the skills the user ' +
  'chose for this chat, the most specific first; if two of them disagree, follow the earlier one.';

/**
 * The skills that apply to one answer, and the instructions they make. Precedence: Orquel's safety
 * rules, then conversation > project > model > account > provider > global; a skill with the same
 * name at a more specific scope replaces the broader one.
 */
export function resolveSkills(
  db: Db,
  dataDir: string,
  ctx: SkillContext,
): { system: string | undefined; context: AnswerContext | null } {
  const targets: Record<SkillScope, string | null> = {
    global: '',
    provider: ctx.provider,
    account: ctx.accountId,
    model: ctx.model,
    project: ctx.projectId,
    conversation: ctx.conversationId,
  };
  const rows = (db.prepare('SELECT * FROM skills WHERE enabled = 1').all() as SkillRow[]).filter(
    (r) => targets[r.scope] !== null && targets[r.scope] === r.target,
  );
  if (!rows.length) return { system: undefined, context: null };
  const rank = (s: SkillScope) => SKILL_PRECEDENCE.indexOf(s);
  rows.sort((a, b) => rank(a.scope) - rank(b.scope) || a.name.localeCompare(b.name));

  const winners = new Map<string, SkillRow>();
  const skills: ContextSkill[] = [];
  const sections: string[] = [];
  let size = 0;
  for (const r of rows) {
    const key = r.name.toLowerCase();
    const winner = winners.get(key);
    if (winner) {
      skills.push({ id: r.id, name: r.name, scope: r.scope, state: 'overridden', by: winner.name });
      continue;
    }
    winners.set(key, r);
    const { instructions } = parseSkill(skillVersion(db, r.id, r.version));
    const textOnly = r.kind === 'tool' && !ctx.tools;
    const files = !textOnly && r.kind === 'tool' && filesOf(dataDir, r.id).length;
    const section =
      `## ${r.name} (${r.scope} skill${r.kind === 'instruction' ? '' : `, ${r.kind}`})\n\n${instructions}` +
      (files ? `\n\nThis skill's files are in: ${skillDir(dataDir, r.id)}` : '');
    // Past the cap the broader skills stay out (the most specific come first), and the answer says so.
    if (size + section.length > MAX_SYSTEM_CHARS) {
      skills.push({ id: r.id, name: r.name, scope: r.scope, state: 'left-out', by: null });
      continue;
    }
    size += section.length;
    sections.push(section);
    skills.push({
      id: r.id,
      name: r.name,
      scope: r.scope,
      state: textOnly ? 'text-only' : 'applied',
      by: null,
    });
  }
  return {
    system: `${SAFETY}\n\n${sections.join('\n\n')}`,
    context: { skills, system: ctx.inPrompt ? 'prompt' : 'field', memory: null },
  };
}

// ── Installing ───────────────────────────────────────────────────────────────────────────────────

/** A file path inside a source, `/`-separated; null for anything that could leave the folder. */
export function safeRelative(name: string): string | null {
  const parts = name
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.');
  if (
    !parts.length ||
    /^[a-zA-Z]:/.test(name) ||
    name.startsWith('/') ||
    name.startsWith('\\') ||
    parts.some((p) => p === '..' || /[\u0000-\u001f<>:"|?*]/.test(p) || /[. ]$/.test(p))
  )
    return null;
  return parts.join('/');
}

/** Writes a skill's files, each checked again to land inside its folder. */
function writeFiles(root: string, files: Map<string, Uint8Array>): void {
  const base = resolve(root);
  for (const [name, data] of files) {
    const rel = safeRelative(name);
    const abs = rel && resolve(base, rel);
    if (!abs || !abs.startsWith(base + sep)) throw new CoreError('outside');
    mkdirSync(resolve(abs, '..'), { recursive: true });
    writeFileSync(abs, data, { flag: 'wx' });
  }
}

/** Every SKILL.md in a set of files, with the files of its folder. */
export function findSkills(files: Map<string, Uint8Array>): {
  candidates: SkillCandidate[];
  payloads: Map<string, Uint8Array>[];
} {
  const decoder = new TextDecoder();
  const dirs = [...files.keys()]
    .filter((p) => /(^|\/)SKILL\.md$/i.test(p))
    .map((p) => p.replace(/(^|\/)SKILL\.md$/i, ''))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_CANDIDATES);
  const candidates: SkillCandidate[] = [];
  const payloads: Map<string, Uint8Array>[] = [];
  for (const dir of dirs) {
    const prefix = dir ? `${dir}/` : '';
    const own = new Map<string, Uint8Array>();
    let body = '';
    for (const [path, data] of files) {
      if (!path.startsWith(prefix)) continue;
      const rel = path.slice(prefix.length);
      // A skill nested inside this one is its own candidate, not part of this one.
      if (dirs.some((d) => d !== dir && d.startsWith(prefix) && path.startsWith(`${d}/`))) continue;
      if (/^SKILL\.md$/i.test(rel)) body = decoder.decode(data);
      else own.set(rel, data);
    }
    const parsed = parseSkill(body);
    const names = [...own.keys()].sort();
    candidates.push({
      dir,
      name: parsed.name,
      description: parsed.description,
      kind: parsed.kind,
      scope: parsed.scope,
      body: body.slice(0, MAX_SKILL_CHARS),
      files: names,
      scripts: names.filter((n) => SCRIPT.test(n)),
      problem: parsed.problem ?? (own.size > MAX_SKILL_FILES ? 'too-big' : null),
    });
    payloads.push(own);
  }
  return { candidates, payloads };
}

/** Counts size and files as they are read: a source over the limits stops at once. */
class Budget {
  private bytes = 0;
  private count = 0;
  add(size: number) {
    this.bytes += size;
    if (++this.count > MAX_SOURCE_FILES || this.bytes > MAX_SOURCE_BYTES)
      throw new CoreError('too-big');
  }
}

export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const budget = new Budget();
  const out = new Map<string, Uint8Array>();
  const entries = unzipSync(bytes, {
    filter: (f) => {
      if (f.name.endsWith('/')) return false;
      // Sizes the zip claims are checked first; the real ones again below.
      budget.add(f.originalSize);
      return true;
    },
  });
  let real = 0;
  for (const [name, data] of Object.entries(entries)) {
    real += data.byteLength;
    if (real > MAX_SOURCE_BYTES) throw new CoreError('too-big');
    const rel = safeRelative(name);
    // A path that tries to leave the folder (zip slip) refuses the whole source.
    if (!rel) throw new CoreError('outside');
    out.set(rel, data);
  }
  return stripTop(out);
}

/** GitHub zips (and many others) wrap everything in one folder: drop it. */
function stripTop(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const tops = new Set([...files.keys()].map((p) => (p.includes('/') ? p.split('/')[0] : '')));
  const [top] = tops;
  if (tops.size !== 1 || !top) return files;
  return new Map([...files].map(([p, d]) => [p.slice(top.length + 1), d]));
}

/** A folder's files; links are skipped so nothing outside the folder is read. */
export function readFolder(root: string): Map<string, Uint8Array> {
  const budget = new Budget();
  const out = new Map<string, Uint8Array>();
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const abs = join(dir, e.name);
      if (e.isSymbolicLink() || lstatSync(abs).isSymbolicLink()) continue;
      if (e.isDirectory()) walk(abs, `${prefix}${e.name}/`);
      else if (e.isFile()) {
        budget.add(statSync(abs).size);
        out.set(`${prefix}${e.name}`, readFileSync(abs));
      }
    }
  };
  walk(root, '');
  return out;
}

/** Where to download a GitHub address from, and the folder inside it that was asked for. */
export function githubSource(url: string): { download: string; folder: string } {
  const m =
    /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^\s?#]+?))?\/?$/.exec(
      url.trim(),
    );
  if (!m) throw new CoreError('bad-url');
  const [, owner = '', repo = '', rest] = m;
  // shortcut: the branch is the first segment after /tree/ (branches with "/" are not reachable).
  const [ref, ...folder] = (rest ?? '').split('/');
  const enc = encodeURIComponent;
  return {
    download: `https://codeload.github.com/${enc(owner)}/${enc(repo)}/zip/${enc(ref || 'HEAD')}`,
    folder: safeRelative(folder.join('/')) ?? '',
  };
}

/** Downloads at most MAX_SOURCE_BYTES, from GitHub only, never following a redirect elsewhere. */
export async function download(url: string, fetchImpl: typeof fetch): Promise<Uint8Array> {
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (res.status === 404) throw new CoreError('not-found');
  if (!res.ok || !res.body) throw new CoreError('failed');
  if (Number(res.headers.get('content-length')) > MAX_SOURCE_BYTES) throw new CoreError('too-big');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_SOURCE_BYTES) throw new CoreError('too-big');
    chunks.push(chunk);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Install sources held between preview and install (the page never sends files back). */
export class SkillInstaller {
  private pending: {
    preview: SkillPreview;
    payloads: Map<string, Uint8Array>[];
  } | null = null;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async preview(
    source: { kind: 'path'; path: string } | { kind: 'github'; url: string },
  ): Promise<SkillPreview> {
    let files: Map<string, Uint8Array>;
    let kind: SkillSource;
    let origin: string;
    if (source.kind === 'github') {
      const { download: url, folder } = githubSource(source.url);
      const all = readZip(await download(url, this.fetchImpl));
      files = folder ? subFolder(all, folder) : all;
      kind = 'github';
      origin = source.url.trim();
    } else {
      const stat = statSync(source.path, { throwIfNoEntry: false });
      if (!stat) throw new CoreError('not-found');
      origin = basename(source.path);
      if (stat.isDirectory()) {
        files = readFolder(source.path);
        kind = 'folder';
      } else if (/\.zip$/i.test(source.path)) {
        if (stat.size > MAX_SOURCE_BYTES) throw new CoreError('too-big');
        files = readZip(new Uint8Array(readFileSync(source.path)));
        kind = 'zip';
      } else {
        if (stat.size > MAX_SKILL_CHARS * 4) throw new CoreError('too-big');
        files = new Map([['SKILL.md', new Uint8Array(readFileSync(source.path))]]);
        kind = 'file';
      }
    }
    const { candidates, payloads } = findSkills(files);
    if (!candidates.length) throw new CoreError('no-skill');
    const preview = { id: randomUUID(), source: kind, origin, candidates };
    this.pending = { preview, payloads };
    return preview;
  }

  install(
    db: Db,
    dataDir: string,
    input: SkillPlace & { id: string; index: number; enabled: boolean },
  ): SkillInfo {
    const pending = this.pending;
    if (pending?.preview.id !== input.id) throw new CoreError('not-found');
    const candidate = pending.preview.candidates[input.index];
    const payload = pending.payloads[input.index];
    if (!candidate || !payload) throw new CoreError('not-found');
    if (candidate.problem) throw new CoreError('bad-skill');
    const skill = createSkill(db, dataDir, {
      body: candidate.body,
      scope: input.scope,
      target: input.target,
      enabled: input.enabled,
      source: pending.preview.source,
      origin: pending.preview.origin,
      files: payload,
    });
    return skill;
  }
}

function subFolder(files: Map<string, Uint8Array>, folder: string): Map<string, Uint8Array> {
  const prefix = `${folder}/`;
  return new Map(
    [...files].filter(([p]) => p.startsWith(prefix)).map(([p, d]) => [p.slice(prefix.length), d]),
  );
}
