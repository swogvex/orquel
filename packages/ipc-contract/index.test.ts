import { describe, expect, it } from 'vitest';
import {
  ApiKey,
  BackupId,
  ChatSendInput,
  ConnectInput,
  CoreEnvelope,
  CoreRequest,
  ExternalLink,
} from './index';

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

  it('accepts only key-shaped keys, fixed links and bounded chat input', () => {
    expect(ApiKey.safeParse('sk-ant-api03-abcdef').success).toBe(true);
    for (const bad of ['short', 'sk ant with spaces', 'sk-ñññññññ', 'x'.repeat(513)])
      expect(ApiKey.safeParse(bad).success).toBe(false);
    expect(ExternalLink.safeParse('openai-keys').success).toBe(true);
    expect(ExternalLink.safeParse('https://example.com').success).toBe(false);
    expect(
      ConnectInput.safeParse({ provider: 'gemini', alias: 'x', key: null, preferred: true })
        .success,
    ).toBe(false);
    const send = {
      streamId: '10000000-0000-4000-8000-000000000001',
      accountId: '00000000-0000-4000-8000-000000000001',
      conversationId: '30000000-0000-4000-8000-000000000001',
      model: 'm',
      modelName: 'm',
      text: 'hola',
      effort: null,
    };
    expect(ChatSendInput.safeParse(send).success).toBe(true);
    expect(ChatSendInput.safeParse({ ...send, text: null }).success).toBe(true);
    expect(ChatSendInput.safeParse({ ...send, key: 'sk-smuggled-key' }).success).toBe(false);
    // The renderer never sends a history: the core keeps it.
    expect(
      ChatSendInput.safeParse({ ...send, messages: [{ role: 'system', content: 'x' }] }).success,
    ).toBe(false);
    expect(ChatSendInput.safeParse({ ...send, text: '' }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...send, conversationId: '../x' }).success).toBe(false);
  });
});
