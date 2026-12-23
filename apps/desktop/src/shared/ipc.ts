import type {
  Artifact,
  ArtifactRef,
  MemoryFact,
  MemorySaveInput,
  MemoryView,
  ProviderId,
  McpAddInput,
  McpServerInfo,
  SkillCreateInput,
  SkillDetail,
  SkillInfo,
  SkillInstallInput,
  SkillPick,
  SkillPreview,
  SkillUpdateInput,
  BrowserCommand,
  BrowserKey,
  BrowserShow,
  BrowserState,
  DownloadAct,
  ActivityQuery,
  ActivityRow,
  Approval,
  UndoResult,
  ReviewApplyResult,
  ReviewDiff,
  ReviewStatus,
  ArenaStats,
  CapPolicy,
  UsageCapInput,
  UsageSummary,
  AccountId,
  AccountInfo,
  BackupId,
  BackupInfo,
  ChatEvent,
  ChatSendInput,
  CliProvider,
  CompareInput,
  ConnectInput,
  ConversationDetail,
  ConversationList,
  ConversationListInput,
  ConversationUpdate,
  DraftSave,
  KeepInput,
  ExportFormat,
  ImportPreview,
  ImportResult,
  ToMain,
  CloseChoice,
  ExternalLink,
  ModelInfo,
  RecoveryStatus,
  StorageSummary,
  PlanStep,
  PermissionMode,
  PermissionScope,
  PermissionSetInput,
  PermissionView,
  Project,
  Recipe,
  RecipeSaveInput,
  TaskActInput,
  TaskApproveInput,
  TaskPlanInput,
  TaskCreateInput,
  TaskInfo,
  TaskList,
  TestInput,
  TestResult,
  UpdatePlan,
} from '@orquel/ipc-contract';
import type { Settings, SettingsPatch } from './settings';
import type { HelloResult } from './lock';
import type { About, ActivateResult } from './licence';
import type { Notice } from './notice';
import type { Access } from './access';
import type { InstallResult, Updates } from './updates';

