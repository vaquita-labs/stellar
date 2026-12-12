'use client';

import { toast } from '@heroui/react';
import { usePollar } from '@pollar/react';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiCheck, FiX } from 'react-icons/fi';
import {
  isWalletRecoveryRequired,
  waitForWalletReady,
  WALLET_READY_WAIT_MS,
} from '@/networks/stellar/walletReady';
import { NICKNAME_MIN_LENGTH, NICKNAME_NEW_MAX_LENGTH, sanitizeNewNickname } from '../../../helpers';
import { useRestProfile } from '../../../hooks';
import { openCosign, openWalletRecovery, useWalletRecoveryStore } from '../../../stores';
import { Button } from '../../atoms';
import { Notice } from '../../molecules/Notice';
import { nicknameSaveVerdict, shouldResumeHeldSave } from './usernameSave';

interface UsernamePromptProps {
  onDone: () => void;
}

const MIN_LENGTH = NICKNAME_MIN_LENGTH;

type AvailabilityStatus = 'idle' | 'short' | 'checking' | 'available' | 'taken' | 'blocked' | 'error';

export function UsernamePrompt({ onDone }: UsernamePromptProps) {
  const { t } = useTranslation();
  const { wallet, getClient, recoveryLocked } = usePollar();
  const { saveNickname, checkNicknameAvailability } = useRestProfile();
  const [nickname, setNickname] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<AvailabilityStatus>('idle');
  // Why the last save did not finish, said on screen (never only in a toast
  // that disappears): the recovery sheet is the next step, the sign-in was not
  // confirmed, or the wallet did not answer in time.
  const [failure, setFailure] = useState<'recovery' | 'declined' | 'unavailable' | null>(null);
  // A new email login returns before the Stellar account exists. Saving now
  // would sign a challenge the network refuses, and the sheet would report
  // "Authentication required" as if the vaquitag itself had failed.
  const provisioning = wallet?.provisioning;
  const walletPreparing = provisioning === 'CREATING';

  // PollarBridge keeps re-reading the wallet's state while it says "creating", so
  // this notice goes away as soon as the account is ready.

  // Para descartar respuestas de checks viejos (race conditions)
  const requestIdRef = useRef(0);
  // The name the user already accepted, held while something outside this
  // screen finishes (the first recovery method, the wallet's creation). It is
  // saved by itself when that is done.
  const heldName = useRef<string | null>(null);
  const wasRecoveryLocked = useRef(recoveryLocked);
  const recoveryOpen = useWalletRecoveryStore((s) => s.open);
  const wasRecoveryOpen = useRef(recoveryOpen);
  const saveRef = useRef<(name: string) => Promise<void>>(async () => {});

  const trimmed = nickname.trim();

  const save = async (name: string) => {
    setSaving(true);
    setFailure(null);
    try {
      const client = getClient();
      // Read the wallet fresh instead of trusting the last value the SDK pushed:
      // after its watch gave up it can say "creating" for an account that exists.
      const provisioningNow = (await client.refreshWalletState().catch(() => null)) ?? client.getWallet()?.provisioning;
      // The nickname endpoint needs a signature. A co-signed account cannot
      // sign until this device approves its creation, and that request is easy
      // to miss: Pollar only lists it once, at login. Surface it and wait,
      // instead of posting the name with no session.
      if (provisioningNow === 'CREATING' || provisioningNow === 'NONE') {
        let pending = await client.cosign.pending().catch(() => []);
        if (pending.length === 0 && provisioningNow === 'CREATING') {
          await client.createWallet().catch(() => undefined);
          pending = await client.cosign.pending().catch(() => []);
        }
        if (pending.length > 0) openCosign();
        await waitForWalletReady(client, pending.length > 0 ? 180_000 : WALLET_READY_WAIT_MS, {
          refresh: () => client.refreshWalletState(),
        });
      }

      const result = await saveNickname({ nickname: name });
      const verdict = nicknameSaveVerdict(result);
      if (verdict === 'saved') {
        heldName.current = null;
        toast.success(t('onboarding.username.savedToast', 'Username saved'), { timeout: 3000 });
        onDone();
        return;
      }
      if (verdict === 'recovery' || verdict === 'unavailable') heldName.current = name;
      if (verdict === 'recovery' || verdict === 'declined' || verdict === 'unavailable') {
        setFailure(verdict);
        return;
      }
      toast.danger(t('onboarding.username.saveErrorToast', 'Could not save username'), {
        description: result.message,
        timeout: 4000,
      });
      if (verdict === 'taken') setStatus('taken');
    } catch (error) {
      if (isWalletRecoveryRequired(error)) {
        heldName.current = name;
        setFailure('recovery');
        return;
      }
      // The wallet did not become ready in time, or anything unexpected: the
      // name is kept and saved by itself once the wallet is ready; Try again
      // does it right away.
      console.warn('[username] could not save the vaquitag', error);
      heldName.current = name;
      setFailure('unavailable');
    } finally {
      setSaving(false);
    }
  };
  // Latest `save` for the effects below. Declared before them, so it runs first.
  useEffect(() => {
    saveRef.current = save;
  });

  // The recovery sheet closed (or the wallet got its first recovery method)
  // with the name held: save it now, no second Continue needed.
  useEffect(() => {
    const unlocked = wasRecoveryLocked.current && !recoveryLocked;
    wasRecoveryLocked.current = recoveryLocked;
    const closed = shouldResumeHeldSave(heldName.current, wasRecoveryOpen.current, recoveryOpen);
    wasRecoveryOpen.current = recoveryOpen;
    const held = heldName.current;
    // Closed with the wallet still locked: saving again would only reopen the
    // recovery sheet, so the notice and its button wait for the user instead.
    if (held && (unlocked || (closed && !recoveryLocked))) void saveRef.current(held);
  }, [recoveryLocked, recoveryOpen]);

  // The account finished being created while a failed save waited for it: only
  // the moment it turns READY counts, so a wallet that was already ready never
  // loops the save.
  const wasReady = useRef(provisioning === 'READY');
  const failureRef = useRef(failure);
  useEffect(() => {
    failureRef.current = failure;
  }, [failure]);
  useEffect(() => {
    const justBecameReady = !wasReady.current && provisioning === 'READY';
    wasReady.current = provisioning === 'READY';
    if (justBecameReady && heldName.current && failureRef.current === 'unavailable') void saveRef.current(heldName.current);
  }, [provisioning]);

  // Debounce de la verificación de disponibilidad contra el backend
  useEffect(() => {
    if (trimmed.length === 0) {
      setStatus('idle');
      return;
    }
    if (trimmed.length < MIN_LENGTH) {
      setStatus('short');
      return;
    }

    setStatus('checking');
    const requestId = ++requestIdRef.current;

    const timeout = setTimeout(async () => {
      try {
        const { available, reason } = await checkNicknameAvailability(trimmed);
        if (requestId !== requestIdRef.current) return; // respuesta obsoleta
        // 'invalid-format' can only happen if something slips past the input
        // sanitizer — surface it as "not allowed" rather than "taken".
        setStatus(available ? 'available' : reason ? 'blocked' : 'taken');
      } catch {
        if (requestId !== requestIdRef.current) return;
        setStatus('error');
      }
    }, 500);

    return () => clearTimeout(timeout);
  }, [trimmed, checkNicknameAvailability]);

  const canSave = status === 'available' && !saving;
  const retrying = failure !== null && failure !== 'recovery';

  const handleSubmit = async () => {
    if (failure === 'recovery' && heldName.current) {
      openWalletRecovery();
      return;
    }
    if (!canSave && !(failure && heldName.current)) return;
    await save(heldName.current ?? trimmed);
  };

  const helper = (() => {
    switch (status) {
      case 'short':
        return {
          text: t('onboarding.username.helperShort', 'At least {{count}} characters', {
            count: MIN_LENGTH,
          }),
          className: 'text-black/50',
        };
      case 'checking':
        return {
          text: t('onboarding.username.helperChecking', 'Checking availability…'),
          className: 'text-black/50',
        };
      case 'available':
        return {
          text: t('onboarding.username.helperAvailable', '@{{name}} is available', {
            name: trimmed,
          }),
          className: 'text-success',
        };
      case 'taken':
        return {
          text: t('onboarding.username.helperTaken', '@{{name}} is already taken', {
            name: trimmed,
          }),
          className: 'text-error',
        };
      case 'blocked':
        return {
          text: t('onboarding.username.helperBlocked', 'That username is not allowed'),
          className: 'text-error',
        };
      case 'error':
        return {
          text: t('onboarding.username.helperError', 'Could not check availability, try again'),
          className: 'text-error',
        };
      default:
        return {
          text: t('onboarding.username.helperDefault', 'Shown as @{{name}}', {
            name: trimmed || t('onboarding.username.placeholderName', 'username'),
          }),
          className: 'text-black/50',
        };
    }
  })();

  const borderColor =
    status === 'available'
      ? 'border-success'
      : status === 'taken' || status === 'blocked' || status === 'error'
        ? 'border-error'
        : 'border-black';

  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-background px-6 py-10">
      <div className="w-full max-w-md flex flex-col items-center text-center gap-5">
        <div className="relative w-28 h-28">
          <Image src="/vaquita/vaquita_isotipo.svg" alt="Vaquita" fill sizes="112px" className="object-contain" priority />
        </div>

        <h1 className="text-2xl font-bold text-black">
          {t('onboarding.username.title', 'Choose your username')}
        </h1>
        <p className="text-base text-black/70 max-w-sm">
          {t(
            'onboarding.username.subtitle',
            'This is the name other savers will see. You can change it later in your profile.'
          )}
        </p>

        <div className="w-full text-left mt-2">
          <label className="text-black font-normal text-sm block mb-1">
            {t('onboarding.username.label', 'Username')}
          </label>
          <div className="relative">
            <input
              type="text"
              placeholder={t('onboarding.username.inputPlaceholder', '@username')}
              value={nickname}
              // Only URL-safe lowercase survives typing: a-z and 0-9. Pasting
              // "@juan" leaves "juan"; the API re-validates on save anyway.
              onChange={(e) => {
                // A new name is a new save: whatever was held for the old one is dropped.
                heldName.current = null;
                setFailure(null);
                setNickname(sanitizeNewNickname(e.target.value));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSubmit();
              }}
              maxLength={NICKNAME_NEW_MAX_LENGTH}
              autoFocus
              className={`w-full bg-white border ${borderColor} border-b-2 h-14 pl-3 pr-12 text-black font-medium rounded-sm outline-none transition-colors`}
            />
            {/* Indicador de disponibilidad */}
            <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center justify-center">
              {status === 'checking' && (
                <div className="w-5 h-5 border-2 border-black/30 border-t-black rounded-full animate-spin" />
              )}
              {status === 'available' && (
                <span className="flex items-center justify-center w-6 h-6 rounded-full bg-success text-white">
                  <FiCheck className="w-4 h-4" strokeWidth={3} />
                </span>
              )}
              {(status === 'taken' || status === 'blocked' || status === 'error') && (
                <span className="flex items-center justify-center w-6 h-6 rounded-full bg-error text-white">
                  <FiX className="w-4 h-4" strokeWidth={3} />
                </span>
              )}
            </div>
          </div>
          <p className={`text-xs pl-2 mt-1 ${helper.className}`}>{helper.text}</p>
          {walletPreparing ? (
            <p className="text-xs pl-2 mt-2 text-black/70">
              {t(
                'onboarding.username.walletPreparing',
                'Your wallet is still being created. You can pick a vaquitag now; we save it as soon as the account is ready.',
              )}
            </p>
          ) : null}
        </div>

        {failure ? (
          <Notice tone="warn" className="w-full text-left">
            <p>
              {failure === 'recovery'
                ? t(
                    'onboarding.username.holdRecovery',
                    'Your vaquitag is not saved yet. Protect your wallet first and we save it right after.',
                  )
                : failure === 'declined'
                  ? t(
                      'onboarding.username.saveDeclined',
                      'Your vaquitag is not saved yet because the sign-in was not confirmed. Try again and confirm it.',
                    )
                  : t(
                      'onboarding.username.saveUnavailable',
                      'We could not save your vaquitag yet because your wallet is not ready. Nothing was lost. Try again in a moment.',
                    )}
            </p>
          </Notice>
        ) : null}

        <Button
          type="primary"
          wFull
          onPress={handleSubmit}
          isDisabled={saving || (!canSave && !failure)}
          isLoading={saving}
          className="mt-2"
        >
          {failure === 'recovery'
            ? t('onboarding.username.protectWallet', 'Protect your wallet')
            : retrying
              ? t('onboarding.username.tryAgain', 'Try again')
              : t('common.continue')}
        </Button>
      </div>
    </div>
  );
}
