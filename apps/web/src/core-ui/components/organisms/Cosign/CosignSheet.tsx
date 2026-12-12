'use client';

import type { CosignRequest, PollarLanguage } from '@pollar/core';
import { usePollar } from '@pollar/react';
import { Spinner, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { IconType } from 'react-icons';
import { FiCheckCircle, FiFileText, FiRepeat, FiSend, FiShield, FiSmartphone } from 'react-icons/fi';
import { walletErrorText as errorText } from '../../../helpers/walletErrorText';
import { useNowEverySecond } from '../../../hooks/useNowEverySecond';
import { openWalletRecovery, useCosignStore, useWalletRecoveryStore, withAssetWanted } from '../../../stores';
import { AppModal, useModalPresence } from '../../molecules/AppModal';
import { ModalMessage } from '../../molecules/ModalMessage';
import { Notice } from '../../molecules/Notice';
import { PressableButton } from '../../molecules/PressableButton';
import {
  approvalVerdict,
  changeTrustAssetCode,
  confirmEffect,
  trustlineEstablished,
} from './cosignApproval';
import { batchTrustAssets, setupBatch, visibleRequests } from './cosignSetup';

const POLLAR_LANGUAGES: PollarLanguage[] = ['en', 'es', 'pt'];

/** Which verdict wins when several requests are approved in a row. */
const VERDICT_RANK = { confirmed: 0, pending: 1, 'verify-effect': 2, failed: 3 } as const;

interface CosignSheetProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Vaquita's version of the SDK's cosign modal (`modals.cosign: false` on
 * `PollarProvider`). A co-signed wallet signs nothing without this device's
 * vote; the signatures the app asks for are voted by the SDK itself, so what
 * reaches this sheet is the odd request: an account on another chain so a
 * deposit can land, an asset to enable, a step of a ramp order. Each one is
 * said in the user's terms (what it is for, that it moves no funds), with no
 * chain names or payloads, and one Approve.
 * The request is verified on this device before Approve turns on, and the
 * SDK verifies it again when voting.
 */
export function CosignSheet({ open, onClose }: CosignSheetProps) {
  // Mounted while visible (through the exit animation) and dropped after, so
  // every opening starts from the current request with nothing left over.
  const present = useModalPresence(open);
  if (!present) return null;
  return <CosignScreen open={open} onClose={onClose} />;
}

function CosignScreen({ open, onClose }: CosignSheetProps) {
  const { t, i18n } = useTranslation();
  const language = POLLAR_LANGUAGES.find((l) => i18n.language.startsWith(l)) ?? 'en';
  const { getClient, cosign, wallet, setTrustline } = usePollar();
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Approved, but the effect (an asset enabled in the wallet) was not seen on
  // the network. The request may already be gone from the pending list, so this
  // is kept here and the sheet stays open on it, with a way to try again.
  const [unconfirmed, setUnconfirmed] = useState<{ code: string } | null>(null);
  const [checking, setChecking] = useState(false);
  // Keeps the host from closing this sheet under the check or its result.
  const setHolding = useCosignStore((s) => s.setHolding);
  useEffect(() => {
    setHolding(checking || unconfirmed !== null);
    return () => setHolding(false);
  }, [checking, unconfirmed, setHolding]);
  // A dismissed warning must not greet the next request.
  useEffect(() => {
    if (!open) setUnconfirmed(null);
  }, [open]);

  // Not the assets only one flow needs (ARS): those are enabled by that flow, on demand.
  const wantedAssets = useCosignStore((s) => s.wantedAssets);
  const pending = visibleRequests(cosign.pending, wantedAssets);
  const current = pending[0] ?? null;
  // Wallet setup (the account, the assets it accepts) is approved in one step.
  const batch = current ? setupBatch(pending) : [];
  const group = batch.length > 1 ? batch : current ? [current] : [];
  const groupKey = group.map((r) => r.id).join(',');

  // The wallet as this device reads it: a device that is not one of its
  // credentials cannot vote, and a wallet that is not the promised quorum must
  // not be voted on. Read fresh on every opening.
  const quorum = useQuery({
    queryKey: ['cosign-quorum', wallet?.address ?? ''],
    queryFn: () => getClient().cosign.inspectQuorum(),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const deviceNotLinked = quorum.data?.ok === false && quorum.data.code === 'DEVICE_NOT_ENROLLED';
  const markDeviceNotEnrolled = useWalletRecoveryStore((s) => s.markDeviceNotEnrolled);
  const markDeviceEnrolled = useWalletRecoveryStore((s) => s.markDeviceEnrolled);
  useEffect(() => {
    if (deviceNotLinked) markDeviceNotEnrolled();
    else if (quorum.data?.ok === true) markDeviceEnrolled();
  }, [deviceNotLinked, quorum.data, markDeviceNotEnrolled, markDeviceEnrolled]);
  const quorumFailure = quorum.data?.ok === false && !deviceNotLinked ? quorum.data.reason : null;

  // Verified per request, never reused for another one.
  const verification = useQuery({
    queryKey: ['cosign-verify', groupKey],
    queryFn: async () => {
      let last: Awaited<ReturnType<ReturnType<typeof getClient>['cosign']['verify']>> | null = null;
      for (const request of group) {
        last = await getClient().cosign.verify(request);
        if (!last.ok) return last;
      }
      return last!;
    },
    enabled: current !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const verified = verification.data?.ok === true && !quorumFailure && !deviceNotLinked;
  const verifyFailure = quorumFailure ?? (verification.data?.ok === false ? verification.data.reason : null);

  const now = useNowEverySecond(current !== null);
  const msLeft = current ? Date.parse(current.expiresAt) - now : 0;
  const expired = current !== null && msLeft <= 0;
  const timeLeft = (() => {
    const h = Math.floor(msLeft / 3_600_000);
    const m = Math.max(1, Math.floor((msLeft % 3_600_000) / 60_000));
    return h > 0 ? t('cosign.hoursMinutes', '{{h}} h {{m}} min', { h, m }) : t('cosign.minutes', '{{m}} min', { m });
  })();

  /** Nothing left to vote on: close. Something still pending: it shows next. */
  const closeIfDone = async () => {
    const left = await getClient()
      .cosign.pending()
      .catch(() => null);
    if (left && visibleRequests(left, useCosignStore.getState().wantedAssets).length === 0) onClose();
  };

  /** Is the asset's trustline on the wallet now? Reads the wallet's assets again each time. */
  const trustlineLanded = (code: string) => async () => {
    const client = getClient();
    await client.refreshAssets();
    const state = client.getEnabledAssetsState();
    if (state.step !== 'loaded') return false;
    // Only an asset the list actually reports on can be called missing: for
    // one it does not carry (or carries without the flag) there is nothing to
    // read, and a warning on every such approval would be a false alarm.
    const record = state.data.assets.find((a) => a.code.toUpperCase() === code.toUpperCase());
    if (!record || record.trustlineEstablished === undefined) return true;
    return trustlineEstablished(state.data.assets, code);
  };

  /** Close on a confirmed effect; otherwise stay open on the error with a retry. */
  const verifyTrustline = async (code: string) => {
    setChecking(true);
    try {
      if (await confirmEffect(trustlineLanded(code))) {
        setUnconfirmed(null);
        toast.success(t('cosign.approved', 'Approved'));
        await closeIfDone();
      } else {
        setUnconfirmed({ code });
      }
    } finally {
      setChecking(false);
    }
  };

  const approve = async (request: CosignRequest) => {
    setBusy('approve');
    setError(null);
    setUnconfirmed(null);
    try {
      const client = getClient();
      // One request, or the whole wallet setup in a row. Stops at the first
      // one that does not go through, so nothing is half hidden.
      const toApprove = group.length > 0 ? group : [request];
      let verdict: ReturnType<typeof approvalVerdict> = 'confirmed';
      for (const item of toApprove) {
        const resolved = await client.cosign.settle(await client.cosign.approve(item));
        const itemVerdict = approvalVerdict(resolved);
        if (itemVerdict === 'failed') {
          setError(
            t('cosign.failed', 'It could not be completed. Nothing was lost. Try again.'),
          );
          console.warn('[cosign] approval failed', resolved.status, resolved.failureReason, resolved.submit?.message);
          return;
        }
        if (VERDICT_RANK[itemVerdict] > VERDICT_RANK[verdict]) verdict = itemVerdict;
      }
      if (verdict === 'verify-effect') {
        const codes = toApprove.length > 1 ? batchTrustAssets(toApprove) : [changeTrustAssetCode(request.details)];
        for (const code of codes) {
          setChecking(true);
          try {
            if (!(await confirmEffect(trustlineLanded(code)))) {
              setUnconfirmed({ code });
              return;
            }
          } finally {
            setChecking(false);
          }
        }
        setUnconfirmed(null);
        toast.success(t('cosign.approved', 'Approved'));
        await closeIfDone();
      } else {
        if (verdict === 'confirmed') toast.success(t('cosign.approved', 'Approved'));
        else toast.success(t('cosign.approvedPending', 'Approved. It finishes processing in a few seconds.'));
        await closeIfDone();
      }
    } catch (err) {
      setError(errorText(err, language, t));
    } finally {
      setBusy(null);
    }
  };

  /**
   * Try again after an approval that did not show up on the network: look once
   * more (it may only have been slow), and if the asset is still missing, ask
   * the SDK to enable it again; it votes on its own request.
   */
  const retryEnable = async (code: string) => {
    setBusy('approve');
    setError(null);
    try {
      const client = getClient();
      if (!(await trustlineLanded(code)().catch(() => false))) {
        const state = client.getEnabledAssetsState();
        const issuer =
          state.step === 'loaded' ? state.data.assets.find((a) => a.code.toUpperCase() === code.toUpperCase())?.issuer : undefined;
        if (issuer) {
          const outcome = await withAssetWanted(code, () => setTrustline({ code, issuer }));
          if (outcome.status === 'error') throw new Error(outcome.details ?? 'trustline failed');
        }
      }
      await verifyTrustline(code);
    } catch (err) {
      setError(errorText(err, language, t));
    } finally {
      setBusy(null);
    }
  };

  const reject = async (request: CosignRequest) => {
    setBusy('reject');
    setError(null);
    try {
      await getClient().cosign.reject(request);
      toast.success(t('cosign.rejected', 'Rejected. Nothing was signed.'));
      await closeIfDone();
    } catch (err) {
      setError(errorText(err, language, t));
    } finally {
      setBusy(null);
    }
  };

  /** What the request is for, in the user's terms. */
  const describe = (request: CosignRequest): { icon: IconType; title: string; body: string } => {
    const details = request.details ?? {};
    // Several setup steps approved in one: one plain sentence for all of them.
    if (batch.length > 1)
      return {
        icon: FiSmartphone,
        title: t('cosign.account.title', 'Get your wallet ready'),
        body: t(
          'cosign.account.body',
          'Your wallet will be able to receive digital dollars. It happens once and moves no funds.',
        ),
      };
    if (request.kind === 'ACCOUNT' || request.intent === 'account_create' || request.intent === 'add_accounts')
      return {
        icon: FiSmartphone,
        title: t('cosign.account.title', 'Get your wallet ready'),
        body: t(
          'cosign.account.body',
          'Your wallet will be able to receive digital dollars. It happens once and moves no funds.',
        ),
      };
    if (request.kind === 'SEP10' || request.kind === 'SEP53' || request.kind === 'MESSAGE' || request.kind === 'AUTH_ENTRY')
      return {
        icon: FiShield,
        title: t('cosign.identity.title', 'Confirm it is you'),
        body: t('cosign.identity.body', 'A signature that proves this wallet is yours. It moves no funds.'),
      };
    const flow = details.flow;
    const flowKind = flow && typeof flow === 'object' && 'kind' in flow && typeof flow.kind === 'string' ? flow.kind : null;
    switch (request.operation) {
      case 'change_trust': {
        const asset = changeTrustAssetCode(details);
        return {
          icon: FiCheckCircle,
          title: t('cosign.trust.title', 'Enable {{asset}} in your wallet', { asset }),
          body:
            asset.toUpperCase() === 'USDC'
              ? t(
                  'cosign.trust.usdcBody',
                  'Your wallet will be able to receive digital dollars. It happens once and moves no funds.',
                )
              : asset.toUpperCase() === 'ARS'
                ? t(
                    'cosign.trust.arsBody',
                    'Your wallet will be able to receive Argentine pesos from your bank. It happens once and moves no funds.',
                  )
                : t('cosign.trust.body', 'Your wallet will be able to receive {{asset}}. It happens once and moves no funds.', {
                    asset,
                  }),
        };
      }
      case 'payment':
      case 'transfer':
        return {
          icon: FiSend,
          title: t('cosign.send.title', 'Confirm this transfer'),
          body: t('cosign.send.body', 'Money leaves your wallet once you approve.'),
        };
      case 'path_payment_strict_send':
        return {
          icon: FiRepeat,
          title: t('cosign.swap.title', 'Confirm this exchange'),
          body: t('cosign.swap.body', 'One asset in your wallet becomes another once you approve.'),
        };
      case 'ramp_payment':
        // A step of a deposit or withdrawal in flight. What it is for depends on
        // where the money goes (`details.flow.kind`); the server's summary is
        // English and technical, so it is never shown.
        if (flowKind === 'bridge')
          return {
            icon: FiSend,
            title: t('cosign.rampBridge.title', 'Finish your deposit'),
            body: t(
              'cosign.rampBridge.body',
              'Your money is already USDC. One approval moves it into your Vaquita wallet. It costs you nothing.',
            ),
          };
        if (flowKind === 'approve')
          return {
            icon: FiCheckCircle,
            title: t('cosign.rampApprove.title', 'Allow your deposit to move'),
            body: t(
              'cosign.rampApprove.body',
              'A permission so your deposit can reach your wallet. It moves no funds by itself.',
            ),
          };
        if (flowKind === 'swap')
          return {
            icon: FiRepeat,
            title: t('cosign.rampSwap.title', 'Convert to USDC'),
            body: t('cosign.rampSwap.body', 'What you received becomes USDC inside your wallet.'),
          };
        if (flowKind === 'payment')
          return {
            icon: FiSend,
            title: t('cosign.rampPayment.title', 'Send to the payment provider'),
            body: t('cosign.rampPayment.body', 'The USDC of your withdrawal goes to the provider, who pays your bank.'),
          };
        return {
          icon: FiSend,
          title: t('cosign.rampStep.title', 'Continue your operation'),
          body: t('cosign.rampStep.body', 'A step of your deposit or withdrawal needs your approval to go on.'),
        };
      case 'cctp_burn':
        return {
          icon: FiRepeat,
          title: t('cosign.moveUsdc.title', 'Move your USDC'),
          body: t('cosign.moveUsdc.body', 'Your USDC moves to another network once you approve.'),
        };
      default:
        return {
          icon: FiFileText,
          title: t('cosign.generic.title', 'Confirm this operation'),
          body: t('cosign.generic.body', 'Your wallet signs it only once you approve from this device.'),
        };
    }
  };

  const described = current ? describe(current) : null;
  const canVote = current !== null && !expired && !deviceNotLinked && busy === null;

  const footer = unconfirmed ? (
    <div className="flex w-full gap-2">
      <PressableButton variant="white" size="md" fullWidth onClick={onClose} disabled={busy !== null}>
        {t('common.close', 'Close')}
      </PressableButton>
      <PressableButton variant="primary" size="md" fullWidth onClick={() => void retryEnable(unconfirmed.code)} disabled={busy !== null}>
        {busy === 'approve' ? <Spinner size="sm" color="current" /> : t('cosign.retry', 'Try again')}
      </PressableButton>
    </div>
  ) : (
    current && described ? (
      deviceNotLinked ? (
        <PressableButton
          variant="primary"
          size="md"
          fullWidth
          onClick={() => {
            onClose();
            openWalletRecovery();
          }}
        >
          {t('cosign.linkDevice', 'Link this device')}
        </PressableButton>
      ) : expired ? (
        <PressableButton variant="white" size="md" fullWidth onClick={onClose}>
          {t('common.close', 'Close')}
        </PressableButton>
      ) : (
        <div className="flex w-full gap-2">
          <PressableButton variant="white" size="md" fullWidth onClick={() => void reject(current)} disabled={!canVote}>
            {busy === 'reject' ? <Spinner size="sm" color="current" /> : t('cosign.reject', 'Reject')}
          </PressableButton>
          <PressableButton
            variant="primary"
            size="md"
            fullWidth
            onClick={() => void approve(current)}
            disabled={!canVote || !verified}
          >
            {busy === 'approve' ? <Spinner size="sm" color="current" /> : t('cosign.approve', 'Approve')}
          </PressableButton>
        </div>
      )
    ) : (
      <PressableButton variant="white" size="md" fullWidth onClick={onClose}>
        {t('common.close', 'Close')}
      </PressableButton>
    )
  );

  return (
    <AppModal
      open={open}
      onOpenChange={onClose}
      title={t('cosign.title', 'Confirm on this device')}
      size="md"
      isDismissable={busy === null}
      hideClose={busy !== null}
      bodyClassName="flex flex-col gap-3"
      footer={footer}
    >
      {unconfirmed ? (
        <>
          <Notice tone="warn">
            {unconfirmed.code
              ? t('cosign.notConfirmed', 'Approved, but {{asset}} is not enabled in your wallet yet. Nothing was lost. Try again.', {
                  asset: unconfirmed.code,
                })
              : t('cosign.notConfirmedGeneric', 'Approved, but the network has not confirmed it. Nothing was lost. Try again.')}
          </Notice>
          {error && <p className="text-center text-xs font-medium text-red-600">{error}</p>}
        </>
      ) : checking ? (
        <p className="flex items-center justify-center gap-1.5 py-6 text-sm text-gray-500">
          <Spinner size="sm" color="current" />
          {t('cosign.confirming', 'Checking that it reached the network…')}
        </p>
      ) : current && described ? (
        <>
          <ModalMessage icon={described.icon} title={described.title} body={described.body} className="py-3">
            {pending.length > 1 && batch.length <= 1 && (
              <p className="text-xs text-gray-500">
                {t('cosign.oneOf', '{{index}} of {{count}}', { index: 1, count: pending.length })}
              </p>
            )}
          </ModalMessage>

          {deviceNotLinked ? (
            <Notice tone="warn">
              {t(
                'cosign.deviceNotLinked',
                'This device is not part of your wallet yet, so it cannot approve. Add it from a device that is, with your passkey or your email.',
              )}
            </Notice>
          ) : expired ? (
            <Notice tone="warn">{t('cosign.expired', 'This request expired. Start the operation again.')}</Notice>
          ) : verifyFailure ? (
            <Notice tone="warn">
              {t('cosign.notVerified', 'This device could not verify the request, so it will not be approved.')}
            </Notice>
          ) : verified ? (
            <p className="flex items-center justify-center gap-1.5 text-xs text-[#3F9102]">
              <FiCheckCircle className="h-3.5 w-3.5 shrink-0" />
              {t('cosign.verified', 'Checked on this device. This is exactly what gets signed.')}
            </p>
          ) : (
            <p className="flex items-center justify-center gap-1.5 text-xs text-gray-500">
              <Spinner size="sm" color="current" />
              {t('cosign.verifying', 'Checking on this device…')}
            </p>
          )}

          {!expired && (
            <p className="text-center text-xs text-gray-500">
              {t('cosign.timeLeft', 'You have {{time}} to decide.', { time: timeLeft })}
            </p>
          )}

          {error && <p className="text-center text-xs font-medium text-red-600">{error}</p>}
        </>
      ) : (
        <ModalMessage
          icon={FiCheckCircle}
          title={t('cosign.nothingWaiting', 'Nothing waits for your approval')}
          body={t('cosign.nothingWaitingBody', 'Whatever your wallet had to sign is already done.')}
        />
      )}
    </AppModal>
  );
}
