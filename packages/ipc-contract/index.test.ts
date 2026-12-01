import { describe, expect, it } from 'vitest';
import { BackupId, CoreEnvelope, CoreRequest } from './index';

describe('ipc contract', () => {
  it('accepts only generated backup ids', () => {
    expect(BackupId.safeParse('20261201-142233-daily').success).toBe(true);
    for (const bad of ['../orquel.db', '20261201-142233-daily/..', '20261201-142233-other', 'x'])
      expect(BackupId.safeParse(bad).success).toBe(false);
  });

  it('rejects unknown commands and extra fields', () => {
    expect(
      CoreRequest.safeParse({ cmd: 'backup.restore', id: '20261201-142233-manual' }).success,
    ).toBe(true);
    expect(CoreRequest.safeParse({ cmd: 'fs.read', path: 'C:/' }).success).toBe(false);
    expect(CoreRequest.safeParse({ cmd: 'backup.list', extra: 1 }).success).toBe(false);
    expect(CoreEnvelope.safeParse({ id: 1, request: { cmd: 'backup.list' }, x: 1 }).success).toBe(
      false,
    );
  });
});
