/**
 * Retry for the second signed step of a two-step money move (the first step is
 * already on the ledger), when the step failed because the request to the
 * provider never came back.
 *
 * Retrying a signed submission is only safe if the first one did not land. A
 * request that "failed" at the browser may still have reached the chain, so the
 * caller supplies `isStillNeeded`, a fresh read of whether the step's effect is
 * still missing. It is checked before every retry; if it cannot be read, or the
 * effect is already there, nothing is sent again.
 */

/** Pause before each retry. The first covers a ledger (~5s) so a submission that did land is visible. */
export const STEP_RETRY_DELAYS_MS = [5_000, 6_000, 8_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type RetriedStep<T> = { applied: 'here'; value: T } | { applied: 'earlier' };

export async function retryStepIfTransient<T>(options: {
  attempt: () => Promise<T>;
  /** True for a failure that says nothing about the step itself (never a user refusal). */
  isTransient: (error: unknown) => boolean;
  /** Fresh read: is the step's effect still missing? A throw means "cannot tell". */
  isStillNeeded: () => Promise<boolean>;
  delaysMs?: number[];
  wait?: (ms: number) => Promise<unknown>;
}): Promise<RetriedStep<T>> {
  const { attempt, isTransient, isStillNeeded, delaysMs = STEP_RETRY_DELAYS_MS, wait = sleep } = options;
  for (let retry = 0; ; retry += 1) {
    try {
      return { applied: 'here', value: await attempt() };
    } catch (error) {
      const delay = delaysMs[retry];
      if (delay === undefined || !isTransient(error)) throw error;
      await wait(delay);
      let needed: boolean;
      try {
        needed = await isStillNeeded();
      } catch {
        // Cannot tell whether the first try landed: sending again could double it.
        throw error;
      }
      if (!needed) return { applied: 'earlier' };
    }
  }
}
