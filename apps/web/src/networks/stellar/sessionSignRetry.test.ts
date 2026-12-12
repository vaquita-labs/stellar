import { describe, expect, it } from 'vitest';
import {
  classifySignFailure,
  nextSignRetryDelay,
  SIGN_RETRY_DELAYS_MS,
  sessionFailureReason,
} from './sessionSignRetry';

describe('classifySignFailure', () => {
  it('a conflict while the wallet settles is transient', () => {
    expect(classifySignFailure({ status: 'error', code: 'SDK_WALLET_NOT_READY' })).toBe('transient');
    expect(classifySignFailure({ status: 'error', code: 'SDK_COSIGN_GAS_PENDING' })).toBe('transient');
    expect(classifySignFailure({ status: 'error', code: 'SDK_TX_CONFLICT', details: 'Conflict' })).toBe('transient');
    expect(classifySignFailure({ status: 'error', details: 'request failed with status 409' })).toBe('transient');
    expect(classifySignFailure({ status: 'error', message: 'The account is still being created' })).toBe('transient');
  });

  it('a decision is never transient, whatever the wording', () => {
    expect(classifySignFailure({ status: 'error', code: 'SDK_CONFIRMATION_DECLINED', details: 'the user declined the transaction' })).toBe('refused');
    expect(classifySignFailure({ status: 'error', code: 'SDK_COSIGN_REJECTED' })).toBe('refused');
    expect(classifySignFailure({ status: 'error', code: 'SDK_COSIGN_EXPIRED', details: 'conflict with an expired request' })).toBe('refused');
  });

  it('keeps the recovery and device cases apart from the retry', () => {
    expect(classifySignFailure({ status: 'error', code: 'SDK_WALLET_RECOVERY_REQUIRED' })).toBe('recovery-required');
    expect(classifySignFailure({ status: 'error', code: 'SDK_COSIGN_DEVICE_NOT_ENROLLED' })).toBe('device-not-enrolled');
  });

  it('anything unknown is not retried', () => {
    expect(classifySignFailure({ status: 'error', code: 'SDK_UNKNOWN', details: 'boom' })).toBe('other');
    expect(classifySignFailure({ status: 'error', details: 'User declined access' })).toBe('refused');
    expect(classifySignFailure(null)).toBe('other');
    expect(classifySignFailure(undefined)).toBe('other');
  });
});

describe('nextSignRetryDelay', () => {
  it('backs off and gives up after the last delay', () => {
    const delays: number[] = [];
    for (let i = 0; ; i += 1) {
      const d = nextSignRetryDelay('transient', i);
      if (d === null) break;
      delays.push(d);
    }
    expect(delays).toEqual([...SIGN_RETRY_DELAYS_MS]);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(delays.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(60_000);
  });

  it('never retries anything but a transient refusal', () => {
    for (const kind of ['recovery-required', 'device-not-enrolled', 'refused', 'other'] as const) {
      expect(nextSignRetryDelay(kind, 0)).toBeNull();
    }
  });
});

describe('sessionFailureReason', () => {
  it('tells a decision from an unavailable wallet', () => {
    expect(sessionFailureReason('refused')).toBe('declined');
    expect(sessionFailureReason('transient')).toBe('unavailable');
    expect(sessionFailureReason('other')).toBe('unavailable');
  });
});
