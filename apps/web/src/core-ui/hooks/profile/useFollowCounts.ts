'use client';

import { getJson } from '@/core-ui/api/http';
import { useConfigStore } from '@/core-ui/stores';
import type { FollowCountsResponseDTO } from '@/core-ui/types';
import { useQuery } from '@tanstack/react-query';

/** Shared query key so mutations (useToggleFollow) can patch this cache. */
export const followCountsKey = (
  networkName: string | undefined,
  walletAddress: string | undefined,
) => ['profile', networkName, walletAddress, 'follow-counts'] as const;

/**
 * Following + follower counts for the current viewer, shown on the /profile
 * stats row.
 */
export const useFollowCounts = () => {
  const { network, walletAddress } = useConfigStore();

  return useQuery<FollowCountsResponseDTO>({
    queryKey: followCountsKey(network?.networkName, walletAddress),
    queryFn: async () => {
      const data = await getJson<FollowCountsResponseDTO>(
        `/follows/wallet/${walletAddress}/counts`,
        undefined,
        walletAddress,
      );
      return (
        data ?? {
          networkName: network?.networkName ?? '',
          walletAddress: walletAddress ?? '',
          following: 0,
          followers: 0,
        }
      );
    },
    enabled: !!network?.networkName && !!walletAddress,
    // Followers change when OTHER users follow you — nothing on this client
    // invalidates that. The global default (staleTime: Infinity +
    // refetchOnMount: false + localStorage persistence) would pin the cached
    // numbers forever, surviving even hard reloads. Refetch on every mount:
    // the persisted value still renders instantly, then reconciles.
    staleTime: 0,
    refetchOnMount: 'always',
  });
};
