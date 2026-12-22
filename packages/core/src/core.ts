import { Approvals } from './agent/approvals';
import type { ChatEvent, CoreRequest, CoreResult, RecoveryStatus } from '@orquel/ipc-contract';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { listAgentActivity, logActivity, pruneActivity } from './log/activity';
import { openSignIn } from './providers/cli';
import {
  createBackup,
  DB_FILE,
  deleteBackup,
  encryptPlainBackups,
  listBackups,
  pruneBackups,
  restoreBackup,
  verifyBackup,
  setAsideDamaged,
  storageBytes,
  writeFileAtomic,
} from './storage/backup';
import {
  encryptIfPlain,
  isIntact,
  migrate,
  openDb,
  pendingMigrations,
  schemaVersion,
  type Db,
} from './storage/db';
import { MIGRATIONS, type Migration } from './storage/migrations';
import { CoreError } from './errors';
import { exportConversation } from './export';
import { arenaStats, clearArena } from './arena';
import { setCap, setCapPolicy, usageCsv, usageSummary } from './usage';
import {
  parseExports,
  previewImport,
  readExportFiles,
  runImport,
  type ImportedConversation,
} from './import';
import { randomUUID } from 'node:crypto';
import {
  deleteConversation,
  getConversation,
  getDraft,
  saveDraft,
  switchBranch,
  listConversations,
  restoreConversation,
  tidyConversations,
  setConversationBrowser,
  setConversationProject,
  trashConversation,
  updateConversation,
} from './conversations';
import { ProviderService, type Adapters, type AgentHost } from './providers/service';
import { deleteRecipe, listRecipes, parsePlan, planPrompt, saveRecipe } from './tasks/coordinator';
import { TaskEngine } from './tasks/engine';
import { addServer, getServer, listServers, McpManager } from './mcp/manager';
import {
  addProject,
  getProject,
  listProjects,
  removeProject,
  setIsolate,
  setMemory,
} from './projects';
import { needsLicence, syncTrial } from './access';
import { deleteFact, listMemory, saveFact, setExcluded } from './memory';
import { findArtifacts } from '@orquel/ipc-contract';
import { undoRun } from './agent/snapshots';
import {
  activeWorkspace,
  reviewApply,
  reviewDiff,
  reviewDiscard,
  reviewStatus,
  sweepWorktrees,
} from './agent/worktrees';
import { allow, disallow, listAllowed } from './agent/commands';
import { getPermissions, setMode, setPermission } from './permissions';
import {
  createSkill,
  deleteSkill,
  deleteSkillsOf,
  exportSkill,
  getSkill,
  listSkills,
  restoreSkill,
  SkillInstaller,
  skillVersion,
  updateSkill,
} from './skills';

const DAY = 24 * 60 * 60 * 1000;
/** Commands that talk to a provider and so answer with a promise. */
type AsyncCommand =
  'accounts.test' | 'models.list' | 'tasks.plan' | 'runs.undo' | 'skills.preview' | 'mcp.test';
/** Manual backups are full copies that are never pruned, so a burst of clicks (or a script) is capped. */
export const MANUAL_BACKUP_INTERVAL_MS = 10_000;
/** Present while the core runs; still there at the next start means the last session crashed. */
const RUNNING_MARKER = 'core.running';

export { CoreError };

/**
 * Owns the encrypted database for one data directory: startup checks, migrations, backups and
 * restore. `key` is the 256-bit database key (hex); main keeps it in the OS-protected secrets file.
 */
export class Core {
  private db: Db | undefined;
  private status: RecoveryStatus = { state: 'ok' };
  /** Free mode: what needs a licence is refused (access.ts). */
  private free = false;
  /** The export read by the last preview, until it is imported or another one is read. */
  private pendingImport: { id: string; conversations: ImportedConversation[] } | null = null;
  private readonly providers: ProviderService;
  private readonly tasks: TaskEngine;
  readonly approvals: Approvals;
  private readonly skillInstaller = new SkillInstaller();
  /** Running MCP servers; all stopped when the core closes. */
  readonly mcp: McpManager;

