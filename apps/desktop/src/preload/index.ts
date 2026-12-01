import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CH, type OrquelApi } from '../shared/ipc';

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
  },
  settings: {
    get: () => ipcRenderer.invoke(CH.getSettings),
    set: (patch) => ipcRenderer.invoke(CH.setSettings, patch),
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
  app: {
    recoveryStatus: () => ipcRenderer.invoke(CH.recoveryStatus),
    startFresh: () => ipcRenderer.invoke(CH.startFresh),
  },
};

contextBridge.exposeInMainWorld('orquel', api);
