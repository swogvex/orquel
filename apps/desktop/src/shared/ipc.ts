import type { BackupId, BackupInfo, RecoveryStatus, StorageSummary } from '@orquel/ipc-contract';
import type { Settings, SettingsPatch } from './settings';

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
} as const;

/** The API the preload exposes as `window.orquel`. */
export interface OrquelApi {
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    /** Calls back with the maximized state now and on every change; returns an unsubscribe. */
    onMaximizedChange(cb: (maximized: boolean) => void): () => void;
  };
  settings: {
    get(): Promise<Settings>;
    /** Resolves with the saved settings; rejects when the patch is invalid. */
    set(patch: SettingsPatch): Promise<Settings>;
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
  app: {
    /** How the previous session ended, so the UI can show the recovery screen or notice. */
    recoveryStatus(): Promise<RecoveryStatus>;
    /** Only when the database is damaged: keeps the damaged file aside, starts empty, then restarts. */
    startFresh(): Promise<void>;
  };
}
