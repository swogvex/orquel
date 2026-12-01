import { z } from 'zod';

// Single source of truth for commands that cross a process boundary (renderer ↔ main ↔ core).
// Every input is strict: unknown fields are rejected, strings are bounded.

/** Backup ids are folder names we generate: `20261201-142233-daily`. Nothing else can reach the fs. */
export const BackupId = z.string().regex(/^\d{8}-\d{6}-(daily|manual|migration|restore)$/);
export type BackupId = z.infer<typeof BackupId>;

export const BackupReason = z.enum(['daily', 'manual', 'migration', 'restore']);
export type BackupReason = z.infer<typeof BackupReason>;

export const BackupInfo = z.strictObject({
  id: BackupId,
  reason: BackupReason,
  createdAt: z.number().int(),
  schemaVersion: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type BackupInfo = z.infer<typeof BackupInfo>;

/** How the last session ended: clean, crashed but intact, damaged, or locked (key unreadable). */
export const RecoveryStatus = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ok') }),
  z.strictObject({ state: z.literal('recovered') }),
  z.strictObject({ state: z.literal('corrupt'), latestBackup: BackupId.nullable() }),
  // The database key cannot be read (e.g. another Windows user): nothing is opened or changed.
  z.strictObject({ state: z.literal('locked') }),
]);
export type RecoveryStatus = z.infer<typeof RecoveryStatus>;

/** Where the data lives and how much space it takes (bytes). */
export const StorageSummary = z.strictObject({
  dataDir: z.string().max(1024),
  databaseBytes: z.number().int().nonnegative(),
  backupsBytes: z.number().int().nonnegative(),
});
export type StorageSummary = z.infer<typeof StorageSummary>;

/** Requests main sends to the core process, with the result type each one answers with. */
export const CoreRequest = z.discriminatedUnion('cmd', [
  z.strictObject({ cmd: z.literal('backup.list') }),
  z.strictObject({ cmd: z.literal('backup.create') }),
  z.strictObject({ cmd: z.literal('backup.restore'), id: BackupId }),
  z.strictObject({ cmd: z.literal('backup.delete'), id: BackupId }),
  z.strictObject({ cmd: z.literal('app.recoveryStatus') }),
  z.strictObject({ cmd: z.literal('app.startFresh') }),
  z.strictObject({ cmd: z.literal('storage.summary') }),
  z.strictObject({ cmd: z.literal('shutdown') }),
]);
export type CoreRequest = z.infer<typeof CoreRequest>;

export const CoreResult = {
  'backup.list': z.array(BackupInfo),
  'backup.create': BackupInfo,
  'backup.restore': z.null(),
  'backup.delete': z.null(),
  'app.recoveryStatus': RecoveryStatus,
  'app.startFresh': z.null(),
  'storage.summary': StorageSummary,
  shutdown: z.null(),
} satisfies Record<CoreRequest['cmd'], z.ZodType>;
export type CoreResult<C extends CoreRequest['cmd']> = z.infer<(typeof CoreResult)[C]>;

/** Envelopes on the main ↔ core MessagePort. Errors carry a code only; details stay in core logs. */
export const CoreEnvelope = z.strictObject({ id: z.number().int(), request: CoreRequest });
export const CoreReply = z.union([
  z.strictObject({ id: z.number().int(), ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ id: z.number().int(), ok: z.literal(false), error: z.string().max(64) }),
]);

/** First message main sends to the core: where its data lives. */
/** `dbKey` is null when main could not read the database key; the core then stays locked. */
export const CoreInit = z.strictObject({
  dataDir: z.string().min(1).max(1024),
  dbKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
