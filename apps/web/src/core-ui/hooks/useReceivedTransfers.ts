'use client';

import { clientEnv } from '@/core-ui/config/clientEnv';
import { LIVE_QUERY_OPTIONS } from '@/core-ui/config/queryFreshness';
import { authFetch } from '@/networks/stellar/walletSession';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useConfigStore } from '../stores';
import type { ActivityItem } from '../helpers/activity';
import { type ReceivedTransferRow, receivedTransferToActivity } from '../helpers/receivedTransfers';

const URL = () => `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/wallet-transfers/received`;

export const receivedTransfersKey = (walletAddress?: string | null) => ['received-transfers', walletAddress] as const;

/**
 * USDC other Vaquita users sent to this wallet. Pollar's history only holds
 * what the wallet itself submitted, so these come from the server's ledger.
 * A failed read is an empty list: it must never blank the rest of the activity.
 */
export function useReceivedTransfers(): ActivityItem[] {
  const { walletAddress, token } = useConfigStore();
  const symbol = token?.symbol ?? 'USDC';
  const { data } = useQuery<ReceivedTransferRow[]>({
    queryKey: receivedTransfersKey(walletAddress),
    enabled: Boolean(walletAddress),
    ...LIVE_QUERY_OPTIONS,
    retry: 1,
    queryFn: async () => {
      try {
        const response = await authFetch(URL(), { method: 'GET' }, walletAddress!);
        const body = await response.json().catch(() => ({}));
        if (!response.ok || body?.status !== 'success') return [];
        return (body.data?.transfers ?? []) as ReceivedTransferRow[];
      } catch {
        return [];
      }
    },
  });
  return useMemo(() => (data ?? []).map((row) => receivedTransferToActivity(row, symbol)), [data, symbol]);
}
