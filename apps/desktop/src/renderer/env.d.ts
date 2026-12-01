import type { OrquelApi } from '../shared/ipc';

declare global {
  interface Window {
    orquel: OrquelApi;
  }
}
