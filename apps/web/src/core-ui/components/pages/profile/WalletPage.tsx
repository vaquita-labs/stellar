'use client';

import { toast } from '@heroui/react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import React, { ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiCheck, FiCopy, FiCreditCard, FiDownload, FiEye, FiSend, FiShield, FiRepeat} from 'react-icons/fi';
import { truncateMiddle } from '../../../helpers';
import { useProfileData } from '../../../hooks';
import { useCardsEnabled } from '../../../hooks/useCardsEnabled';
import { useConfigStore } from '../../../stores';
import type { EvmSource } from '../../../hooks/useBridge';
import { BridgeModal } from '../../organisms/BridgeModal';
import { CardModal } from '../../organisms/CardModal';
import { PageLayout } from '../../molecules';
import { WalletBalanceModal } from './WalletBalanceModal';
import { WalletReceiveModal } from './WalletReceiveModal';
import { WalletSendModal } from './WalletSendModal';

const LogoByType: Record<string, ReactNode> = {
  Stellar: <Image src="/chains/stellar.png" alt="Stellar" width={20} height={20} className="rounded-sm" />,
};

export function WalletPage({ onBack }: { onBack?: () => void } = {}) {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const { walletAddress, network, token } = useConfigStore();
  const { data: profile } = useProfileData();
  const cryptoMode = profile?.cryptoSavvy ?? false;
  // `config.bridge_enabled` apagado: ni el tile ni `?bridge=1` abren el puente.
  const bridgeEnabled = network?.bridgeEnabled !== false;
  const [bridgeOpen, setBridgeOpen] = useState(bridgeEnabled && searchParams.get('bridge') === '1');
  // `?source=polygon-usdt&from=takenos` llega desde el tutorial de Takenos/Wallbit.
  const [bridgeSource, setBridgeSource] = useState<EvmSource>(
    searchParams.get('source') === 'polygon-usdt' ? 'polygon-usdt' : 'base-usdc',
  );
  const fromId = searchParams.get('from');
  const [bridgeOrigin, setBridgeOrigin] = useState(() => {
    const platform = fromId ? network?.depositPlatforms.find((p) => p.id === fromId) : undefined;
    return platform ? { id: platform.id, name: platform.name } : null;
  });
  const [balanceOpen, setBalanceOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const cardsEnabled = useCardsEnabled();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!walletAddress) return;
    try {
      await navigator.clipboard.writeText(walletAddress);
      setCopied(true);
      toast.success(t('wallet.page.addressCopied'));
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      toast.danger(t('wallet.page.copyError'), { description: (e as { message?: string })?.message ?? '' });
    }
  };

  const networkLogo = network?.type ? LogoByType[network.type] : null;

  return (
    <PageLayout
      title={t('wallet.page.title')}
      backHref={onBack ? undefined : '/profile/settings'}
      onBack={onBack}
    >
      <section className="rounded-lg border border-black border-b-2 bg-white p-4 sm:p-6 flex flex-col gap-4">
          <div className="flex items-center gap-2">
            {networkLogo}
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-600">
              {network?.networkName ?? t('wallet.page.network')}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-xs text-gray-500 mb-1">{t('wallet.page.address')}</p>
              <p className="text-sm font-mono text-black truncate">
                {walletAddress ? truncateMiddle(walletAddress, 12, 8) : '—'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                disabled={!walletAddress}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-black border-b-2 bg-[#DDF4FF] text-black text-sm font-semibold hover:bg-[#c4ecff] transition disabled:opacity-50"
              >
                {copied ? <FiCheck className="w-4 h-4" /> : <FiCopy className="w-4 h-4" />}
                {copied ? t('wallet.page.copied') : t('wallet.page.copy')}
              </button>
              <button
                type="button"
                onClick={() => setBalanceOpen(true)}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-black border-b-2 bg-white text-black text-sm font-semibold hover:bg-[#F5FBFF] transition"
              >
                <FiEye className="w-4 h-4" />
                {t('wallet.page.balance')}
              </button>
            </div>
          </div>
        </section>

        {cryptoMode && (
        <section className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setReceiveOpen(true)}
            className="relative w-full flex flex-col items-center justify-center gap-2 rounded-lg border border-black border-b-2 bg-white px-3 py-6 text-black hover:bg-[#F5FBFF] transition"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#DDF4FF] border border-[#84D8FF]">
              <FiDownload className="w-6 h-6" />
            </span>
            <span className="text-sm font-semibold">{t('wallet.page.receive')}</span>
            <span className="text-xs text-gray-500">{t('wallet.page.getAssets')}</span>
          </button>
          <button
            type="button"
            onClick={() => setSendOpen(true)}
            className="relative w-full flex flex-col items-center justify-center gap-2 rounded-lg border border-black border-b-2 bg-white px-3 py-6 text-black hover:bg-[#F5FBFF] transition"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#DDF4FF] border border-[#84D8FF]">
              <FiSend className="w-6 h-6" />
            </span>
            <span className="text-sm font-semibold">{t('wallet.page.send')}</span>
            <span className="text-xs text-gray-500">{t('wallet.page.transferAssets')}</span>
          </button>
          {bridgeEnabled && (
          <button
            type="button"
            onClick={() => {
              setBridgeSource('base-usdc');
              setBridgeOrigin(null);
              setBridgeOpen(true);
            }}
            className="relative col-span-2 w-full flex flex-col items-center justify-center gap-2 rounded-lg border border-black border-b-2 bg-white px-3 py-6 text-black hover:bg-[#F5FBFF] transition"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#EAFBEA] border border-[#018222]">
              <FiRepeat className="w-6 h-6" />
            </span>
            <span className="text-sm font-semibold">{t('wallet.bridge.title', 'Bridge USDC')}</span>
            <span className="text-xs text-gray-500">{t('wallet.bridge.subtitle', 'Move USDC between Base and Stellar')}</span>
          </button>
          )}
        </section>
        )}

        {cardsEnabled && (
          <button
            type="button"
            onClick={() => setCardOpen(true)}
            className="w-full flex items-center gap-3 rounded-lg border border-black border-b-2 bg-white px-4 py-4 text-left text-black hover:bg-[#F5FBFF] transition"
          >
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#FFF7E6] border border-primary">
              <FiCreditCard className="w-6 h-6" />
            </span>
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{t('wallet.page.card')}</span>
              <span className="text-xs text-gray-500">{t('wallet.page.cardSubtitle')}</span>
            </span>
          </button>
        )}

        <section className="rounded-lg border border-black border-b-2 bg-white p-4 sm:p-5 flex items-start gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-[#FFF7E6] border border-primary text-black shrink-0">
            <FiShield />
          </span>
          <div className="text-sm">
            <p className="font-semibold text-black">{t('wallet.page.selfCustodyTitle')}</p>
            <p className="text-gray-600 mt-0.5">
              {/* The "on-chain transfers soon" sentence was false in both states (Send/Bridge exist, just
                  gated behind crypto mode), so it is gone; with crypto mode off a hint says where to turn it on. */}
              {t('wallet.page.selfCustodyDescriptionSend')}
            </p>
            {!cryptoMode && (
              <p className="text-gray-600 mt-2">
                {t('wallet.page.cryptoHint', { option: t('profile.preferences.iKnowCrypto') })}{' '}
                <Link href="/profile/preferences" className="font-semibold text-black underline">
                  {t('wallet.page.cryptoHintCta')}
                </Link>
              </p>
            )}
          </div>
        </section>
        <BridgeModal
          open={bridgeOpen}
          onOpenChange={() => setBridgeOpen(false)}
          stellarWallet={walletAddress}
          source={bridgeSource}
          origin={bridgeOrigin}
        />
        <WalletBalanceModal open={balanceOpen} onOpenChange={() => setBalanceOpen(false)} />
        <WalletReceiveModal
          open={receiveOpen}
          onOpenChange={() => setReceiveOpen(false)}
          address={walletAddress ?? ''}
        />
        <WalletSendModal
          open={sendOpen}
          onOpenChange={() => setSendOpen(false)}
          address={walletAddress ?? ''}
          token={token}
        />
        <CardModal open={cardOpen} onOpenChange={() => setCardOpen(false)} />
    </PageLayout>
  );
}
