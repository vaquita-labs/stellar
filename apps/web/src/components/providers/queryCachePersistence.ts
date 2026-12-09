import type { QueryClient } from '@tanstack/react-query';
import { clearWalletSession } from '@/networks/stellar/walletSession';

export const QUERY_CACHE_KEY = 'vaquita-rq-cache';

// The persister re-dehydrates the cache on a throttle after every change, so
// clearing the client and removing the key is not enough: a write already
// scheduled would put the key back a second later. While blocked the storage
// ignores writes; the next sign-in lifts it.
let writesBlocked = false;

export function resumeQueryCachePersistence(): void {
  writesBlocked = false;
}

/** Storage for the persister that can be told to stop writing. */
export function createGuardedStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  if (typeof window === 'undefined') return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  return {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => {
      if (writesBlocked && key === QUERY_CACHE_KEY) return;
      window.localStorage.setItem(key, value);
    },
    removeItem: (key) => window.localStorage.removeItem(key),
  };
}

/**
 * Drop everything this browser holds about the signed-in user: the API session
 * token, the in-memory query cache and its persisted copy. Whoever uses the
 * browser next must find none of it.
 */
export function clearLocalSession(queryClient: QueryClient): void {
  writesBlocked = true;
  clearWalletSession();
  void queryClient.cancelQueries();
  queryClient.clear();
  if (typeof window !== 'undefined') window.localStorage.removeItem(QUERY_CACHE_KEY);
}