  constructor(
    private readonly dataDir: string,
    private readonly key: string,
    private readonly migrations: readonly Migration[] = MIGRATIONS,
    emit: (event: ChatEvent) => void = () => undefined,
    adapters?: Adapters,
    /** Tasks or approvals changed: the pages showing them ask again. */
    onChanged: (what: 'tasks' | 'approvals') => void = () => undefined,
    /** Sends a file to the recycle bin; only main can, so the host asks it. */
    private readonly trash: (abs: string) => Promise<void> = () =>
      Promise.reject(new CoreError('failed')),
    /** An agent's browser action; only main has the pages, so the host asks it. */
    browse: AgentHost['browse'] = () => Promise.reject(new CoreError('failed')),
    mcp = new McpManager(),
  ) {
    this.mcp = mcp;
    this.approvals = new Approvals(
      () => this.requireDb(),
      () => onChanged('approvals'),
    );
    this.providers = new ProviderService(() => this.requireDb(), emit, adapters, {
      approvals: this.approvals,
      dataDir,
      trash,
      browse,
      mcp,
    });
    this.tasks = new TaskEngine(
      () => this.requireDb(),
      this.providers,
      () => onChanged('tasks'),
    );
  }

  /** Set before start, from launch on: closed until the first licence.sync. */
  set gated(gated: boolean) {
    this.free = gated;
    this.providers.free = gated;
  }

  start(now = new Date()): RecoveryStatus {
    mkdirSync(this.dataDir, { recursive: true });
    const file = join(this.dataDir, DB_FILE);
    const existed = existsSync(file);
    const crashed = existsSync(this.marker);
    writeFileAtomic(this.marker, String(process.pid));

    encryptPlainBackups(this.dataDir, this.key);
    let db: Db | undefined;
    try {
      // Data from before encryption is encrypted in place, once (backups just below).
      if (existed) encryptIfPlain(file, this.key);
      db = openDb(file, this.key);
      if (existed && crashed && !isIntact(db)) throw new CoreError('damaged');
      const pending = pendingMigrations(db, this.migrations);
      if (pending.length && schemaVersion(db) > 0) createBackup(db, this.dataDir, 'migration', now);
      migrate(db, this.migrations);
      if (existed && crashed)
        logActivity(db, {
          kind: 'app.recovered',
          actor: 'app',
          summary: 'Recovered after an unexpected exit',
        });
      // A file that opens but lacks our tables fails here, and counts as damaged too.
      pruneActivity(db, undefined, now.getTime());
      tidyConversations(db, now.getTime());
      this.db = db;
      this.sweep();
      this.tasks.recover();
      // Older schemas (tests that stop before migration 12) have no approvals yet.
      if (this.migrations.some((m) => m.version === 12))
        this.approvals.expireLeftovers(now.getTime());
    } catch (error) {
      db?.close();
      this.db = undefined;
      if (error instanceof Error && error.message === 'database is newer than this app')
        throw new CoreError('newer-version');
      this.status = { state: 'corrupt', latestBackup: listBackups(this.dataDir)[0]?.id ?? null };
      return this.status;
    }

    this.db = db;
    this.status = existed && crashed ? { state: 'recovered' } : { state: 'ok' };
    try {
      this.dailyBackup(now);
    } catch (error) {
      // A failed backup must not keep the app from opening; the hourly check tries again.
      console.error('daily backup failed', error);
    }
    return this.status;
  }

  /** One automatic backup per 24 h; old automatic ones are pruned. Safe to call often. */
  dailyBackup(now = new Date()): void {
    if (!this.db) return;
    const last = listBackups(this.dataDir).find((b) => b.reason === 'daily');
    if (!last || now.getTime() - last.createdAt >= DAY)
      createBackup(this.db, this.dataDir, 'daily', now);
    pruneBackups(this.dataDir);
  }

