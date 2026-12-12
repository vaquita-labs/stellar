'use client';

import { useRampCountries } from '@/networks/pollar/rampCountries';
import { isStellarNetwork } from '@/networks/stellar';
import { isTxPendingError } from '@/networks/stellar/pollarError';
import { recordWalletTransferInBackground } from '@/networks/pollar/walletTransfersApi';
import { awaitUsdcCredit, readUsdcBalance, resolveMemo, sponsoredUsdcPayment } from '@/networks/stellar/blendDirect';
import { formatBaseUnits } from '@/networks/stellar/vaultQueries';
import { payableAmount } from '@/networks/stellar/withdrawAmounts';
import { passiveWithdraw } from '@/networks/stellar/vaultDirect';
import type { PendingWithdrawPayment } from '@/networks/stellar/withdrawError';
import { WithdrawPaymentError } from '@/networks/stellar/withdrawError';
import { PassiveMigrationSheet } from './PassiveMigrationSheet';
import { usePollar } from '@pollar/react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiArrowDownLeft, FiArrowUpRight } from 'react-icons/fi';
import { useAnalytics, useInvalidateAfterMoneyMove, useIsPoolPaused, useOpenDepositIntent } from '../../hooks';
import { useMapStore, useConfigStore, useAwaitingFundsStore } from '../../stores';
import { useModalPresence } from '../molecules/AppModal';
import { type CountryCode, CountryPickerModal, DepositMethodModal, DepositModal } from './DepositModal';
import { ReceiveModal } from './DepositModal/ReceiveModal';
import { bridgeHref, OtherAppDepositModal, PendingPlatformDepositCard } from './OtherAppDeposit';
import type { DepositPlatformDTO } from '../../types';
import { WalletSendModal } from '../pages/profile/WalletSendModal';
import { ReceiveFiatModal } from './FiatModals/ReceiveFiatModal';
import { PollarBuyModal } from './FiatModals/PollarBuyModal';
import { PollarSellModal } from './FiatModals/PollarSellModal';
import { SendFiatModal } from './FiatModals/SendFiatModal';
import { WithdrawModal } from './WithdrawModal';
import { PressableButton } from '../molecules/PressableButton';
import { HOME_TOUR_ANCHOR_ACTIONS } from './Tutorial/homeTourConfig';

/** Every country in the picker but Argentina, which is Anclap's. */
const POLLAR_COUNTRIES: CountryCode[] = ['BR', 'BO', 'MX', 'CO', 'PE'];

/**
 * `inline`: the two buttons sit in the page's flow where the caller puts them
 * (the dashboard, under the balance) instead of floating over the bottom of
 * the map. Everything else, the modals and the pending-platform card, is the
 * same.
 */
