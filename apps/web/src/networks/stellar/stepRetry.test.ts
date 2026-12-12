import { describe, expect, it, vi } from 'vitest';
import { retryStepIfTransient } from './stepRetry';

const noWait = () => Promise.resolve();
const transient = (e: unknown) => (e as Error).message === 'net';

describe('retryStepIfTransient', () => {
  it('returns at once when the first try works', async () => {
    const attempt = vi.fn().mockResolvedValue('ok');
    const isStillNeeded = vi.fn();
    expect(await retryStepIfTransient({ attempt, isTransient: transient, isStillNeeded, wait: noWait })).toEqual({
      applied: 'here',
      value: 'ok',
    });
    expect(isStillNeeded).not.toHaveBeenCalled();
  });

  it('retries a transient failure while the step is still needed', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(new Error('net')).mockResolvedValue('ok');
    const waits: number[] = [];
    const result = await retryStepIfTransient({
      attempt,
      isTransient: transient,
      isStillNeeded: async () => true,
      delaysMs: [10, 20],
      wait: async (ms) => void waits.push(ms),
    });
    expect(result).toEqual({ applied: 'here', value: 'ok' });
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([10]);
  });

  it('does not send again when the first try turns out to have landed', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('net'));
    const result = await retryStepIfTransient({ attempt, isTransient: transient, isStillNeeded: async () => false, wait: noWait });
    expect(result).toEqual({ applied: 'earlier' });
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('does not send again when it cannot tell whether the first try landed', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('net'));
    await expect(
      retryStepIfTransient({
        attempt,
        isTransient: transient,
        isStillNeeded: async () => {
          throw new Error('rpc down');
        },
        wait: noWait,
      }),
    ).rejects.toThrow('net');
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('never retries a failure that is not transient (a refusal)', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('User declined'));
    const isStillNeeded = vi.fn();
    await expect(retryStepIfTransient({ attempt, isTransient: transient, isStillNeeded, wait: noWait })).rejects.toThrow('User declined');
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(isStillNeeded).not.toHaveBeenCalled();
  });

  it('gives up after the bounded number of retries and throws the last error', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('net'));
    await expect(
      retryStepIfTransient({ attempt, isTransient: transient, isStillNeeded: async () => true, delaysMs: [1, 1], wait: noWait }),
    ).rejects.toThrow('net');
    expect(attempt).toHaveBeenCalledTimes(3);
  });
});