  handle<C extends CoreRequest['cmd']>(
    request: CoreRequest & { cmd: C },
  ): C extends AsyncCommand ? Promise<CoreResult<C>> : CoreResult<C>;
  handle(request: CoreRequest): unknown {
    if (this.free && needsLicence(request, () => this.requireDb())) throw new CoreError('licence');
    switch (request.cmd) {
      case 'licence.sync': {
        const access = syncTrial(this.requireDb(), request.mark, request.licensed);
        this.gated = access.mode === 'free';
        return access;
      }
      case 'accounts.list':
        return this.providers.listAccounts();
      case 'accounts.test':
        return this.providers.test(
          request.provider,
          request.key,
          request.baseUrl,
          request.accountId,
        );
      case 'accounts.add':
        return this.providers.addAccount(request);
      case 'accounts.keyChanged':
        this.providers.keyChanged(request.id, request.keyHint);
        return null;
      case 'accounts.rename':
        this.providers.renameAccount(request.id, request.alias);
        return null;
      case 'accounts.setPreferred':
        this.providers.setPreferred(request.id);
        return null;
      case 'accounts.remove':
        this.providers.removeAccount(request.id);
        return null;
      case 'models.list':
        return this.providers.listModels(request.accountId, request.key, request.refresh);
      case 'chat.send':
        this.providers.send(request);
        return null;
      case 'chat.compare':
        this.providers.compare(request);
        return null;
      case 'conversations.keep':
        this.providers.keep(request.streamId, request.conversationId);
        return null;
      case 'import.preview': {
        const db = this.requireDb();
        let conversations: ImportedConversation[];
        try {
          const texts = readExportFiles(request.paths);
          // No conversations file anywhere: not an export (users.json alone, a random zip…).
          if (!texts.length) throw new CoreError('bad-export');
          conversations = parseExports(texts);
        } catch (error) {
          if (error instanceof CoreError) throw error;
          throw new CoreError('bad-export');
        }
        const id = randomUUID();
        this.pendingImport = { id, conversations };
        return { id, ...previewImport(db, conversations) };
      }
      case 'import.run': {
        if (this.pendingImport?.id !== request.id) throw new CoreError('not-found');
        const result = runImport(this.requireDb(), this.pendingImport.conversations);
        this.pendingImport = null;
        return result;
      }
      case 'arena.stats':
        return arenaStats(this.requireDb(), request.blindOnly);
      case 'arena.clear':
        clearArena(this.requireDb());
        return null;
      case 'usage.summary':
        return usageSummary(this.requireDb());
      case 'usage.setCap':
        if (!setCap(this.requireDb(), request.accountId, request.cap, request.capWarn))
          throw new CoreError('not-found');
        return null;
      case 'usage.exportCsv':
        return usageCsv(this.requireDb());
      case 'usage.setPolicy':
        setCapPolicy(this.requireDb(), request.policy);
        return null;
      case 'tasks.list':
        return this.tasks.list();
      case 'tasks.get':
        return this.tasks.get(request.id);
      case 'tasks.create':
        return this.tasks.create({
          title: request.title,
          prompt: request.prompt,
          accountId: request.accountId,
          model: request.model,
          effort: request.effort,
          key: request.key,
        });
      case 'tasks.act':
        this.tasks.act(request.id, request.action, request.key);
        return null;
      case 'tasks.plan':
        return this.providers
          .generate({
            accountId: request.coordinator.accountId,
            key: request.key,
            model: request.coordinator.model,
            effort: request.coordinator.effort,
            messages: [{ role: 'user', content: planPrompt(request.request, request.choices) }],
            signal: AbortSignal.timeout(180_000),
          })
          .then((answer) => parsePlan(answer.content, request.choices));
      case 'tasks.approve':
        return this.tasks.approve({
          request: request.request,
          coordinator: request.coordinator,
          steps: request.steps,
          keys: request.keys,
        });
      case 'recipes.list':
        return listRecipes(this.requireDb());
      case 'recipes.save':
        return saveRecipe(this.requireDb(), request.name, request.steps);
      case 'recipes.delete':
        deleteRecipe(this.requireDb(), request.id);
        return null;
      case 'tasks.pauseAll':
        this.tasks.pauseAll();
        return null;
      case 'tasks.resumeAll':
        this.tasks.resumeAll();
        return null;
      case 'projects.list':
        return listProjects(this.requireDb());
      case 'projects.add':
        return addProject(this.requireDb(), request.path, this.dataDir);
      case 'projects.remove':
        removeProject(this.requireDb(), request.id);
        deleteSkillsOf(this.requireDb(), this.dataDir, 'project', request.id);
        this.sweep();
        return null;
      case 'projects.setIsolate':
        return setIsolate(this.requireDb(), request.id, request.isolate);
      case 'projects.setMemory':
        return setMemory(this.requireDb(), request.id, request.memory);
      case 'memory.list':
        return listMemory(this.requireDb());
      case 'memory.save':
        return saveFact(this.requireDb(), request);
      case 'memory.delete':
        deleteFact(this.requireDb(), request.id);
        return null;
      case 'memory.setExcluded':
        return setExcluded(this.requireDb(), request.provider, request.excluded);
      case 'artifact.get': {
        const row = this.requireDb()
          .prepare("SELECT content FROM messages WHERE id = ? AND role = 'assistant'")
          .get(request.messageId) as { content: string } | undefined;
        const artifact = row && findArtifacts(row.content)[request.index];
        if (!artifact) throw new CoreError('not-found');
        return artifact;
      }
      case 'review.status':
        return reviewStatus(this.requireDb(), this.dataDir, request.conversationId);
      case 'review.diff':
        return reviewDiff(this.requireDb(), this.dataDir, request.conversationId, request.path);
      case 'review.apply':
        return reviewApply(this.requireDb(), this.dataDir, request.conversationId, request.exclude);
      case 'review.discard':
        return reviewDiscard(this.requireDb(), this.dataDir, request.conversationId).then(
          () => null,
        );
      case 'permissions.get':
        return getPermissions(this.requireDb(), request.scope);
      case 'permissions.set':
        return setPermission(this.requireDb(), request.input);
      case 'permissions.setMode':
        setMode(this.requireDb(), request.mode);
        return null;
      case 'conversations.setProject':
        setConversationProject(this.requireDb(), request.id, request.projectId);
        return null;
      case 'conversations.setBrowser':
        setConversationBrowser(this.requireDb(), request.id, request.browser);
        return null;
      case 'allowlist.list':
        return listAllowed(this.requireDb());
      case 'allowlist.add':
        allow(this.requireDb(), request.entry);
        return listAllowed(this.requireDb());
      case 'allowlist.remove':
        disallow(this.requireDb(), request.entry);
        return listAllowed(this.requireDb());
      case 'approvals.list':
        return this.approvals.list();
      case 'activity.list':
        return listAgentActivity(this.requireDb(), request.query);
      case 'runs.undo':
        return this.undo(request.id);
      case 'approvals.answer':
        this.approvals.answer(request.id, request.answer);
        return null;
      case 'cli.signIn':
        openSignIn(request.provider);
        return null;
      case 'chat.cancel':
        this.providers.cancel(request.streamId);
        return null;
      case 'conversations.list':
        return listConversations(this.requireDb(), request);
      case 'conversations.get':
        return getConversation(this.requireDb(), request.id);
      case 'conversations.update':
        updateConversation(this.requireDb(), request);
        return null;
      case 'conversations.trash':
        trashConversation(this.requireDb(), request.id);
        return null;
      case 'conversations.restore':
        restoreConversation(this.requireDb(), request.id);
        return null;
      case 'conversations.delete':
        deleteConversation(this.requireDb(), request.id);
        deleteSkillsOf(this.requireDb(), this.dataDir, 'conversation', request.id);
        this.sweep();
        return null;
      case 'conversations.branch':
        switchBranch(this.requireDb(), request.id, request.messageId);
        return null;
      case 'conversations.export':
        return exportConversation(this.requireDb(), request.id, request.format, request.labels);
      case 'drafts.get':
        return getDraft(this.requireDb(), request.key);
      case 'drafts.save':
        saveDraft(this.requireDb(), request.key, request.text);
        return null;
      case 'app.recoveryStatus':
        return this.status;
      case 'backup.list':
        return listBackups(this.dataDir);
      case 'backup.create': {
        const db = this.requireDb();
        const last = listBackups(this.dataDir).find((b) => b.reason === 'manual');
        if (last && Math.abs(Date.now() - last.createdAt) < MANUAL_BACKUP_INTERVAL_MS)
          throw new CoreError('too-soon');
        const info = createBackup(db, this.dataDir, 'manual');
        logActivity(db, { kind: 'backup.created', actor: 'user', summary: `Backup ${info.id}` });
        return info;
      }
      case 'backup.beforeUpdate':
        // No database open (damaged): nothing to copy, and the update may be what fixes it.
        if (this.db) createBackup(this.db, this.dataDir, 'migration');
        return null;
      case 'backup.delete': {
        if (!deleteBackup(this.dataDir, request.id)) throw new CoreError('not-found');
        if (this.db)
          logActivity(this.db, {
            kind: 'backup.deleted',
            actor: 'user',
            summary: `Deleted ${request.id}`,
          });
        return null;
      }
      case 'backup.restore':
        this.restore(request.id);
        return null;
      case 'storage.summary':
        return { dataDir: this.dataDir, ...storageBytes(this.dataDir) };
      case 'app.startFresh':
        // Only offered for a damaged database: the old file is kept aside, never deleted.
        if (this.status.state !== 'corrupt') throw new CoreError('not-ready');
        this.close();
        setAsideDamaged(this.dataDir);
        this.start();
        if (this.db)
          logActivity(this.db, {
            kind: 'app.startedFresh',
            actor: 'user',
            summary: 'New database after damage',
          });
        return null;
      case 'skills.list':
        return listSkills(this.requireDb(), this.dataDir);
      case 'skills.get':
        return getSkill(this.requireDb(), this.dataDir, request.id);
      case 'skills.version':
        return skillVersion(this.requireDb(), request.id, request.version);
      case 'skills.create':
        return createSkill(this.requireDb(), this.dataDir, request);
      case 'skills.update':
        return updateSkill(this.requireDb(), this.dataDir, request);
      case 'skills.restore':
        return restoreSkill(this.requireDb(), this.dataDir, request.id, request.version);
      case 'skills.delete':
        deleteSkill(this.requireDb(), this.dataDir, request.id);
        return null;
      case 'skills.export':
        return exportSkill(this.requireDb(), request.id);
      case 'skills.preview':
        this.requireDb();
        return this.skillInstaller.preview(request.source);
      case 'skills.install':
        return this.skillInstaller.install(this.requireDb(), this.dataDir, request);
      case 'mcp.list':
        return listServers(this.requireDb()).map((row) => this.mcp.info(row));
      case 'mcp.add':
        return this.mcp.info(addServer(this.requireDb(), request.server, request.secrets));
      case 'mcp.remove': {
        const db = this.requireDb();
        const row = getServer(db, request.id);
        this.mcp.stop(row.id);
        db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(row.id);
        logActivity(db, { kind: 'mcp.removed', actor: 'user', summary: row.name });
        return null;
      }
      case 'mcp.toggle': {
        const db = this.requireDb();
        const row = getServer(db, request.id);
        db.prepare('UPDATE mcp_servers SET enabled = ? WHERE id = ?').run(
          request.enabled ? 1 : 0,
          row.id,
        );
        if (!request.enabled) this.mcp.stop(row.id);
        return this.mcp.info({ ...row, enabled: request.enabled });
      }
      case 'mcp.test': {
        // Started by the user's click; a failure is a status to show, not an error.
        const row = getServer(this.requireDb(), request.id);
        if (!row.enabled) throw new CoreError('failed');
        return this.mcp.start(row, request.secrets).then(() => this.mcp.info(row));
      }
      case 'shutdown':
        this.close();
        return null;
    }
  }

