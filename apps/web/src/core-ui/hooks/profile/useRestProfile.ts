import type { AvatarConfig } from '@vaquita/avatar';
import { clientEnv } from '@/core-ui/config/clientEnv';
import { authFetch } from '@/networks/stellar/walletSession';
import { useConfigStore } from '@/core-ui/stores';
import { NotificationPreferences, ProfileMapObjectsResponseDTO } from '@/core-ui/types';
import { useCallback } from 'react';

export const useRestProfile = () => {
  const { network, walletAddress } = useConfigStore();

  const networkName = network?.networkName || '';

  const saveNickname = useCallback(
    async (payload: { nickname: string }) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/nickname`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message as string | undefined,
        // Set by `authFetch` when the session login itself failed (and why).
        code: data?.code as string | undefined,
        reason: data?.reason as string | undefined,
      };
    },
    [networkName, walletAddress]
  );

  // Update nickname and/or email together. The API validates and saves each
  // field independently, so `result` reports a per-field `{ saved, error }`:
  // one field can succeed while the other reports a friendly error.
  const saveProfile = useCallback(
    async (payload: { nickname?: string; email?: string }) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message as string | undefined,
        result: data?.data as
          | {
              nickname: { saved: boolean; error: string | null; code?: string | null };
              email: { saved: boolean; error: string | null; code?: string | null };
            }
          | undefined,
      };
    },
    [networkName, walletAddress]
  );

  const saveProfileFlags = useCallback(
    async (payload: {
      onboardingCompleted?: boolean;
      tutorialCompleted?: boolean;
      homeTourCompleted?: boolean;
      cryptoSavvy?: boolean;
    }) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/flags`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message,
      };
    },
    [networkName, walletAddress]
  );

  // Record acceptance of the legal bundle (Privacy Policy + Terms + Risk
  // Disclosure). Plain `fetch`, on purpose: `authFetch` first makes the wallet
  // sign a challenge to mint a session token, and on a brand-new wallet that
  // signature fails often enough that users were left stuck on the gate — which
  // blocks the whole app — with nothing to do about it. The wallet travels in
  // the body and the server trusts it (see apps/api/src/routes/legal/route.ts).
  const acceptLegal = useCallback(
    async (payload: { policyVersion: string; jurisdictionAttested: boolean; locale?: string }) => {
      const response = await fetch(`${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/legal/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, walletAddress }),
      });
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message as string | undefined,
      };
    },
    [walletAddress]
  );

  // Persist the user's display preferences (language / currency). The API
  // validates each id against the active project config; an unknown id comes
  // back as a failure with a message.
  const saveProfilePreferences = useCallback(
    async (payload: { language?: string; currency?: string }) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/preferences`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message,
      };
    },
    [networkName, walletAddress]
  );

  // Persist notification toggles. Keys are merged server-side, so a single
  // toggle can be PATCHed on its own; enabling `email` fails with a friendly
  // message while the profile has no email address.
  const saveNotificationPreferences = useCallback(
    async (payload: Partial<NotificationPreferences>) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/notification-preferences`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message,
      };
    },
    [networkName, walletAddress]
  );

  // The avatar is a set of catalog ids, never an image — there is no upload
  // endpoint. The API re-normalizes whatever we send against the same catalog,
  // so a stale client can't persist an option that no longer exists.
  const saveAvatar = useCallback(
    async (config: AvatarConfig) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress}/avatar`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config),
        },
        walletAddress
      );
      const data = await response.json();

      return {
        success: data?.status === 'success',
        message: data?.message as string | undefined,
        avatarConfig: data?.data?.avatarConfig as AvatarConfig | undefined,
      };
    },
    [networkName, walletAddress]
  );

  const checkNicknameAvailability = useCallback(
    async (nickname: string): Promise<{ available: boolean; reason?: 'not-allowed' | 'invalid-format' }> => {
      const response = await fetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/nickname-available?nickname=${encodeURIComponent(nickname)}`
      );
      const data = await response.json();
      const reason = data?.data?.reason;
      return {
        available: data?.data?.available === true,
        reason: reason === 'not-allowed' || reason === 'invalid-format' ? reason : undefined,
      };
    },
    [networkName]
  );

  const goldDailyCollect = useCallback(async () => {
    const response = await authFetch(
      `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress || ''}/gold-daily-collect`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      walletAddress
    );
    // Un 401 puede venir sin cuerpo; parsear a la defensiva para que el error
    // que se reporte sea el status y no un "Unexpected end of JSON input".
    const data = await response.json().catch(() => null);
    // El modal celebra en cuanto esta promesa resuelve. Sin mirar el status,
    // un 400 ("there are no gold coins to collect"), un 401 o un 500 también
    // resolvían: la pantalla de éxito decía "+N monedas" por una entrega que
    // nunca ocurrió, y al recargar el número volvía al de antes. Tirando el
    // error se alcanza el `catch` que ya tiene el modal, que vuelve al cofre
    // cerrado.
    if (!response.ok) {
      throw new Error(data?.message || `gold-daily-collect → HTTP ${response.status}`);
    }

    return data;
  }, [networkName, walletAddress]);

  const saveMapObjects = useCallback(
    async (payload: { objects: ProfileMapObjectsResponseDTO['objects'] }) => {
      const response = await authFetch(
        `${clientEnv.NEXT_PUBLIC_SERVICES_URL}/api/v1/profile/wallet/${walletAddress || ''}/map-objects`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        walletAddress
      );
      const data = await response.json();

      return data;
    },
    [networkName, walletAddress]
  );

  return {
    saveNickname,
    saveProfile,
    saveProfileFlags,
    acceptLegal,
    saveProfilePreferences,
    saveNotificationPreferences,
    saveAvatar,
    checkNicknameAvailability,
    goldDailyCollect,
    saveMapObjects,
  };
};