/** IPC channel names; the only messages main accepts from the renderer. */
export const CH = {
  minimize: 'window:minimize',
  toggleMaximize: 'window:toggle-maximize',
  close: 'window:close',
  maximized: 'window:maximized',
  getSettings: 'settings:get',
  setSettings: 'settings:set',
  listBackups: 'backup:list',
  createBackup: 'backup:create',
  restoreBackup: 'backup:restore',
  deleteBackup: 'backup:delete',
  recoveryStatus: 'app:recovery-status',
  startFresh: 'app:start-fresh',
  openBackupsFolder: 'backup:open-folder',
  storageSummary: 'storage:summary',
  listAccounts: 'accounts:list',
  testAccount: 'accounts:test',
  connectAccount: 'accounts:connect',
  renameAccount: 'accounts:rename',
  updateKey: 'accounts:update-key',
  setPreferredAccount: 'accounts:set-preferred',
  disconnectAccount: 'accounts:disconnect',
  listModels: 'models:list',
  chatSend: 'chat:send',
  chatCancel: 'chat:cancel',
  chatCompare: 'chat:compare',
  keepAnswer: 'conversations:keep',
  arenaStats: 'arena:stats',
  arenaClear: 'arena:clear',
  usageSummary: 'usage:summary',
  usageSetCap: 'usage:setCap',
  usageExportCsv: 'usage:exportCsv',
  usageSetPolicy: 'usage:setPolicy',
  importChoose: 'import:choose',
  importRun: 'import:run',
  chatEvent: 'chat:event',
  listConversations: 'conversations:list',
  getConversation: 'conversations:get',
  updateConversation: 'conversations:update',
  trashConversation: 'conversations:trash',
  restoreConversation: 'conversations:restore',
  deleteConversation: 'conversations:delete',
  getDraft: 'drafts:get',
  branchConversation: 'conversations:branch',
  exportConversation: 'conversations:export',
  saveDraft: 'drafts:save',
  openLink: 'links:open',
  cliSignIn: 'cli:sign-in',
  tasksList: 'tasks:list',
  tasksGet: 'tasks:get',
  tasksCreate: 'tasks:create',
  tasksAct: 'tasks:act',
  tasksPauseAll: 'tasks:pause-all',
  tasksResumeAll: 'tasks:resume-all',
  tasksChanged: 'tasks:changed',
  tasksPlan: 'tasks:plan',
  tasksApprove: 'tasks:approve',
  recipesList: 'recipes:list',
  recipesSave: 'recipes:save',
  recipesDelete: 'recipes:delete',
  projectsList: 'projects:list',
  projectsChoose: 'projects:choose',
  projectsRemove: 'projects:remove',
  permissionsGet: 'permissions:get',
  permissionsSet: 'permissions:set',
  permissionsSetMode: 'permissions:set-mode',
  conversationsSetProject: 'conversations:set-project',
  conversationsSetBrowser: 'conversations:set-browser',
  approvalsAnswer: 'approvals:answer',
  approvalsList: 'approvals:list',
  approvalsChanged: 'approvals:changed',
  activityList: 'activity:list',
  runsUndo: 'runs:undo',
  projectsSetIsolate: 'projects:set-isolate',
  projectsSetMemory: 'projects:set-memory',
  memoryList: 'memory:list',
  memorySave: 'memory:save',
  memoryDelete: 'memory:delete',
  memorySetExcluded: 'memory:set-excluded',
  artifactGet: 'artifact:get',
  reviewStatus: 'review:status',
  reviewDiff: 'review:diff',
  reviewApply: 'review:apply',
  reviewDiscard: 'review:discard',
  allowlistList: 'allowlist:list',
  allowlistAdd: 'allowlist:add',
  allowlistRemove: 'allowlist:remove',
  skillsList: 'skills:list',
  skillsGet: 'skills:get',
  skillsVersion: 'skills:version',
  skillsCreate: 'skills:create',
  skillsUpdate: 'skills:update',
  skillsRestore: 'skills:restore',
  skillsDelete: 'skills:delete',
  skillsExport: 'skills:export',
  skillsChoose: 'skills:choose',
  skillsFromGithub: 'skills:from-github',
  skillsInstall: 'skills:install',
  mcpList: 'mcp:list',
  mcpAdd: 'mcp:add',
  mcpRemove: 'mcp:remove',
  mcpToggle: 'mcp:toggle',
  mcpTest: 'mcp:test',
  detach: 'window:detach',
  toMain: 'window:to-main',
  closeAsk: 'window:close-ask',
  closeChoice: 'window:close-choice',
  lockState: 'lock:state',
  lockChanged: 'lock:changed',
  lockUnlock: 'lock:unlock',
  lockEnable: 'lock:enable',
  lockNow: 'lock:now',
  about: 'app:about',
  notice: 'app:notice',
  licenceActivate: 'licence:activate',
  access: 'access:get',
  accessChanged: 'access:changed',
  licenceNeeded: 'licence:needed',
  updates: 'updates:get',
  updatesChanged: 'updates:changed',
  updatesCheck: 'updates:check',
  updatesPlan: 'updates:plan',
  fromWindow: 'window:from-window',
  settingsChanged: 'settings:changed',
  browserRun: 'browser:run',
  browserShow: 'browser:show',
  browserDownload: 'browser:download',
  browserState: 'browser:state',
  browserGetState: 'browser:get-state',
  browserKey: 'browser:key',
} as const;

