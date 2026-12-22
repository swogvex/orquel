import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { BrowserKey, BrowserState, ChatEvent, ToMain } from '@orquel/ipc-contract';
import { CH, type OrquelApi } from '../shared/ipc';
import type { Settings } from '../shared/settings';
import type { Access } from '../shared/access';
import type { Updates } from '../shared/updates';

/** Subscribes `cb` to a main → page channel; the unsubscribe returns nothing (no emitter clone). */
function listen<T>(channel: string, cb: (value: T) => void): () => void {
  if (typeof cb !== 'function') throw new TypeError('callback required');
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.off(channel, listener);
  };
}

// Narrow, typed API only: the renderer never gets ipcRenderer itself.
const api: OrquelApi = {
  window: {
    minimize: () => ipcRenderer.send(CH.minimize),
    toggleMaximize: () => ipcRenderer.send(CH.toggleMaximize),
    close: () => ipcRenderer.send(CH.close),
    onMaximizedChange: (cb) => {
      if (typeof cb !== 'function') throw new TypeError('callback required');
      const listener = (_e: IpcRendererEvent, value: unknown) => cb(value === true);
      ipcRenderer.on(CH.maximized, listener);
      ipcRenderer.send(CH.maximized);
      // Return nothing from off(): it would hand the page a clone of the internal emitter.
      return () => {
        ipcRenderer.off(CH.maximized, listener);
      };
    },
    detach: (conversationId) => ipcRenderer.invoke(CH.detach, conversationId),
    toMain: (message) => ipcRenderer.invoke(CH.toMain, message),
    onFromWindow: (cb) => listen<ToMain>(CH.fromWindow, cb),
    onCloseAsk: (cb) => listen<number>(CH.closeAsk, cb),
    onNotice: (cb) => listen(CH.notice, cb),
    closeChoice: (choice) => ipcRenderer.invoke(CH.closeChoice, choice),
  },
  lock: {
    onChange: (cb) => {
      const off = listen<boolean>(CH.lockChanged, (v) => cb(v === true));
      void ipcRenderer.invoke(CH.lockState).then((v: unknown) => cb(v === true));
      return off;
    },
    unlock: () => ipcRenderer.invoke(CH.lockUnlock),
    enable: () => ipcRenderer.invoke(CH.lockEnable),
    lockNow: () => ipcRenderer.invoke(CH.lockNow),
  },
  about: {
    get: () => ipcRenderer.invoke(CH.about),
    activate: (key) => ipcRenderer.invoke(CH.licenceActivate, key),
  },
  access: {
    onChange: (cb) => {
      const off = listen<Access>(CH.accessChanged, cb);
      void ipcRenderer.invoke(CH.access).then((a: Access) => cb(a));
      return off;
    },
    onNeeded: (cb) => listen<undefined>(CH.licenceNeeded, () => cb()),
  },
  updates: {
    onChange: (cb) => {
      const off = listen<Updates>(CH.updatesChanged, cb);
      void ipcRenderer.invoke(CH.updates).then((u: Updates) => cb(u));
      return off;
    },
    check: () => ipcRenderer.invoke(CH.updatesCheck),
    plan: (plan) => ipcRenderer.invoke(CH.updatesPlan, plan),
  },
  settings: {
    get: () => ipcRenderer.invoke(CH.getSettings),
    set: (patch) => ipcRenderer.invoke(CH.setSettings, patch),
    onChange: (cb) => listen<Settings>(CH.settingsChanged, cb),
  },
  backup: {
    list: () => ipcRenderer.invoke(CH.listBackups),
    create: () => ipcRenderer.invoke(CH.createBackup),
    restore: (id) => ipcRenderer.invoke(CH.restoreBackup, id),
    delete: (id) => ipcRenderer.invoke(CH.deleteBackup, id),
    openFolder: () => ipcRenderer.invoke(CH.openBackupsFolder),
  },
  storage: {
    summary: () => ipcRenderer.invoke(CH.storageSummary),
  },
  accounts: {
    list: () => ipcRenderer.invoke(CH.listAccounts),
    test: (input) => ipcRenderer.invoke(CH.testAccount, input),
    connect: (input) => ipcRenderer.invoke(CH.connectAccount, input),
    rename: (id, alias) => ipcRenderer.invoke(CH.renameAccount, { id, alias }),
    updateKey: (id, key) => ipcRenderer.invoke(CH.updateKey, { id, key }),
    setPreferred: (id) => ipcRenderer.invoke(CH.setPreferredAccount, id),
    disconnect: (id) => ipcRenderer.invoke(CH.disconnectAccount, id),
  },
  models: {
    list: (accountId, refresh = false) => ipcRenderer.invoke(CH.listModels, { accountId, refresh }),
  },
  conversations: {
    list: (input) => ipcRenderer.invoke(CH.listConversations, input),
    get: (id) => ipcRenderer.invoke(CH.getConversation, id),
    setProject: (id, projectId) =>
      ipcRenderer.invoke(CH.conversationsSetProject, { id, projectId }),
    setBrowser: (id, browser) => ipcRenderer.invoke(CH.conversationsSetBrowser, { id, browser }),
    update: (input) => ipcRenderer.invoke(CH.updateConversation, input),
    trash: (id) => ipcRenderer.invoke(CH.trashConversation, id),
    restore: (id) => ipcRenderer.invoke(CH.restoreConversation, id),
    delete: (id) => ipcRenderer.invoke(CH.deleteConversation, id),
    keep: (input) => ipcRenderer.invoke(CH.keepAnswer, input),
    branch: (id, messageId) => ipcRenderer.invoke(CH.branchConversation, { id, messageId }),
    export: (id, format) => ipcRenderer.invoke(CH.exportConversation, { id, format }),
  },
  imports: {
    choose: () => ipcRenderer.invoke(CH.importChoose),
    run: (id) => ipcRenderer.invoke(CH.importRun, id),
  },
  arena: {
    stats: (blindOnly) => ipcRenderer.invoke(CH.arenaStats, { blindOnly }),
    clear: () => ipcRenderer.invoke(CH.arenaClear),
  },
  usage: {
    summary: () => ipcRenderer.invoke(CH.usageSummary),
    setCap: (input) => ipcRenderer.invoke(CH.usageSetCap, input),
    exportCsv: () => ipcRenderer.invoke(CH.usageExportCsv),
    setPolicy: (policy) => ipcRenderer.invoke(CH.usageSetPolicy, policy),
  },
  drafts: {
    get: (key) => ipcRenderer.invoke(CH.getDraft, key),
    save: (input) => ipcRenderer.invoke(CH.saveDraft, input),
  },
  chat: {
    send: (input) => ipcRenderer.invoke(CH.chatSend, input),
    cancel: (streamId) => ipcRenderer.invoke(CH.chatCancel, streamId),
    compare: (input) => ipcRenderer.invoke(CH.chatCompare, input),
    onEvent: (cb) => {
      if (typeof cb !== 'function') throw new TypeError('callback required');
      const listener = (_e: IpcRendererEvent, event: ChatEvent) => cb(event);
      ipcRenderer.on(CH.chatEvent, listener);
      return () => {
        ipcRenderer.off(CH.chatEvent, listener);
      };
    },
  },
  links: {
    open: (link) => ipcRenderer.invoke(CH.openLink, link),
  },
  tasks: {
    list: () => ipcRenderer.invoke(CH.tasksList),
    get: (id) => ipcRenderer.invoke(CH.tasksGet, id),
    create: (input) => ipcRenderer.invoke(CH.tasksCreate, input),
    act: (input) => ipcRenderer.invoke(CH.tasksAct, input),
    pauseAll: () => ipcRenderer.invoke(CH.tasksPauseAll),
    plan: (input) => ipcRenderer.invoke(CH.tasksPlan, input),
    approve: (input) => ipcRenderer.invoke(CH.tasksApprove, input),
    resumeAll: () => ipcRenderer.invoke(CH.tasksResumeAll),
    onChanged: (cb) => {
      if (typeof cb !== 'function') throw new TypeError('callback required');
      const listener = () => cb();
      ipcRenderer.on(CH.tasksChanged, listener);
      return () => {
        ipcRenderer.off(CH.tasksChanged, listener);
      };
    },
  },
  recipes: {
    list: () => ipcRenderer.invoke(CH.recipesList),
    save: (input) => ipcRenderer.invoke(CH.recipesSave, input),
    delete: (id) => ipcRenderer.invoke(CH.recipesDelete, id),
  },
  projects: {
    list: () => ipcRenderer.invoke(CH.projectsList),
    choose: () => ipcRenderer.invoke(CH.projectsChoose),
    remove: (id) => ipcRenderer.invoke(CH.projectsRemove, id),
    setIsolate: (id, isolate) => ipcRenderer.invoke(CH.projectsSetIsolate, { id, isolate }),
    setMemory: (id, memory) => ipcRenderer.invoke(CH.projectsSetMemory, { id, memory }),
  },
  memory: {
    list: () => ipcRenderer.invoke(CH.memoryList),
    save: (input) => ipcRenderer.invoke(CH.memorySave, input),
    remove: (id) => ipcRenderer.invoke(CH.memoryDelete, id),
    setExcluded: (provider, excluded) =>
      ipcRenderer.invoke(CH.memorySetExcluded, { provider, excluded }),
  },
  artifacts: {
    get: (ref) => ipcRenderer.invoke(CH.artifactGet, ref),
  },
  permissions: {
    get: (scope) => ipcRenderer.invoke(CH.permissionsGet, scope),
    set: (input) => ipcRenderer.invoke(CH.permissionsSet, input),
    setMode: (mode) => ipcRenderer.invoke(CH.permissionsSetMode, mode),
  },
  approvals: {
    answer: (id, answer) => ipcRenderer.invoke(CH.approvalsAnswer, { id, answer }),
    list: () => ipcRenderer.invoke(CH.approvalsList),
    onChanged: (cb) => {
      if (typeof cb !== 'function') throw new TypeError('callback required');
      const listener = () => cb();
      ipcRenderer.on(CH.approvalsChanged, listener);
      return () => {
        ipcRenderer.off(CH.approvalsChanged, listener);
      };
    },
  },
  activity: {
    list: (query) => ipcRenderer.invoke(CH.activityList, query),
  },
  skills: {
    list: () => ipcRenderer.invoke(CH.skillsList),
    get: (id) => ipcRenderer.invoke(CH.skillsGet, id),
    version: (id, version) => ipcRenderer.invoke(CH.skillsVersion, { id, version }),
    create: (input) => ipcRenderer.invoke(CH.skillsCreate, input),
    update: (input) => ipcRenderer.invoke(CH.skillsUpdate, input),
    restore: (id, version) => ipcRenderer.invoke(CH.skillsRestore, { id, version }),
    remove: (id) => ipcRenderer.invoke(CH.skillsDelete, id),
    export: (id) => ipcRenderer.invoke(CH.skillsExport, id),
    choose: (kind) => ipcRenderer.invoke(CH.skillsChoose, kind),
    fromGithub: (url) => ipcRenderer.invoke(CH.skillsFromGithub, url),
    install: (input) => ipcRenderer.invoke(CH.skillsInstall, input),
  },
  mcp: {
    list: () => ipcRenderer.invoke(CH.mcpList),
    add: (input) => ipcRenderer.invoke(CH.mcpAdd, input),
    remove: (id) => ipcRenderer.invoke(CH.mcpRemove, id),
    toggle: (id, enabled) => ipcRenderer.invoke(CH.mcpToggle, { id, enabled }),
    test: (id) => ipcRenderer.invoke(CH.mcpTest, id),
  },
  allowlist: {
    list: () => ipcRenderer.invoke(CH.allowlistList),
    add: (entry) => ipcRenderer.invoke(CH.allowlistAdd, { entry }),
    remove: (entry) => ipcRenderer.invoke(CH.allowlistRemove, { entry }),
  },
  runs: {
    undo: (id) => ipcRenderer.invoke(CH.runsUndo, { id }),
  },
  review: {
    status: (conversationId) => ipcRenderer.invoke(CH.reviewStatus, { conversationId }),
    diff: (conversationId, path) => ipcRenderer.invoke(CH.reviewDiff, { conversationId, path }),
    apply: (conversationId, exclude) =>
      ipcRenderer.invoke(CH.reviewApply, { conversationId, exclude }),
    discard: (conversationId) => ipcRenderer.invoke(CH.reviewDiscard, { conversationId }),
  },
  cli: {
    signIn: (provider) => ipcRenderer.invoke(CH.cliSignIn, provider),
  },
  app: {
    recoveryStatus: () => ipcRenderer.invoke(CH.recoveryStatus),
    startFresh: () => ipcRenderer.invoke(CH.startFresh),
  },
  browser: {
    run: (command) => ipcRenderer.invoke(CH.browserRun, command),
    show: (request) => ipcRenderer.invoke(CH.browserShow, request),
    download: (act) => ipcRenderer.invoke(CH.browserDownload, act),
    state: () => ipcRenderer.invoke(CH.browserGetState),
    onState: (cb) => listen<BrowserState>(CH.browserState, cb),
    onKey: (cb) => listen<BrowserKey>(CH.browserKey, cb),
  },
};

contextBridge.exposeInMainWorld('orquel', api);
