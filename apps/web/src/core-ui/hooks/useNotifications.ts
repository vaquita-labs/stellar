'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authFetch } from '@/networks/stellar/walletSession';
import { clientEnv } from '../config/clientEnv';
import { VOLATILE_QUERY_OPTIONS } from '../config/queryFreshness';
import { useConfigStore } from '../stores';

export type NotificationType = 'deposit' | 'reward' | 'streak' | 'friend' | 'system';

/**
 * One row of the notifications feed (mirrors the API's NotificationDTO).
 * `messageKey` + `params` map to `notificationsCenter.messages.<key>.{title,body}`
 * i18n entries; `link` is the in-app route opened on tap ('' = not clickable).
 */
export type AppNotification = {
  id: string;
  type: NotificationType;
  messageKey: string;
  params: Record<string, string | number>;
  link: string;
  read: boolean;
  /** epoch ms */
  createdAt: number;
};

export type NotificationsResponseDTO = {
  networkName: string;
  walletAddress: string;
  notifications: AppNotification[];
  unread: number;
};

/**
 * The feed and its read mutations are private to the wallet: every call carries
 * the wallet-session token (`authFetch`). Same `{ data }` envelope and error
 * semantics as `apiFetch` in `../api/http`.
 */
async function walletApi<T>(walletAddress: string, path: string, init: RequestInit = {}): Promise<T | null> {
  const response = await authFetch(
    `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/notifications/wallet/${walletAddress}${path}`,
    init,
    walletAddress,
  );
  const body: { data?: T; message?: string; error?: string } | null = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.message ?? body?.error ?? `Request failed (${response.status})`);
  return body?.data ?? null;
}

const postWallet = (walletAddress: string, path: string, body?: unknown) =>
  walletApi(walletAddress, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const notificationsQueryKey = (walletAddress: string | null | undefined) => ['notifications', walletAddress];

export const useNotifications = () => {
  const { walletAddress } = useConfigStore();
  return useQuery<NotificationsResponseDTO | null>({
    queryKey: notificationsQueryKey(walletAddress),
    queryFn: () => walletApi<NotificationsResponseDTO>(walletAddress!, '', { method: 'GET' }),
    // Notifications are written by the backend, not by this session, so the
    // realtime channel is the only thing that would ever refresh them.
    ...VOLATILE_QUERY_OPTIONS,
    enabled: !!walletAddress,
  });
};

/** Unread count for the header bell badge. */
export const useUnreadNotificationsCount = (): number => useNotifications().data?.unread ?? 0;

/** Optimistically flips rows to read in the cache, then syncs with the server. */
const useReadMutation = (
  mutationFn: (id: string) => Promise<unknown>,
  apply: (data: NotificationsResponseDTO, id: string) => NotificationsResponseDTO,
) => {
  const queryClient = useQueryClient();
  const { walletAddress } = useConfigStore();
  const queryKey = notificationsQueryKey(walletAddress);

  return useMutation({
    mutationFn,
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<NotificationsResponseDTO | null>(queryKey, (prev) =>
        prev ? apply(prev, id) : prev,
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
};

export const useMarkNotificationRead = () => {
  const { walletAddress } = useConfigStore();
  return useReadMutation(
    (id) => postWallet(walletAddress!, '/read', { id }),
    (data, id) => ({
      ...data,
      unread: Math.max(0, data.unread - (data.notifications.some((n) => n.id === id && !n.read) ? 1 : 0)),
      notifications: data.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
    }),
  );
};

export const useMarkAllNotificationsRead = () => {
  const { walletAddress } = useConfigStore();
  return useReadMutation(
    () => postWallet(walletAddress!, '/read-all'),
    (data) => ({
      ...data,
      unread: 0,
      notifications: data.notifications.map((n) => ({ ...n, read: true })),
    }),
  );
};