  /** Closes the database and clears the crash marker (a clean exit). */
  close(): void {
    this.tasks.stop();
    this.providers.cancelAll();
    this.mcp.stopAll();
    this.db?.close();
    this.db = undefined;
    rmSync(this.marker, { force: true });
  }

  private restore(id: string): void {
    if (!listBackups(this.dataDir).some((b) => b.id === id)) throw new CoreError('not-found');
    const liveIsCorrupt = this.status.state === 'corrupt';
    // Check first, so a bad backup is refused without leaving an extra safety copy behind.
    try {
      verifyBackup(this.dataDir, id, this.key);
    } catch {
      throw new CoreError('damaged');
    }
    // Undo point: the current data becomes a backup of its own before it is replaced.
    const safety = this.db ? createBackup(this.db, this.dataDir, 'restore') : undefined;
    this.close();
    try {
      restoreBackup(this.dataDir, id, this.key, { liveIsCorrupt });
    } catch {
      this.start();
      throw new CoreError('damaged');
    }
    this.start();
    if (this.status.state === 'corrupt' && safety) {
      // The backup passed the checks but the app cannot run on it: put back the data from just before.
      this.close();
      restoreBackup(this.dataDir, safety.id, this.key, { liveIsCorrupt: true });
      this.start();
      throw new CoreError('damaged');
    }
    if (this.db)
      logActivity(this.db, { kind: 'backup.restored', actor: 'user', summary: `Restored ${id}` });
  }

  /** Puts back what one answer changed in its project, or in the chat's worktree of it. */
  private async undo(runId: string) {
    const db = this.requireDb();
    const row = db
      .prepare(
        `SELECT s.project_id, w.conversation_id, s.worktree_id FROM snapshots s
           LEFT JOIN worktrees w ON w.id = s.worktree_id WHERE s.run_id = ? LIMIT 1`,
      )
      .get(runId) as
      | { project_id: string; conversation_id: string | null; worktree_id: string | null }
      | undefined;
    const project = row && getProject(db, row.project_id);
    if (!project) throw new CoreError('not-found');
    const place = row.worktree_id ? activeWorkspace(db, row.conversation_id, project) : project;
    if (!place) throw new CoreError('not-found');
    return undoRun(db, this.dataDir, runId, place, this.trash);
  }

  /** Worktrees left by a removed chat or project go away (in the background, never fatal). */
  private sweep(): void {
    if (this.db) void sweepWorktrees(this.db, this.dataDir).catch(() => {});
  }

  private requireDb(): Db {
    if (!this.db) throw new CoreError('not-ready');
    return this.db;
  }

  private get marker() {
    return join(this.dataDir, RUNNING_MARKER);
  }
}
