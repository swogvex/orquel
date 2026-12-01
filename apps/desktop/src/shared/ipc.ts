import type { Settings, SettingsPatch } from './settings';

/** IPC channel names; the only messages main accepts from the renderer. */
export const CH = {
  minimize: 'window:minimize',
  toggleMaximize: 'window:toggle-maximize',
  close: 'window:close',
  maximized: 'window:maximized',
  getSettings: 'settings:get',
  setSettings: 'settings:set',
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
}