export function DepositPanel({ inline = false }: { inline?: boolean } = {}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isMethodOpen, setIsMethodOpen] = useState(false);
  // El picker de país lo comparten depósito (on-ramp) y retiro (off-ramp): el
  // flujo activo decide a qué modal se sigue y a cuál vuelve el back.
  const [countryFlow, setCountryFlow] = useState<'deposit' | 'withdraw' | null>(null);
  const [isReceiveFiatOpen, setIsReceiveFiatOpen] = useState(false);
  const isReceiveFiatMounted = useModalPresence(isReceiveFiatOpen);
  const [isWithdrawOpen, setIsWithdrawOpen] = useState(false);
  const isWithdrawMounted = useModalPresence(isWithdrawOpen);
  const [isSendFiatOpen, setIsSendFiatOpen] = useState(false);
  const isSendFiatMounted = useModalPresence(isSendFiatOpen);
  // The country lives apart from open/closed so it survives the exit animation.
  const [buyCountry, setBuyCountry] = useState<CountryCode>('BO');
  const [isPollarBuyOpen, setIsPollarBuyOpen] = useState(false);
  const isPollarBuyMounted = useModalPresence(isPollarBuyOpen);
  // The country lives apart from open/closed so it survives the exit animation.
  const [sellCountry, setSellCountry] = useState<CountryCode>('BO');
  const [isPollarSellOpen, setIsPollarSellOpen] = useState(false);
  const isPollarSellMounted = useModalPresence(isPollarSellOpen);
  // Which countries Pollar routes is the provider's call, not a build flag. The
  // lists are fetched only once the user opens a fiat door —not on every home—
  // and from the method/withdraw modal, one step before the picker, so they
  // arrive in time and a country does not flash as unavailable.
  const onramp = useRampCountries('ONRAMP', isMethodOpen || countryFlow === 'deposit');
  const offramp = useRampCountries('OFFRAMP', isWithdrawOpen || countryFlow === 'withdraw');
  // Modal nativo de recibir (fondeo del usuario social a su dirección custodial).
  const [isReceiveOpen, setIsReceiveOpen] = useState(false);
  const isReceiveMounted = useModalPresence(isReceiveOpen);
  // "Desde otra app": el selector/tutorial, y la plataforma con la que se abre
  // el recibir. La plataforma va aparte del abierto/cerrado para que no se
  // pierda mientras el sheet corre su animación de salida.
  const [isOtherAppOpen, setIsOtherAppOpen] = useState(false);
  const isOtherAppMounted = useModalPresence(isOtherAppOpen);
  const [otherAppInitial, setOtherAppInitial] = useState<string | null>(null);
  const [receivePlatform, setReceivePlatform] = useState<DepositPlatformDTO | null>(null);
  // La espera que dejó abierta un "Mostrar mi dirección". Respaldada en la base
  // para que la tarjeta siga ahí al volver de la app de origen.
  const { data: openIntent } = useOpenDepositIntent();
  // El pago que dejó pendiente un retiro: el salto 1 sacó la plata del ahorro y
  // el salto 2 no llegó a pagarla, así que queda en la wallet. Sostenerlo acá
  // abre el Send con la transferencia ya cargada, que es la única salida que no
  // vuelve a tocar el ahorro.
  const [unpaidWithdraw, setUnpaidWithdraw] = useState<PendingWithdrawPayment | null>(null);
  const isUnpaidSendMounted = useModalPresence(unpaidWithdraw !== null);
  // Publicamos que el usuario está esperando plata para que el poll de ociosa
  // (`useIdleFunds`, en otro subárbol) sepa cuándo pollear el balance custodial.
  const setAwaitingFunds = useAwaitingFundsStore((s) => s.setAwaitingFunds);
  // Con una espera abierta también: la plata sale de otra app en cualquier
  // momento y la tarjeta del home necesita ver subir el saldo.
  const awaitingFunds = isReceiveOpen || !!openIntent;
  useEffect(() => {
    setAwaitingFunds(awaitingFunds);
    return () => setAwaitingFunds(false);
  }, [awaitingFunds, setAwaitingFunds]);
  const [isDepositing, setIsDepositing] = useState(false);
  const { walletAddress, lockPeriod, network, token } = useConfigStore();
  const { wallet: pollarWallet } = usePollar();
  const invalidateAfterMoneyMove = useInvalidateAfterMoneyMove();
  const { trackUserAction, trackError } = useAnalytics();
  const editMode = useMapStore((store) => store.editMode);
  const isStellar = network?.networkName ? isStellarNetwork(network.networkName) : false;
  const { isPaused } = useIsPoolPaused();
  const disabled = lockPeriod < 0 || (isStellar && isPaused);
  const pendingPlatform = openIntent
    ? ((network?.depositPlatforms ?? []).find((p) => p.id === openIntent.platformId) ?? null)
    : null;

  // Hide Save button when in edit mode
  if (editMode !== null) {
    return null;
  }

  return (
    <div
      style={{ filter: disabled ? 'grayscale(100%)' : 'none' }}
      className={
        inline
          ? 'flex w-full flex-col items-center justify-center gap-2'
          : 'absolute bottom-4 left-0 flex flex-col items-center justify-center w-full gap-1'
      }
    >
      {isStellar && isPaused && (
        <p className="text-sm text-warning font-semibold">{t('deposit.panel.paused', 'Deposits are temporarily paused')}</p>
      )}
      {/* Se esconde mientras el sheet de recibir o el tutorial están arriba: los
          dos muestran lo mismo, y el sheet es el que marca la llegada. */}
      {openIntent && pendingPlatform && !isReceiveOpen && !isOtherAppOpen && (
        <PendingPlatformDepositCard
          intent={openIntent}
          platform={pendingPlatform}
          onShowAddress={() => {
            // Una 'bridge' no tiene "mi dirección": su dirección es la del puente.
            if (pendingPlatform.tier === 'bridge') {
              router.push(bridgeHref(pendingPlatform));
              return;
            }
            setReceivePlatform(pendingPlatform);
            setIsReceiveOpen(true);
          }}
          onShowSteps={() => {
            setOtherAppInitial(pendingPlatform.id);
            setIsOtherAppOpen(true);
          }}
        />
      )}
      <div data-tutorial={HOME_TOUR_ANCHOR_ACTIONS} className={'w-full max-w-xl flex gap-2 ' + (inline ? '' : 'px-1')}>
        <PressableButton
          variant="white"
          size="cta"
          className={inline ? 'flex-1 h-12 py-0' : 'flex-1 h-14 py-0'}
          disabled={disabled}
          onClick={() => {
            if (!walletAddress) {
              trackUserAction('withdraw_attempted_no_wallet');
            } else {
              trackUserAction('withdraw_list_opened', {
                token: token?.symbol || null,
                network: network?.networkName || null,
              });
              setIsWithdrawOpen(true);
            }
          }}
        >
          <span className={'flex items-center gap-2 text-black capitalize font-normal ' + (inline ? 'text-base' : 'text-xl')}>
            <FiArrowUpRight aria-hidden className="h-5 w-5" />
            {t('deposit.withdraw.button', 'Withdraw')}
          </span>
        </PressableButton>
        <PressableButton
          variant="success"
          size="cta"
          // Under the balance, the action that brings money in comes first.
          className={inline ? 'flex-1 h-12 py-0 order-first' : 'flex-1 h-14 py-0'}
          disabled={disabled}
          onClick={() => {
            if (!walletAddress) {
              trackUserAction('deposit_attempted_no_wallet');
            } else {
              trackUserAction('deposit_modal_opened', {
                token: token?.symbol || null,
                lockPeriod,
                network: network?.networkName || null,
              });
              setIsMethodOpen(true);
            }
          }}
        >
          <span className={'flex items-center gap-2 text-black capitalize font-medium ' + (inline ? 'text-base' : 'text-xl')}>
            <FiArrowDownLeft aria-hidden className="h-5 w-5" />
            {isDepositing ? t('deposit.processing', 'Processing...') : t('deposit.panel.deposit', 'Deposit')}
          </span>
        </PressableButton>
      </div>
      <DepositMethodModal
        open={isMethodOpen}
        onOpenChange={() => setIsMethodOpen(false)}
        onContinue={() => {
          setIsMethodOpen(false);
          setIsOpen(true);
        }}
        onOnramp={() => {
          setIsMethodOpen(false);
          setCountryFlow('deposit');
        }}
        onReceive={() => {
          setIsMethodOpen(false);
          setReceivePlatform(null);
          setIsReceiveOpen(true);
        }}
        onOtherApp={() => {
          trackUserAction('deposit_other_app_opened', { network: network?.networkName || null });
          setIsMethodOpen(false);
          setOtherAppInitial(null);
          setIsOtherAppOpen(true);
        }}
      />
      {isOtherAppMounted && (
        <OtherAppDepositModal
          open={isOtherAppOpen}
          initialPlatformId={otherAppInitial}
          onOpenChange={() => setIsOtherAppOpen(false)}
          onBack={() => {
            setIsOtherAppOpen(false);
            setIsMethodOpen(true);
          }}
          onShowAddress={(platform) => {
            trackUserAction('deposit_other_app_address_shown', {
              platform: platform?.id ?? 'other',
              network: network?.networkName || null,
            });
            setIsOtherAppOpen(false);
            setReceivePlatform(platform);
            setIsReceiveOpen(true);
          }}
        />
      )}
      <CountryPickerModal
        open={countryFlow !== null}
        onOpenChange={() => setCountryFlow(null)}
        // Argentina goes through Anclap and is always offered; every other
        // country is Pollar's, offered only when it routes that direction.
        available={['AR', ...POLLAR_COUNTRIES.filter((code) => (countryFlow === 'withdraw' ? offramp : onramp).supports(code))]}
        onBack={() => {
          const flow = countryFlow;
          setCountryFlow(null);
          if (flow === 'withdraw') setIsWithdrawOpen(true);
          else setIsMethodOpen(true);
        }}
        onSelect={(countryCode) => {
          const flow = countryFlow;
          trackUserAction(flow === 'withdraw' ? 'withdraw_offramp_opened' : 'deposit_onramp_opened', {
            country: countryCode,
            network: network?.networkName || null,
          });
          setCountryFlow(null);
          // Every country but Argentina goes through Pollar's ramps, on the chosen
          // country: buying in Vaquita's own sheet, selling through Pollar's widget
          // after taking the amount out of savings.
          if (countryCode !== 'AR') {
            if (flow === 'withdraw') {
              setSellCountry(countryCode);
              setIsPollarSellOpen(true);
            } else {
              setBuyCountry(countryCode);
              setIsPollarBuyOpen(true);
            }
          } else if (flow === 'withdraw') setIsSendFiatOpen(true);
          else setIsReceiveFiatOpen(true);
        }}
      />
      <DepositModal
        open={isOpen}
        onOpenChange={() => setIsOpen(false)}
        isDepositing={isDepositing}
        setIsDepositing={setIsDepositing}
      />
      {isReceiveFiatMounted && (
        <ReceiveFiatModal
          open={isReceiveFiatOpen}
          onOpenChange={() => setIsReceiveFiatOpen(false)}
          onBack={() => {
            setIsReceiveFiatOpen(false);
            setCountryFlow('deposit');
          }}
        />
      )}
      {isWithdrawMounted && (
        <WithdrawModal
          open={isWithdrawOpen}
          onOpenChange={() => setIsWithdrawOpen(false)}
          onOfframp={() => {
            setIsWithdrawOpen(false);
            setCountryFlow('withdraw');
          }}
          onResumePayment={(payment) => {
            setIsWithdrawOpen(false);
            setUnpaidWithdraw(payment);
          }}
          onSubmit={async ({ amount, withdrawAll, wallet, onProgress }) => {
            if (!walletAddress || !token) {
              throw new Error(t('withdraw.error.generic', 'Something went wrong'));
            }

            const amountStr = String(amount);
            // El pool SIEMPRE le paga al firmante, así que lo que decide cuántos
            // saltos hay es a dónde va la plata, no con qué wallet entró: a la
            // propia alcanza con sacarla de Blend; a la de otro hay que sacarla
            // y después pagarle desde la del usuario. Una wallet externa
            // mandándole a un usuario de Vaquita hace los mismos dos saltos que
            // la social — la diferencia es que firma cada uno en su extensión.
            //
            // Se comparan las DOS direcciones propias: el modal arma su destino
            // "tu wallet" con la de Pollar y el salto 1 acredita en la del store.
            // Son la misma cuenta, pero si alguna vez difieren esto tiene que
            // seguir leyéndose como "a mí" — pagarse a uno mismo sería un salto
            // de más, con su firma y su fee.
            const toSelf = wallet.address === walletAddress || wallet.address === pollarWallet?.address;

            // Con un salto 2 por delante hay que medir cuánto llegó de verdad:
            // `withdrawAll` saca la posición ENTERA (sentinel i128), que con los
            // intereses del último bloque no es exactamente el monto tecleado.
            // Pagar el tecleado dejaría polvo, o rebotaría por saldo si llegó de
            // menos. Se lee antes de mover nada para poder restar después.
            const balanceBefore = toSelf ? 0 : await readUsdcBalance(walletAddress, token.decimals);

            // Exactly what the user approved: the vault layer picks the shares
            // whose simulated credit covers it, so nothing extra leaves savings.
            const withdrawStr = amountStr;

            // Salto 1 (o único): Blend → la wallet del usuario. `withdrawAll`
            // saca la posición entera vía el sentinel i128.
            onProgress(toSelf ? 'sending' : 'preparing');
            const { hash } = await passiveWithdraw({
              address: walletAddress,
              amount: withdrawStr,
              decimals: token.decimals,
              withdrawAll,
              // Leaves Vaquita: to the user's own wallet, or on to someone else's.
              flowKind: 'external_out',
            });

            // A partir de acá la plata YA salió de Blend y está en la wallet del
            // usuario. Nada de lo que siga puede deshacer eso, así que la
            // posición se refresca ahora: si el salto 2 falla, las pantallas
            // tienen que mostrar el estado real, no el de antes del retiro.
            void invalidateAfterMoneyMove().catch(() => {});

            if (toSelf) {
              trackUserAction('withdraw_submitted', {
                amount,
                network: network?.networkName || null,
              });
              return;
            }

            // Salto 2: wallet del usuario → destino. PAGO CLÁSICO vía Pollar
            // (`sendPayment`): a diferencia del transfer SAC de Soroban es lo que
            // los EXCHANGES detectan y acreditan, con su MEMO (el que cargó el
            // usuario al guardar la wallet; tipo id/text auto-detectado). El
            // destino debe tener trustline al USDC — el modal lo verifica antes
            // de dejar firmar el salto 1, justamente para no llegar acá y rebotar
            // con la plata ya afuera.

            // Un solo lugar donde se anota que el retiro sacó la plata del ahorro
            // y no llegó a pagarla, sea porque no se pudo leer el crédito o porque
            // el pago rebotó. Es el ÚNICO registro que va a quedar: `ErrorNotice`
            // no muestra el texto crudo a propósito, así que sin esto reconstruir
            // qué pasó obliga a buscar la transacción en la cadena sabiendo a
            // quién se le pagaba.
            //
            // `credited` en null NO es ruido: dice que el crédito ni siquiera se
            // pudo leer, que es un fallo distinto de uno que sí midió y no
            // alcanzó. Con los dos montos, "pidió 1, le acreditaron 0.9999999" es
            // el diagnóstico entero de un pago que rebota por saldo.
            const reportUnpaidLeg = (e: unknown, credited: string | null, sent: string | null) =>
              trackError(e instanceof Error ? e.message : String(e), {
                context: 'withdraw_payment_leg',
                withdrawHash: hash,
                paymentHash: isTxPendingError(e) ? e.hash : null,
                pending: isTxPendingError(e),
                requested: amountStr,
                credited,
                sent,
                destination: wallet.address,
                network: network?.networkName || null,
              });

            // Se espera el crédito antes de armar el pago: el salto 1 confirma en
            // el ledger, pero el RPC puede ir atrás y el pago saldría contra un
            // saldo que todavía no ve.
            //
            // Esa espera va DENTRO de la misma red que cubre el pago. Para cuando
            // corre, el salto 1 ya movió la plata: un error acá deja al usuario
            // exactamente igual que uno del pago —con la plata fuera del ahorro—
            // y soltarlo crudo lo devolvía a una confirmación con el botón vivo,
            // que es el segundo retiro que este flujo no puede hacer.
            let credited: string;
            let toSend: string;
            try {
              const creditedBase = await awaitUsdcCredit(walletAddress, token.decimals, balanceBefore, { hash });
              credited = formatBaseUnits(creditedBase, token.decimals);
              toSend = payableAmount(creditedBase, amountStr, token.decimals, { withdrawAll });
            } catch (e) {
              reportUnpaidLeg(e, null, null);
              throw new WithdrawPaymentError(wallet.label, e, {
                address: wallet.address,
                // Cuánto llegó es justamente lo que no se pudo leer, así que se
                // siembra lo aprobado. El Send relee el saldo al abrir y su MAX
                // corrige la diferencia si la hay.
                amount: amountStr,
                memo: wallet.memo ?? null,
              });
            }

            try {
              onProgress('sending');
              const payment = await sponsoredUsdcPayment({
                to: wallet.address,
                amount: toSend,
                memo: resolveMemo(wallet.memo) ?? undefined,
              });
              // El salto 1 ya dejo su registro de ahorro (`external_out`); este
              // es el del salto 2, que hasta ahora no anotaba nada. Son dos
              // cruces distintos de la misma plata y las metricas los cuentan
              // por separado a proposito. Nunca se espera.
              recordWalletTransferInBackground(walletAddress, {
                amount: toSend,
                destinationAddress: wallet.address,
                transactionHash: payment.hash,
                tokenSymbol: token.symbol,
              });
            } catch (e) {
              reportUnpaidLeg(e, credited, toSend);
              // Un pago que sigue en vuelo NO es un pago que falló: todavía
              // puede confirmar, y ofrecer mandarlo de nuevo es ofrecer pagar
              // dos veces. Viaja tal cual para que la pantalla muestre el estado
              // pendiente en vez del botón que completa el envío.
              if (isTxPendingError(e)) throw e;
              // El salto 1 ya movió la plata: decir "el retiro falló" a secas
              // haría pensar que sigue invertida. `WithdrawPaymentError` dice
              // dónde quedó y trae con qué completarlo, sin volver a tocar el
              // ahorro.
              throw new WithdrawPaymentError(wallet.label, e, {
                address: wallet.address,
                // Lo que EFECTIVAMENTE quedó en la wallet para este pago, no lo
                // tecleado: es lo que el envío puede mandar sin rebotar.
                amount: toSend,
                memo: wallet.memo ?? null,
              });
            }

            // Leg 1 already refreshed the wallet balance, and it did so with the
            // money in transit: the cached figure counts what this payment has
            // since sent out. Nothing looks again — `useIdleFunds` only polls
            // while money is expected IN — so that figure outlives the withdrawal
            // and the idle-funds prompt opens offering to invest what already
            // left, at an amount the chain no longer agrees with.
            //
            // Awaited so the figure is settled before anything can read it. The
            // success screen costs one balance read in exchange.
            try {
              await invalidateAfterMoneyMove();
            } catch {
              // The withdrawal is done and the payment landed. This sits outside
              // the payment's own catch, so letting a balance read fail the flow
              // would send a withdrawal that WORKED back to the confirmation
              // screen — with its Confirm button live over money that already
              // left, which is the second withdrawal this flow cannot make.
            }

            trackUserAction('withdraw_submitted', {
              amount,
              network: network?.networkName || null,
            });
          }}
        />
      )}
      {isUnpaidSendMounted && (
        <WalletSendModal
          open={unpaidWithdraw !== null}
          onOpenChange={() => setUnpaidWithdraw(null)}
          address={walletAddress ?? ''}
          token={token}
          initialDestination={unpaidWithdraw?.address}
          initialAmount={unpaidWithdraw?.amount}
          initialMemo={unpaidWithdraw?.memo}
        />
      )}
      {isPollarBuyMounted && (
        <PollarBuyModal
          open={isPollarBuyOpen}
          country={buyCountry}
          onOpenChange={() => setIsPollarBuyOpen(false)}
          onBack={() => {
            setIsPollarBuyOpen(false);
            setCountryFlow('deposit');
          }}
        />
      )}
      {isPollarSellMounted && (
        <PollarSellModal
          open={isPollarSellOpen}
          country={sellCountry}
          onOpenChange={() => setIsPollarSellOpen(false)}
          onBack={() => {
            setIsPollarSellOpen(false);
            setCountryFlow('withdraw');
          }}
        />
      )}
      {isSendFiatMounted && (
        <SendFiatModal
          open={isSendFiatOpen}
          onOpenChange={() => setIsSendFiatOpen(false)}
          onBack={() => {
            setIsSendFiatOpen(false);
            setCountryFlow('withdraw');
          }}
        />
      )}
      {isReceiveMounted && (
        <ReceiveModal
          open={isReceiveOpen}
          onOpenChange={() => setIsReceiveOpen(false)}
          address={pollarWallet?.address ?? walletAddress ?? ''}
          platform={receivePlatform}
          onBack={
            receivePlatform
              ? () => {
                  setIsReceiveOpen(false);
                  setOtherAppInitial(receivePlatform.id);
                  setIsOtherAppOpen(true);
                }
              : undefined
          }
        />
      )}
      {/* Blocking legacy-Blend migration prompt: self-opens (and self-closes)
          from the live Blend balance when the passive-vault flag is on. Inert
          while dark. */}
      <PassiveMigrationSheet walletAddress={walletAddress} />
    </div>
  );
}
