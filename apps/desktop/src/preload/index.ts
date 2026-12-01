import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CH, type OrquelApi } from '../shared/ipc';

// Narrow, typed API only: the renderer never gets ipcRenderer itself.
const api: OrquelApi = {
  window: {
    minimize: () => ipcRenderer.send(CH.minimize),
    toggleMaximize: () => ipcRenderer.send(CH.toggleMaximize),
    close: () => ipcRenderer.send(CH.close),
    onMaximizedChange: (cb) => {
      const listener = (_e: IpcRendererEvent, value: unknown) => cb(value === true);
      ipcRenderer.on(CH.maximized, listener);
      ipcRenderer.send(CH.maximized);
      return () => ipcRenderer.off(CH.maximized, listener);
    },
  },
  settings: {
    get: () => ipcRenderer.invoke(CH.getSettings),
    set: (patch) => ipcRenderer.invoke(CH.setSettings, patch),
  },
};

contextBridge.exposeInMainWorld('orquel', api);
