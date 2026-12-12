'use client';

import { clearLocalSession } from '@/components/providers/queryCachePersistence';
import { usePollar } from '@pollar/react';
import { useQueryClient } from '@tanstack/react-query';
import { revokeWalletSession } from '@/networks/stellar/walletSession';
import { setActiveAdapter } from '@/networks/stellar/wallet/registry';
import { useConfigStore } from '../stores';

/**
 * Single source of truth for logging out.
 *
 * Pollar is the auth source of truth, so we just call its `logout()` (which
 * clears its own DPoP key + session). We then eagerly drop the active adapter
 * and wallet address so the auth-gate in `Providers.tsx` redirects to `/login`
 * immediately — `PollarBridge` also clears these when Pollar's `isAuthenticated`
 * flips, but doing it here avoids waiting a render for that to propagate.
 *
 * The API session token and the query cache (which holds the profile, email
 * included) are dropped too: they live in localStorage and would otherwise stay
 * for the next person on this browser.
 *
 * The API session token is revoked server-side first (fire-and-forget).
 *
 * Must be called from within the `PollarProvider` tree.
 */
export const useLogout = () => {
  const { logout } = usePollar();
  const queryClient = useQueryClient();
  const setWalletAddress = useConfigStore((s) => s.setWalletAddress);

  return async () => {
    // Before anything clears the token: the API must learn it is dead.
    revokeWalletSession();
    try {
      await logout();
    } finally {
      setActiveAdapter(null);
      setWalletAddress('');
      clearLocalSession(queryClient);
    }
  };
};
