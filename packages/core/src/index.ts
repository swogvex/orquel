export { Core, CoreError } from './core';
export { logActivity, pruneActivity, type ActivityEntry } from './log/activity';
export { listBackups, storageBytes } from './storage/backup';
export { hasEncryptedData } from './storage/files';
export { searchMessages, toFtsQuery, type MessageHit } from './storage/search';
export { createAdapters, MAX_STREAMS, ProviderService } from './providers/service';
export { ProviderError } from './providers/types';
