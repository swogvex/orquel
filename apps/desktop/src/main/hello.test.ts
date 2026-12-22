import { describe, expect, it } from 'vitest';
import { HELLO_AVAILABILITY, HELLO_RESULTS } from '../shared/lock';
import { statusOf } from '../renderer/AppLock';
import { parseAnswer } from './hello';

describe('parseAnswer', () => {
  it('takes only a known Windows Hello answer', () => {
    expect(parseAnswer('Verified', HELLO_RESULTS)).toBe('Verified');
    expect(parseAnswer(' Available\r\n', HELLO_AVAILABILITY)).toBe('Available');
    expect(parseAnswer('', HELLO_RESULTS)).toBe('Failed');
    expect(parseAnswer('Verified; rm -rf', HELLO_RESULTS)).toBe('Failed');
    expect(parseAnswer('verified', HELLO_RESULTS)).toBe('Failed');
  });
});

describe('statusOf', () => {
  it('turns each answer into what the lock screen says', () => {
    expect(statusOf('Canceled')).toBe('cancelled');
    expect(statusOf('NotConfiguredForUser')).toBe('notSetUp');
    expect(statusOf('DeviceNotPresent')).toBe('notSetUp');
    expect(statusOf('RetriesExhausted')).toBe('failed');
    expect(statusOf('Failed')).toBe('failed');
  });
});
