'use client';

import { useConfigStore } from '@/core-ui/stores';
import { usePollar } from '@pollar/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { clearLocalSession, resumeQueryCachePersistence } from '@/components/providers/queryCachePersistence';
import { WALLET_SESSION_STARTED_EVENT } from '@/networks/stellar/walletSession';
import { ensureWalletAddress, walletReadinessPollMs } from '@/networks/stellar/walletReady';
import { pollarAdapter, setPollarBinding } from './adapters/pollar-adapter';
import { usePollarReadyStore } from './pollarReady';
import { getActiveAdapter, setActiveAdapter } from './registry';

/** `['profile', network, wallet, <name>]` queries whose route requires the wallet session. */
const SESSION_GATED_PROFILE_QUERIES = new Set([
  'daily-check',
  'profile-rewards',
  'profile-map-objects-available',
  'follow-counts',
  'follow-list',
  'following-wallets',
  'friends-search',
  'friends-suggestions',
  'liked-maps',
]);

/**
 * Bridges Pollar's React context into the framework-agnostic wallet registry.
 *
 * Responsibilities:
 *  - When the user is authenticated with Pollar, bind the PollarClient + wallet address
 *    into the adapter and mark Pollar as the active adapter.
 *  - When the user logs out, clear the binding and (if Pollar was active) clear the adapter.
 *  - Mirror the wallet address into the existing Zustand store so the rest of the app keeps working.
 */
export function PollarBridge() {
  const { wallet, isAuthenticated, getClient, logout } = usePollar();
  const walletAddress = wallet?.address ?? null;
  const setWalletAddress = useConfigStore((s) => s.setWalletAddress);
  const setPollarReady = usePollarReadyStore((s) => s.setReady);

  // Track when Pollar's initial session restore (`client.ready()`) has resolved.
  // This alone is NOT enough to declare the auth-gate "settled": `ready()` can
  // resolve a tick before `usePollar()` re-renders with the restored
  // `walletAddress`, so we also wait for the mirror below before flipping
  // `pollarReady`. Otherwise F5 bounces a logged-in user to /login.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const client = getClient();
    let cancelled = false;
    void client.ready().then(() => {
      if (cancelled) return;
      setRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, [getClient]);

  // A signed-in user with no address never flips `pollarReady` (the gate waits
  // for one), so the home skeleton stays up and the vaquitag screen never
  // opens. Ask Pollar for the wallet; the effect below binds it once the
  // address arrives. A failure releases the gate instead of spinning forever.
  useEffect(() => {
    if (!restored || !isAuthenticated || walletAddress) return;
    const client = getClient();
    let cancelled = false;
    void ensureWalletAddress(client).catch((err) => {
      if (cancelled) return;
      console.warn('[pollar-bridge] could not prepare the wallet', err);
      setPollarReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [restored, isAuthenticated, walletAddress, getClient, setPollarReady]);

  // The SDK watches a new account for about a minute and then stops, so a slow
  // creation left every "wallet is being created" notice (and the session
  // signature that waits for it) stuck for minutes after the account existed on
  // the network. While the wallet says so, keep reading its state ourselves.
  const provisioning = wallet?.provisioning;
  const readinessPollMs = isAuthenticated ? walletReadinessPollMs(provisioning) : null;
  useEffect(() => {
    if (readinessPollMs === null) return;
    const client = getClient();
    const timer = setInterval(() => void client.refreshWalletState().catch(() => undefined), readinessPollMs);
    return () => clearInterval(timer);
  }, [readinessPollMs, getClient]);

  // Any sign-out that did not go through `useLogout` (Pollar session expired or
  // ended elsewhere, wallet switched) must leave nothing of the previous user
  // behind either: API token and query cache. Also runs once after the first
  // settled load when nobody is signed in, to sweep leftovers of an earlier
  // session. Reads the store's address, not Pollar's: that is what the auth gate
  // calls "signed in", and it also covers a wallet that is not Pollar's. Waits
  // for `pollarReady`, which only flips after the restored address has been
  // mirrored into the store, so a reload of a signed-in user is never a sign-out.
  const queryClient = useQueryClient();
  const pollarReady = usePollarReadyStore((s) => s.ready);
  const storeWallet = useConfigStore((s) => s.walletAddress);
  const lastWallet = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!pollarReady) return;
    const current = storeWallet || null;
    const previous = lastWallet.current;
    lastWallet.current = current;
    if (current) {
      // The wallet changed under a live session: the old user's data goes.
      if (previous && previous !== current) clearLocalSession(queryClient);
      resumeQueryCachePersistence();
      return;
    }
    // `current` is null: only a transition to signed-out, or the first read.
    if (previous === undefined || previous) clearLocalSession(queryClient);
  }, [pollarReady, storeWallet, queryClient]);

  // A login minted the API token after the profile was read without it (that
  // read only carries the public subset): read it again for the private fields.
  useEffect(() => {
    const refetchProfile = () => {
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'profile' && q.queryKey[3] === 'profile-data' });
      // Private reads that go out with the session token: any that ran before the
      // login finished came back 401/403, so refetch them now that a token exists.
      void queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'deposit' ||
          q.queryKey[0] === 'notifications' ||
          q.queryKey[0] === 'defi-earnings' ||
          q.queryKey[0] === 'explore' ||
          (q.queryKey[0] === 'profile' && SESSION_GATED_PROFILE_QUERIES.has(String(q.queryKey[3]))),
      });
    };
    window.addEventListener(WALLET_SESSION_STARTED_EVENT, refetchProfile);
    return () => window.removeEventListener(WALLET_SESSION_STARTED_EVENT, refetchProfile);
  }, [queryClient]);

  useEffect(() => {
    if (isAuthenticated && walletAddress) {
      setPollarBinding({
        client: getClient(),
        walletAddress,
        logout,
      });
      // Pollar is the source of truth while authenticated — always make it the active adapter
      // so signing routes through Pollar instead of any previously-active kit session.
      setActiveAdapter(pollarAdapter);
      setWalletAddress(walletAddress);
    } else {
      // Not authenticated: drop the binding. If Pollar was the active adapter, demote it.
      setPollarBinding(null);
      const active = getActiveAdapter();
      if (active?.id === 'pollar') {
        setActiveAdapter(null);
        setWalletAddress('');
      }
    }

    // Declare the gate "ready" only once restore has resolved AND the auth state
    // is consistent: either Pollar is genuinely logged out (redirect is correct),
    // or the restored address has been mirrored into the store (so the gate sees
    // `isAuthenticated` before it sees `pollarReady`). This closes the F5 flash.
    if (restored && (!isAuthenticated || walletAddress)) {
      setPollarReady(true);
    }
  }, [restored, isAuthenticated, walletAddress, getClient, logout, setWalletAddress, setPollarReady]);

  return null;
}