/** The API the preload exposes as `window.orquel`. */
export interface OrquelApi {
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    /** Calls back with the maximized state now and on every change; returns an unsubscribe. */
    onMaximizedChange(cb: (maximized: boolean) => void): () => void;
    /** Opens a saved conversation in a window of its own (or focuses the one it has). */
    detach(conversationId: string): Promise<void>;
    /** From a detached window: back to the main window as a tab, or open something there. */
    toMain(message: ToMain): Promise<void>;
    /** In the main window: messages from detached windows. Returns an unsubscribe. */
    onFromWindow(cb: (message: ToMain) => void): () => void;
    /** In the main window: closing it would interrupt this many tasks. Returns an unsubscribe. */
    onCloseAsk(cb: (activeTasks: number) => void): () => void;
    /** In the main window, while it has the focus: a task or approval notice. Returns an unsubscribe. */
    onNotice(cb: (notice: Notice) => void): () => void;
    closeChoice(choice: CloseChoice): Promise<void>;
  };
  /** The app lock (a privacy screen over every window; work keeps running underneath). */
  lock: {
    /** Calls back with the locked state now and on every change; returns an unsubscribe. */
    onChange(cb: (locked: boolean) => void): () => void;
    /** Windows Hello; unlocks when it answers Verified. */
    unlock(): Promise<HelloResult>;
    /** Turns the lock on after one successful Windows Hello check (no lock-out by surprise). */
    enable(): Promise<HelloResult>;
    lockNow(): Promise<void>;
  };
  /** Settings › about: the version and the licence on this PC. */
  about: {
    get(): Promise<About>;
    /** Checks the key offline (nothing is sent) and keeps it when it is valid and in date. */
    activate(key: string): Promise<ActivateResult>;
  };
  /** What this copy may do: open in the beta, then trial, licence or free mode. */
  access: {
    /** Calls back with the state now and on every change; returns an unsubscribe. */
    onChange(cb: (access: Access) => void): () => void;
    /** Main refused something this window asked for: it needs a licence. */
    onNeeded(cb: () => void): () => void;
  };
  /** Settings › updates. Main checks the owner's signature; the page only shows and chooses. */
  updates: {
    /** Calls back with the state now and on every change; returns an unsubscribe. */
    onChange(cb: (updates: Updates) => void): () => void;
    check(): Promise<void>;
    /** `now` closes Orquel, installs and opens it again; never with work running (`busy`). */
    plan(plan: UpdatePlan): Promise<InstallResult>;
  };
  settings: {
    get(): Promise<Settings>;
    /** Resolves with the saved settings; rejects when the patch is invalid. */
    set(patch: SettingsPatch): Promise<Settings>;
    /** Changes made in another window. Returns an unsubscribe. */
    onChange(cb: (settings: Settings) => void): () => void;
  };
  backup: {
    /** Complete backups, newest first. */
    list(): Promise<BackupInfo[]>;
    create(): Promise<BackupInfo>;
    /** Replaces the data with the backup (current data is backed up first), then the app restarts. */
    restore(id: BackupId): Promise<void>;
    /** Manual backups only; automatic ones are rotated by the app. */
    delete(id: BackupId): Promise<void>;
    /** Opens the backups folder (and only that folder) in the file explorer. */
    openFolder(): Promise<void>;
  };
  storage: {
    summary(): Promise<StorageSummary>;
  };
  accounts: {
    list(): Promise<AccountInfo[]>;
    /** Checks a new key (or a saved account) by listing models; saves nothing for a new key. */
    test(input: TestInput): Promise<TestResult>;
    /** Saves the key in the OS-protected store and the account in the database. */
    connect(input: ConnectInput): Promise<AccountInfo>;
    rename(id: AccountId, alias: string): Promise<void>;
    /** Replaces the saved key (expired or rotated); test it first with `test`. */
    updateKey(id: AccountId, key: string): Promise<void>;
    setPreferred(id: AccountId): Promise<void>;
    /** Removes the account and its key. Conversations stay. */
    disconnect(id: AccountId): Promise<void>;
  };
  models: {
    /** Cached for an hour unless `refresh`. */
    list(accountId: AccountId, refresh?: boolean): Promise<ModelInfo[]>;
  };
  conversations: {
    /** Pinned first, then most recently used; `total` counts matches past the limit too. */
    list(input: ConversationListInput): Promise<ConversationList>;
    get(id: string): Promise<ConversationDetail>;
    /** Lets the conversation's model work in a project with file tools; null = chat only. */
    setProject(id: string, projectId: string | null): Promise<void>;
    setBrowser(id: string, browser: boolean): Promise<void>;
    /** Rename, pin or archive. */
    update(input: ConversationUpdate): Promise<void>;
    /** To the trash (emptied after 30 days). */
    trash(id: string): Promise<void>;
    restore(id: string): Promise<void>;
    /** For good; only for conversations already in the trash. */
    delete(id: string): Promise<void>;
    /** Saves a compared answer (and its question) into a conversation, new or existing. */
    keep(input: KeepInput): Promise<void>;
    /** Shows another version of an edited message (and the newest end of its branch). */
    branch(id: string, messageId: string): Promise<void>;
    /** Asks where to save, then writes the file; false when the user cancelled. */
    export(id: string, format: ExportFormat): Promise<boolean>;
  };
  imports: {
    /** Opens the file picker; null when cancelled, else what the export holds (nothing written). */
    choose(): Promise<ImportPreview | null>;
    /** Imports what `choose` read; conversations already here are skipped. */
    run(id: string): Promise<ImportResult>;
  };
  arena: {
    /** Per model: kept answers out of compares it took part in. */
    stats(blindOnly: boolean): Promise<ArenaStats>;
    /** Deletes every recorded choice (conversations stay). */
    clear(): Promise<void>;
  };
  usage: {
    /** Spend per account this month, the last 14 days and the pace (USD, local estimate). */
    summary(): Promise<UsageSummary>;
    /** Saves an account's monthly cap (null = none) and its warning percentage. */
    setCap(input: UsageCapInput): Promise<void>;
    /** Asks where to save, then writes every recorded request as CSV; false when cancelled. */
    exportCsv(): Promise<boolean>;
    /** What happens when an account reaches its cap. */
    setPolicy(policy: CapPolicy): Promise<void>;
  };
  drafts: {
    /** Unsent text kept for a conversation (or a new one, by the id it will get); null if none. */
    get(key: string): Promise<string | null>;
    /** '' deletes it. */
    save(input: DraftSave): Promise<void>;
  };
  chat: {
    /** Saves the message and starts a stream; output arrives through onEvent with the same streamId. */
    send(input: ChatSendInput): Promise<void>;
    cancel(streamId: string): Promise<void>;
    /** One compare column: streams like send, saves nothing until kept. */
    compare(input: CompareInput): Promise<void>;
    /** Returns an unsubscribe. */
    onEvent(cb: (event: ChatEvent) => void): () => void;
  };
  links: {
    /** Opens one of the fixed external pages in the default browser. */
    open(link: ExternalLink): Promise<void>;
  };
  tasks: {
    list(): Promise<TaskList>;
    /** One task with its prompt and answer. */
    get(id: string): Promise<TaskInfo>;
    create(input: TaskCreateInput): Promise<TaskInfo>;
    act(input: TaskActInput): Promise<void>;
    /** The kill switch: stops every running task and holds the queues. */
    pauseAll(): Promise<void>;
    resumeAll(): Promise<void>;
    /** Called when any task changes; returns an unsubscribe. */
    onChanged(cb: () => void): () => void;
    /** The coordinator proposes steps for a request; nothing runs until approve. */
    plan(input: TaskPlanInput): Promise<PlanStep[]>;
    /** Runs an approved plan: its steps, then the coordinator's final answer. */
    approve(input: TaskApproveInput): Promise<{ planId: string }>;
  };
  recipes: {
    list(): Promise<Recipe[]>;
    save(input: RecipeSaveInput): Promise<Recipe>;
    delete(id: string): Promise<void>;
  };
  projects: {
    list(): Promise<Project[]>;
    /** Opens the folder picker and adds the folder; null when cancelled. Rejects with a code
     * (bad-folder, overlap, too-many) when the folder cannot be a project. */
    choose(): Promise<Project | null>;
    /** Orquel forgets the folder and its rules; the files are not touched. */
    remove(id: string): Promise<void>;
    /** In a git repo, each chat changes its own worktree first (on by default). */
    setIsolate(id: string, isolate: boolean): Promise<Project>;
    /** Its chats send the user's memory (off by default). */
    setMemory(id: string, memory: boolean): Promise<Project>;
  };
  memory: {
    list(): Promise<MemoryView>;
    /** Rejects with too-many or too-big past the limits; nothing is trimmed. */
    save(input: MemorySaveInput): Promise<MemoryFact>;
    remove(id: string): Promise<void>;
    /** An excluded provider never gets the memory, even where a project turned it on. */
    setExcluded(provider: ProviderId, excluded: boolean): Promise<MemoryView>;
  };
  artifacts: {
    /** Fenced block `index` of a saved answer (HTML shows from artifact://, never from the page). */
    get(ref: ArtifactRef): Promise<Artifact>;
  };
  permissions: {
    /** The rules of one scope, each with where it comes from. */
    get(scope: PermissionScope): Promise<PermissionView>;
    /** Sets one rule (null: inherit again) and returns the scope's rules. */
    set(input: PermissionSetInput): Promise<PermissionView>;
    setMode(mode: PermissionMode): Promise<void>;
  };
  approvals: {
    /** Answers an agent action waiting in a chat: once, always for its project, or no. */
    answer(id: string, answer: 'once' | 'always' | 'deny'): Promise<void>;
    /** Waiting first, then the latest answered ones. */
    list(): Promise<Approval[]>;
    /** Something started or stopped waiting; returns the unsubscribe function. */
    onChanged(cb: () => void): () => void;
  };
  activity: {
    /** Agent actions, newest first. */
    list(query: ActivityQuery): Promise<ActivityRow[]>;
  };
  allowlist: {
    /** Commands agents may run without asking. Add and remove return the new list. */
    list(): Promise<string[]>;
    add(entry: string): Promise<string[]>;
    remove(entry: string): Promise<string[]>;
  };
  skills: {
    list(): Promise<SkillInfo[]>;
    get(id: string): Promise<SkillDetail>;
    /** The SKILL.md of an older version. */
    version(id: string, version: number): Promise<string>;
    create(input: SkillCreateInput): Promise<SkillInfo>;
    /** A changed body is saved as a new version. */
    update(input: SkillUpdateInput): Promise<SkillInfo>;
    /** Saves an older version again as the newest. */
    restore(id: string, version: number): Promise<SkillInfo>;
    remove(id: string): Promise<void>;
    /** Saves the SKILL.md where the user picks; false when cancelled. */
    export(id: string): Promise<boolean>;
    /** Opens the native picker (a SKILL.md file, a folder or a zip) and previews it; null when cancelled. */
    choose(kind: SkillPick): Promise<SkillPreview | null>;
    /** Downloads a public GitHub repository (or a folder of one) and previews its skills. */
    fromGithub(url: string): Promise<SkillPreview>;
    /** Installs one skill of the last preview. */
    install(input: SkillInstallInput): Promise<SkillInfo>;
  };
  mcp: {
    list(): Promise<McpServerInfo[]>;
    /** Secret values stay in main's encrypted store; the page never reads them back. */
    /** null: the user said no in the dialog Windows shows before a program is added. */
    add(input: McpAddInput): Promise<McpServerInfo | null>;
    remove(id: string): Promise<void>;
    toggle(id: string, enabled: boolean): Promise<McpServerInfo>;
    /** Starts the server (if it is not up) and lists its tools; a failure is in the status. */
    test(id: string): Promise<McpServerInfo>;
  };
  runs: {
    /** Puts back the files one answer changed (by the answer's id). */
    undo(id: string): Promise<UndoResult>;
  };
  review: {
    /** The chat's changes waiting in its worktree; null when it has none. */
    status(conversationId: string): Promise<ReviewStatus | null>;
    diff(conversationId: string, path: string): Promise<ReviewDiff>;
    /** All or nothing: conflicts list the files that changed in the project since. */
    apply(conversationId: string, exclude: string[]): Promise<ReviewApplyResult>;
    discard(conversationId: string): Promise<void>;
  };
  cli: {
    /** Opens the CLI's own sign-in (Claude Code, Copilot, Codex) in a console window. */
    signIn(provider: CliProvider): Promise<void>;
  };
  app: {
    /** How the previous session ended, so the UI can show the recovery screen or notice. */
    recoveryStatus(): Promise<RecoveryStatus>;
    /** Only when the database is damaged: keeps the damaged file aside, starts empty, then restarts. */
    startFresh(): Promise<void>;
  };
  browser: {
    /** A tab command; returns the tab it acted on (the new one for 'open'), null when it could not. */
    run(command: BrowserCommand): Promise<number | null>;
    /** Puts one tab's page over the page area (CSS pixels of this window), or hides every page. */
    show(request: BrowserShow): Promise<void>;
    download(act: DownloadAct): Promise<void>;
    state(): Promise<BrowserState>;
    onState(cb: (state: BrowserState) => void): () => void;
    /** App shortcuts pressed while a web page had the focus. */
    onKey(cb: (key: BrowserKey) => void): () => void;
  };
}
