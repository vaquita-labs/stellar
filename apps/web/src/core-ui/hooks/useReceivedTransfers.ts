'use client';

import { clientEnv } from '@/core-ui/config/clientEnv';
import { LIVE_QUERY_OPTIONS } from '@/core-ui/config/queryFreshness';
import { getHorizonUrl } from '@/networks/stellar/kit';
import { authFetch } from '@/networks/stellar/walletSession';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useConfigStore } from '../stores';
import type { ActivityItem } from '../helpers/activity';
import {
  incomingPaymentsToRows,
  mergeReceivedRows,
  type NetworkPaymentRecord,
  type ReceivedTransferRow,
  receivedTransferToActivity,
} from '../helpers/receivedTransfers';

const URL = () => `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/wallet-transfers/received`;

/** Payments asked for from the network; the newest ones are what the history needs. */
const NETWORK_PAYMENTS_LIMIT = 50;

export const receivedTransfersKey = (walletAddress?: string | null) => ['received-transfers', walletAddress] as const;
export const incomingPaymentsKey = (walletAddress?: string | null) => ['incoming-payments', walletAddress] as const;

/**
 * USDC that reached this wallet, as movement rows. Two sources, because
 * Pollar's history only holds what the wallet itself submitted:
 * - Vaquita's own ledger of transfers sent from the app (knows the vaquitag);
 * - the network's public list of the account's payments (also covers money
 *   sent from outside the app).
 * A failed read of either is simply missing from the list: it throws inside
 * the query so react-query keeps the last good value instead of caching an
 * empty one, and it never reaches the rest of the activity.
 */
export function useReceivedTransfers(): ActivityItem[] {
  const { walletAddress, token } = useConfigStore();
  const symbol = token?.symbol ?? 'USDC';
  const issuer = token?.issuer ?? null;

  const { data: server } = useQuery<ReceivedTransferRow[]>({
    queryKey: receivedTransfersKey(walletAddress),
    enabled: Boolean(walletAddress),
    ...LIVE_QUERY_OPTIONS,
    retry: 1,
    queryFn: async () => {
      const response = await authFetch(URL(), { method: 'GET' }, walletAddress!);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body?.status !== 'success') throw new Error(`received transfers → HTTP ${response.status}`);
      return (body.data?.transfers ?? []) as ReceivedTransferRow[];
    },
  });

  const { data: network } = useQuery<NetworkPaymentRecord[]>({
    queryKey: incomingPaymentsKey(walletAddress),
    // Without the token there is no telling which payments are ours.
    enabled: Boolean(walletAddress) && Boolean(token),
    staleTime: 30_000,
    refetchOnMount: true,
    retry: 1,
    queryFn: async () => {
      const response = await fetch(
        `${getHorizonUrl()}/accounts/${encodeURIComponent(walletAddress!)}/payments?order=desc&limit=${NETWORK_PAYMENTS_LIMIT}`,
        { cache: 'no-store' },
      );
      // A fresh account is not on the network yet: nothing received.
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`payments → HTTP ${response.status}`);
      const body = (await response.json()) as { _embedded?: { records?: NetworkPaymentRecord[] } };
      return body._embedded?.records ?? [];
    },
  });

  return useMemo(() => {
    const fromNetwork = walletAddress ? incomingPaymentsToRows(network ?? [], walletAddress, { symbol, issuer }) : [];
    return mergeReceivedRows(server ?? [], fromNetwork).map((row) => receivedTransferToActivity(row, symbol));
  }, [server, network, walletAddress, symbol, issuer]);
}
