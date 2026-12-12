'use client';

import { truncateMiddle } from '@/core-ui/helpers/strings';
import {
  AMOUNT_DECIMALS,
  floorAmount,
  formatTokenPrecise,
  formatUsdPrecise,
  MIN_IDLE_USDC,
  MIN_USDC,
  MONEY_INPUT_DECIMALS,
} from '@/core-ui/helpers/numbers';
import { useLivePassiveUsdc, usePassiveLabel, usePassiveMigration, usePositionsChip } from '@/core-ui/hooks';
import { useUsdcTrustline } from '@/core-ui/hooks/useUsdcTrustline';
import { useWalletUsdc } from '@/core-ui/hooks/useWalletUsdc';
import { blendConfigForToken } from '@/networks/stellar/blendDirect';
import { isTxPendingError } from '@/networks/stellar/pollarError';
import { isWithdrawPaymentError } from '@/networks/stellar/withdrawError';
import { Spinner } from '@heroui/react';
import { usePollar } from '@pollar/react';
import { motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BsBank2 } from 'react-icons/bs';
import { FiAtSign, FiCheck, FiChevronRight, FiPlus, FiSearch, FiX } from 'react-icons/fi';
import { HiOutlineSelector } from 'react-icons/hi';
import { IoWalletOutline } from 'react-icons/io5';
import { useProfileData } from '../../../hooks';
import { useNicknamesByAddress } from '../../../hooks/profile/useNicknamesByAddress';
import { SavedWallet, useDeleteSavedWallet, useSavedWallets } from '../../../hooks/useSavedWallets';
import { useConfigStore } from '../../../stores';
import { AmountStep, DESTINATION_ROW, useAmountShake } from '../../molecules/AmountStep';
import { AppModal } from '../../molecules/AppModal';
import { ErrorNotice } from '../../molecules/ErrorNotice';
import { AddNicknameForm } from './AddNicknameForm';
import { AddWalletForm } from './AddWalletForm';
import { WalletRow } from './WalletRow';
import { partitionSavedWallets, showNoWalletsNotice } from './savedWalletLists';
import { WithdrawModalProps, WithdrawProgressStep, WithdrawStep } from './types';
import { PressableButton } from '../../molecules/PressableButton';
import { ProcessingSteps } from '../../molecules/ProcessingSteps';

// Cuántos usuarios guardados entran sin scroll en "Elegir usuario".
const USERNAME_VISIBLE_ROWS = 3;
// Caja de la lista cuando hay más: tres filas (63px c/u + 8px de separación) y
// media más asomando.
const USERNAME_LIST_BOX =
  'h-[240px] overflow-y-auto overflow-x-hidden overscroll-contain pr-1 -mr-1 ' +
  '[scrollbar-width:thin] [scrollbar-color:rgba(0,0,0,0.3)_transparent] ' +
  '[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-black/30 [&::-webkit-scrollbar-thumb]:rounded-full';

/**
 * Flujo de retiro del home. Retira de BLEND (nivel líquido normal), y lo que
 * decide la forma del retiro es A DÓNDE va la plata, no con qué wallet entró:
 *   - A la wallet propia: un salto. El pool le paga al firmante, así que sacarla
 *     de Blend ya la deja donde tiene que estar. Es lo que hace "Wallet" con
 *     login externo, y ahí el destino es fijo, sin selector.
 *   - A la de otro: dos saltos. Primero sale de Blend a la wallet del usuario y
 *     de ahí se le paga al destino, porque el pool no puede pagarle a un tercero.
 *
 * Los dos saltos NO son atómicos: entre uno y otro la plata está en la wallet
 * del que retira. Por eso se verifica antes de firmar nada que el destino pueda
 * recibir el USDC, y si aun así el pago falla el error dice dónde quedó
 * (`WithdrawPaymentError`) en vez de reportar un retiro que no pasó.
 *
 * La rama "Bank" es el off-ramp a fiat, y "Username" nombra al destino por
 * usuario de Vaquita en vez de por dirección. Va para cualquier tipo de login:
 * mandarle a una persona son dos saltos venga de donde venga.
 */
export function WithdrawModal({ open, onOpenChange, onSubmit, onOfframp, onResumePayment }: WithdrawModalProps) {
  const { t } = useTranslation();
  const { walletAddress, token } = useConfigStore();
  const { wallet } = usePollar();
  const { data: profile } = useProfileData();
  const savvy = !!profile?.cryptoSavvy;
  // Withdrawable balance: the vault position when the passive-vault flag is on
  // (funds migrated out of Blend), else the legacy Blend position. The withdraw
  // action itself routes accordingly via passiveWithdraw.
  const { live: primaryLiveUsdc, vaultOn } = useLivePassiveUsdc(walletAddress);
  // USDC sitting in the wallet itself: shown for information only, never part of `available`.
  const walletUsdc = useWalletUsdc();
  const positionsChip = usePositionsChip();
  const passiveLabel = usePassiveLabel();
  // Leftover legacy Blend balance (should be 0 after migration): surfaced with its
  // own withdraw button so a user who still holds Blend can pull it out.
  const { blendBalance, hasBorrow, withdrawToWallet } = usePassiveMigration(walletAddress);
  const showBlendLeftover = vaultOn && blendBalance > 0;
  const [blendBusy, setBlendBusy] = useState(false);
  // Guardamos el error TAL CUAL: `ErrorNotice` lo humaniza, y aplastarlo a
  // `.message` acá descartaría los errores tipados que ese mapeo reconoce.
  const [blendError, setBlendError] = useState<unknown>(null);
  const { data: savedWallets = [], isLoading: walletsLoading } = useSavedWallets();
  const deleteWallet = useDeleteSavedWallet();
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // Login externo (Freighter/xBull) vs custodial/social (Pollar interno).
  const isExternalWallet = wallet?.custody === 'external';
  const ownAddress = wallet?.address ?? walletAddress ?? '';

  const [step, setStep] = useState<WithdrawStep>('method');
  const [amount, setAmount] = useState('');
  const [selectedWalletId, setSelectedWalletId] = useState<string | null>(null);
  // Cuál de las dos listas de destino se está usando. Por abajo es lo mismo —lo
  // guardado siempre es una dirección—, pero decide a qué lista vuelve el
  // selector del paso del monto y dónde termina el back del alta.
  const [destinationKind, setDestinationKind] = useState<'wallet' | 'username'>('wallet');
  // A la lista de usuarios se entra por dos lados —desde "Elegir método", antes
  // de tipear nada, y desde el selector de destino del paso del monto—, así que
  // el back se guarda al entrar en vez de adivinarlo desde el estado.
  const [usernameOrigin, setUsernameOrigin] = useState<WithdrawStep>('method');
  const [usernameQuery, setUsernameQuery] = useState('');
  // Guardamos el error TAL CUAL: `ErrorNotice` lo humaniza, y aplastarlo a
  // `.message` acá descartaría los errores tipados que ese mapeo reconoce.
  const [error, setError] = useState<unknown>(null);
  // Qué se puede ofrecer después de un error lo decide si la plata se movió, no
  // que haya habido error. La mayoría no mueve nada —rechazó la firma, falló el
  // salto 1, el pool está pausado— y ahí reintentar es lo que corresponde. Estos
  // dos no:
  //  - `WithdrawPaymentError`: el salto 1 YA sacó la plata y está en la wallet.
  //    Confirmar de nuevo correría los DOS saltos y sacaría de más.
  //  - pendiente: la transacción salió a la red y todavía puede confirmar, así
  //    que reintentar manda la misma plata dos veces.
  const halfDone = isWithdrawPaymentError(error) ? error : null;
  const txPending = isTxPendingError(error);
  // Se enciende cuando el usuario intenta revisar un monto mayor al disponible:
  // apaga el número, lo hace temblar, escribe el motivo donde estaba el mínimo y
  // bloquea Review. Se apaga al seguir tecleando (o al tocar Available / cambiar
  // de wallet).
  const [overBalance, setOverBalance] = useState(false);
  // Tocó "Available" (retirar todo): dispara el sentinel i128 de blendDirect.
  const [isMax, setIsMax] = useState(false);
  // Salto en curso durante el "processing" (para el progreso animado).
  const [activeStep, setActiveStep] = useState<WithdrawProgressStep | null>(null);
  const { controls: amountControls, shake } = useAmountShake();

  // Saldo retirable = la posición pasiva (líquida, sin lock: vault de DeFindex o
  // Blend según el flag), proyectada en vivo con `useLivePassiveUsdc` (la MISMA
  // fuente que el header, así el saldo de arriba y el "Available" corren juntos y
  // coinciden). Piso a 7 decimales (nunca hacia arriba) para no aparentar plata
  // que no existe.
  const available = floorAmount(primaryLiveUsdc, AMOUNT_DECIMALS);

  const handleBlendWithdraw = async () => {
    setBlendBusy(true);
    setBlendError(null);
    try {
      await withdrawToWallet();
    } catch (e) {
      setBlendError(e ?? new Error(t('withdraw.error.generic', 'Something went wrong')));
    } finally {
      setBlendBusy(false);
    }
  };

  // Wallet propia sintética (login externo): el retiro vuelve al firmante.
  const ownWallet: SavedWallet | null =
    isExternalWallet && ownAddress
      ? {
          id: 'self',
          label: t('withdraw.ownWallet', 'Your wallet'),
          address: ownAddress,
          network: 'stellar',
          memo: null,
          createdTimestamp: 0,
          updatedTimestamp: 0,
        }
      : null;

  // Las dos listas salen de la misma tabla, y lo que las separa es si la
  // DIRECCIÓN es de un usuario de Vaquita — dato real, que se resuelve contra
  // el perfil. Antes se miraba si el label empezaba con `@`, que es lo que el
  // usuario tipeó una vez: la misma dirección guardada como "My wallet" no
  // aparecía nunca entre los usuarios, y volver a agregarla chocaba contra el
  // único de (perfil, dirección, red) con un 409 sin salida.
  //
  // Mientras la resolución no llegó, la dirección no entra en ninguna de las
  // dos listas en lugar de caer en la equivocada; el esqueleto de carga cubre
  // ese rato.
  const savedAddresses = useMemo(() => savedWallets.map((w) => w.address), [savedWallets]);
  const { nicknames, avatars, isLoading: nicknamesLoading } = useNicknamesByAddress(savedAddresses);

  const { usernameWallets, addressWallets } = partitionSavedWallets(savedWallets, nicknames);
  // Con más de `USERNAME_VISIBLE_ROWS` guardados la lista deja de crecer: pasa
  // a una caja de alto fijo con scroll y aparece el buscador. Se busca por el
  // nickname de ahora y también por la dirección, que es lo otro que la fila
  // muestra.
  const usernameListScrolls = usernameWallets.length > USERNAME_VISIBLE_ROWS;
  const usernameNeedle = usernameQuery.trim().replace(/^@/, '').toLowerCase();
  const visibleUsernameWallets =
    usernameListScrolls && usernameNeedle
      ? usernameWallets.filter(
          (w) =>
            (nicknames.get(w.address) ?? '').toLowerCase().includes(usernameNeedle) ||
            w.address.toLowerCase().includes(usernameNeedle),
        )
      : usernameWallets;

  // El nombre que se muestra: el nickname de ahora si la dirección es de un
  // usuario, y si no el label que guardó el usuario (único nombre que va a
  // tener una cuenta de exchange o una wallet propia).
  const labelFor = (w: SavedWallet) => {
    const nickname = nicknames.get(w.address);
    return nickname ? `@${nickname}` : w.label;
  };

  const selectedWallet = savedWallets.find((w) => w.id === selectedWalletId) ?? null;
  // Destino efectivo. Mandarle a un usuario es elegir a OTRO, así que ahí manda
  // lo elegido incluso con wallet externa; el resto del tiempo la externa cobra
  // en la suya (el pool le paga al firmante) y la social elige de su lista.
  const destination = destinationKind === 'username' ? selectedWallet : (ownWallet ?? selectedWallet);

  // ¿El destino es uno mismo? Es lo que decide cuántos saltos hace el retiro:
  // a la propia wallet alcanza con sacar de Blend, a la de otro hay que sacar y
  // después pagarle. No es lo mismo que el tipo de login — una wallet externa
  // mandándole a un usuario también son dos saltos.
  const destinationIsSelf = !!destination && !!ownAddress && destination.address === ownAddress;

  // ¿La cuenta destino puede RECIBIR el USDC? Un pago clásico a una cuenta sin
  // trustline rebota con `op_no_trust`, y para entonces la plata ya salió de
  // Blend: queda en la wallet del que retira, con el retiro marcado como
  // fallido. Por eso se chequea ANTES de firmar nada. Mismo criterio que el
  // Send de la wallet (`WalletSendModal`).
  const destTrustline = useUsdcTrustline(
    destinationIsSelf ? null : (destination?.address ?? null),
    blendConfigForToken(token)?.usdcIssuer,
  );
  const destCannotReceive = destTrustline.data === 'missing' || destTrustline.data === 'unfunded';
  // Si Horizon no contesta no se bloquea: su caída no puede dejar el retiro
  // inservible, y el pago igual rebotaría antes de mover nada del salto 2.
  const destCheckFailed = !!destination && !destinationIsSelf && destTrustline.isError;
  const destChecking = !!destination && !destinationIsSelf && destTrustline.isLoading;

  // Pasos visibles del retiro, según a dónde va la plata y no según el login:
  // a la wallet propia es 1 salto (el pool le paga al firmante), a la de otro
  // son 2 (sacar de Blend → pagarle). Copy humano por default; con
  // `cryptoSavvy` mostramos el detalle on-chain (menciona Blend).
  const progressSteps: { key: WithdrawProgressStep; label: string }[] = destinationIsSelf
    ? [
        {
          key: 'sending',
          label: savvy
            ? t('withdraw.steps.externalSavvy', 'Withdrawing from Blend to your wallet')
            : t('withdraw.steps.sending', 'Sending to your wallet'),
        },
      ]
    : [
        {
          key: 'preparing',
          label: savvy
            ? t('withdraw.steps.blendWithdraw', 'Withdrawing from Blend')
            : t('withdraw.steps.preparing', 'Getting your money ready'),
        },
        { key: 'sending', label: t('withdraw.steps.sending', 'Sending to your wallet') },
      ];

  // Cada apertura arranca limpia.
  useEffect(() => {
    if (open) {
      setStep('method');
      setDestinationKind('wallet');
      setUsernameOrigin('method');
      setUsernameQuery('');
      setAmount('');
      setError(null);
      setOverBalance(false);
      setIsMax(false);
      setActiveStep(null);
    }
  }, [open]);

  // Lo que se eligió bajo un método no vale para otro: volver a "Elegir método"
  // y entrar por uno distinto no puede heredar el destino, el monto ni el error
  // del anterior (Vaquitag → Atrás → Wallet abría el monto con el vaquitag).
  // Se limpia al volver al selector y al elegir método, así cualquier camino
  // que cambie de método arranca limpio. La preselección de abajo vuelve a
  // elegir la primera wallet guardada si el método es Wallet.
  const resetMethodSelection = () => {
    setSelectedWalletId(null);
    setUsernameQuery('');
    setAmount('');
    setError(null);
    setOverBalance(false);
    setIsMax(false);
  };

  // Preselección (social): la primera wallet guardada, salvo que ya haya
  // elegido. Mandarle a un usuario queda afuera: ahí el destino es una persona
  // y elegirla por él sería elegir a quién le manda la plata.
  useEffect(() => {
    if (destinationKind === 'username') return;
    if (isExternalWallet || selectedWalletId) return;
    // Se filtra acá adentro: `addressWallets` es un array nuevo en cada render y
    // como dependencia volvería a disparar el efecto sin que cambie nada.
    const first = savedWallets.find((w) => !w.label.startsWith('@'));
    if (first) setSelectedWalletId(first.id);
  }, [destinationKind, isExternalWallet, savedWallets, selectedWalletId]);

  const numericAmount = Number(amount || '0');
  // Por debajo del mínimo el aviso se pinta como error en vez de quedar en el
  // gris del hint: es la misma frase, pero gris se lee como una nota al pie y el
  // usuario teclea un monto, ve Review apagado y no sabe por qué.
  const belowMinimum = numericAmount > 0 && numericAmount < MIN_USDC;
  // Mínimo 1 USDC para retirar (mismo piso que el depósito y que valida el
  // backend). Por debajo el botón queda gris y el aviso de mínimo lo explica.
  // Exceder el saldo se detecta al presionar Review: tiembla + número en rojo
  // y el botón queda bloqueado hasta que modifique el monto (tecleo/Available/
  // cambio de wallet apagan `overBalance`). Faltar destino sí navega a elegirlo.
  const canReview = numericAmount >= MIN_USDC && !overBalance;

  const shakeAmount = () => {
    setOverBalance(true);
    shake();
  };

  const handleReview = () => {
    if (numericAmount > available) {
      shakeAmount();
      return;
    }
    // Monto válido pero sin destino (social sin wallet elegida): elegir/crear.
    if (!destination) {
      setUsernameOrigin('amount');
      setStep(destinationKind === 'username' ? 'username' : 'account');
      return;
    }
    setStep('confirm');
  };

  // Cambio rápido de wallet con swipe vertical (o rueda) sobre el selector.
  const cycleWallet = (dir: 1 | -1) => {
    if (savedWallets.length < 2) return;
    const idx = savedWallets.findIndex((w) => w.id === selectedWalletId);
    const base = idx === -1 ? 0 : idx;
    const next = (base + dir + savedWallets.length) % savedWallets.length;
    setSelectedWalletId(savedWallets[next].id);
    if (overBalance) setOverBalance(false);
  };

  const touchStartY = useRef<number | null>(null);
  const swipedRef = useRef(false);

  const handleDeleteWallet = async (id: string) => {
    setPendingDeleteId(id);
    try {
      await deleteWallet.mutateAsync(id);
      if (selectedWalletId === id) setSelectedWalletId(null);
    } finally {
      setPendingDeleteId(null);
    }
  };

  const handleConfirm = async () => {
    if (!destination) return;
    setStep('processing');
    setError(null);
    // Arranca en el primer salto para que el spinner no aparezca "sin paso".
    setActiveStep(progressSteps[0]?.key ?? 'sending');
    try {
      await onSubmit({
        amount: numericAmount,
        withdrawAll: isMax,
        // Con el nombre que se está mostrando, no el que quedó guardado: si el
        // pago falla, el aviso tiene que nombrar al destino que el usuario
        // aprobó recién ("@oscargauss"), no un "My wallet" de hace meses.
        wallet: { ...destination, label: labelFor(destination) },
        onProgress: setActiveStep,
      });
      setStep('success');
    } catch (e) {
      setError(e ?? new Error(t('withdraw.error.generic', 'Something went wrong')));
      // Un retiro a medias no vuelve a la confirmación: no hay nada que
      // confirmar de nuevo, la plata ya se movió. Todo lo demás sí, porque no
      // movió nada y reintentar es exactamente lo que corresponde.
      setStep(isWithdrawPaymentError(e) ? 'partial' : 'confirm');
    }
  };

  // --- Paso: método ----------------------------------------------------------
  const methodStep = (
    <div className="flex flex-col gap-2">
      <PressableButton variant="white" size="row" onClick={onOfframp}>
        <BsBank2 className="w-6 h-6 text-black shrink-0" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-black">{t('withdraw.method.bank.title', 'Bank')}</span>
          <span className="block text-xs text-gray-500">
            {t('withdraw.method.bank.subtitle', 'Withdraw to your bank account')}
          </span>
        </span>
      </PressableButton>
      <PressableButton
        variant="white"
        size="row"
        onClick={() => {
          resetMethodSelection();
          setDestinationKind('wallet');
          setStep('amount');
        }}
      >
        <IoWalletOutline className="w-6 h-6 text-black shrink-0" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-black">{t('withdraw.method.wallet.title', 'Wallet')}</span>
          <span className="block text-xs text-gray-500">
            {t('withdraw.method.wallet.subtitle', 'Withdraw to a crypto wallet')}
          </span>
        </span>
      </PressableButton>

      {/* Mandarle a un usuario de Vaquita es su propio método, no una opción
          escondida adentro de "Wallet": el que se la manda a una persona no
          está pensando en direcciones ni en redes, y no tiene por qué pasar por
          una pantalla que le pide eso.

          Va para cualquier login. Con wallet externa el pool le paga al
          firmante, así que la plata pasa primero por la suya y recién de ahí
          sale el pago al destinatario: dos saltos, los mismos que hace la
          social. */}
      <PressableButton
        variant="white"
        size="row"
        onClick={() => {
          resetMethodSelection();
          setDestinationKind('username');
          setUsernameOrigin('method');
          setStep('username');
        }}
      >
        <FiAtSign className="w-6 h-6 text-black shrink-0" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-black">{t('withdraw.method.username.title', 'Username')}</span>
          <span className="block text-xs text-gray-500">
            {t('withdraw.method.username.subtitle', 'Send to a Vaquita user')}
          </span>
        </span>
      </PressableButton>
    </div>
  );

  // --- Paso: monto -----------------------------------------------------------
  const hasIdleWallet = walletUsdc !== null && walletUsdc > MIN_IDLE_USDC;
  const minimumHint = t('withdraw.minWithdraw', 'Minimum withdrawal: {{amount}} USDC.', {
    amount: formatTokenPrecise(MIN_USDC, 2),
  });
  const amountStep = (
    <AmountStep
      value={amount}
      onValueChange={(next) => {
        setAmount(next);
        setIsMax(false);
      }}
      decimals={MONEY_INPUT_DECIMALS}
      controls={amountControls}
      available={available}
      availableDecimals={2}
      positions={positionsChip}
      // Tocar "Available" es pedir retirar TODO: el sentinel i128 de blendDirect
      // depende de esta bandera, no del monto tecleado.
      onMax={() => setIsMax(true)}
      error={
        overBalance
          ? hasIdleWallet
            ? t(
                'withdraw.exceedsBalanceWallet',
                "That's more than you have in savings. The money in your wallet can't be sent from here.",
              )
            : t('withdraw.exceedsBalance', "That's more than you have available.")
          : belowMinimum
            ? minimumHint
            : null
      }
      onErrorClear={() => setOverBalance(false)}
      hint={minimumHint}
    >
      {hasIdleWallet && (
        <p className="text-center text-xs text-gray-500">
          {t('withdraw.inWallet', '{{amount}} in your wallet, outside your savings', {
            amount: formatUsdPrecise(walletUsdc ?? 0, 2),
          })}
        </p>
      )}
      {showBlendLeftover && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-black/15 bg-black/5 px-3 py-2">
          <span className="text-sm text-gray-600">
            {t('withdraw.blendLeftover', 'In Blend')}: {formatUsdPrecise(blendBalance)}
          </span>
          <div className="flex flex-col items-end">
            <PressableButton
              variant="white"
              size="chip"
              disabled={hasBorrow || blendBusy}
              onClick={() => void handleBlendWithdraw()}
            >
              {blendBusy ? t('withdraw.withdrawing', 'Withdrawing…') : t('withdraw.withdrawFromBlend', 'Withdraw from Blend')}
            </PressableButton>
            {hasBorrow && (
              <span className="mt-1 text-[11px] text-warning">
                {t('withdraw.blendBorrow', 'Repay your Blend borrow first')}
              </span>
            )}
          </div>
        </div>
      )}
      {blendError ? <ErrorNotice error={blendError} /> : null}

      {isExternalWallet && destinationKind !== 'username' ? (
        // Externa cobrando en la suya: destino fijo, sin selector. Eligiendo un
        // usuario sí hay a quién elegir, y ahí va el mismo selector que la social.
        <div
          className={
            'w-full flex items-center gap-3 rounded-lg border border-black border-b-2 bg-white px-4 py-3 ' + DESTINATION_ROW
          }
        >
          <IoWalletOutline className="w-6 h-6 text-black shrink-0" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-bold text-black truncate">{t('withdraw.ownWallet', 'Your wallet')}</span>
            <span className="block text-xs text-gray-500">{ownAddress ? truncateMiddle(ownAddress, 6, 5) : '—'}</span>
          </span>
        </div>
      ) : (
        // Social: elegir wallet externa de destino (tap abre la lista; swipe/rueda cicla).
        <PressableButton
          variant="white"
          size="row"
          className={`active:bg-[#EAF4FF] touch-pan-x select-none ${DESTINATION_ROW}`}
          onClick={() => {
            if (swipedRef.current) {
              swipedRef.current = false;
              return;
            }
            setUsernameOrigin('amount');
            setStep(destinationKind === 'username' ? 'username' : 'account');
          }}
          onTouchStart={(e) => {
            touchStartY.current = e.touches[0].clientY;
            swipedRef.current = false;
          }}
          onTouchEnd={(e) => {
            if (touchStartY.current === null) return;
            const dy = e.changedTouches[0].clientY - touchStartY.current;
            touchStartY.current = null;
            if (Math.abs(dy) > 30) {
              swipedRef.current = true;
              cycleWallet(dy < 0 ? 1 : -1);
            }
          }}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > 10) cycleWallet(e.deltaY > 0 ? 1 : -1);
          }}
        >
          <IoWalletOutline className="w-6 h-6 text-black shrink-0" />
          <span className="flex-1 min-w-0">
            {selectedWallet ? (
              <>
                <span className="block text-sm font-bold text-black truncate">{labelFor(selectedWallet)}</span>
                {/* El memo va pegado a la dirección y no en su propio renglón:
                    una wallet con memo mediría un renglón más que el resto y la
                    fila dejaría de tener el alto de todas las demás. */}
                <span className="block text-xs text-gray-500 truncate">
                  {truncateMiddle(selectedWallet.address, 6, 5)}
                  {selectedWallet.memo ? ` · ${t('withdraw.memoLabel', 'Memo')}: ${selectedWallet.memo}` : ''}
                </span>
              </>
            ) : walletsLoading ? (
              <span className="block animate-pulse">
                <span className="block h-3.5 w-24 rounded bg-black/10" />
                <span className="mt-1.5 block h-3 w-32 rounded bg-black/10" />
              </span>
            ) : (
              <span className="block text-sm font-bold text-black">{t('withdraw.addWallet.cta', 'Add a wallet')}</span>
            )}
          </span>
          {walletsLoading ? (
            <span className="w-5 h-5 shrink-0 rounded bg-black/10 animate-pulse" />
          ) : (
            <HiOutlineSelector className="w-5 h-5 text-black shrink-0" />
          )}
        </PressableButton>
      )}
    </AmountStep>
  );

  // Placeholder de carga, igual para las dos listas de destino.
  const walletSkeleton = Array.from({ length: 2 }).map((_, i) => (
    <div key={i} className="w-full flex items-center gap-3 rounded-lg border border-black/10 bg-white px-4 py-3 animate-pulse">
      <span className="w-6 h-6 shrink-0 rounded bg-black/10" />
      <span className="flex-1">
        <span className="block h-3.5 w-24 rounded bg-black/10" />
        <span className="mt-1.5 block h-3 w-32 rounded bg-black/10" />
      </span>
    </div>
  ));

  // --- Paso: elegir cuenta (social) ------------------------------------------
  const accountStep = (
    <div className="flex flex-col gap-2">
      {addressWallets.map((w) => (
        <WalletRow
          key={w.id}
          wallet={w}
          displayLabel={labelFor(w)}
          selected={w.id === selectedWalletId}
          deleting={deleteWallet.isPending && pendingDeleteId === w.id}
          onSelect={() => {
            setSelectedWalletId(w.id);
            setStep('amount');
          }}
          onDelete={() => handleDeleteWallet(w.id)}
        />
      ))}

      {/* Los vaquitags guardados son las mismas filas de la tabla; acá se
          listan también para que quien solo tiene uno guardado no vea un vacío
          y no choque con el "ya guardada" al volver a agregar esa dirección.
          Elegir uno desde Wallet manda por el mismo camino que desde Vaquitag:
          el destino sale de `selectedWallet` y `onSubmit` recibe la dirección. */}
      {usernameWallets.length > 0 ? (
        <>
          <p className="text-xs font-bold text-gray-500 pt-2">{t('withdraw.savedAsUsername', 'Saved as vaquitag')}</p>
          {usernameWallets.map((w) => (
            <WalletRow
              key={w.id}
              wallet={w}
              displayLabel={labelFor(w)}
              isUser
              avatarConfig={avatars.get(w.address)}
              selected={w.id === selectedWalletId}
              deleting={deleteWallet.isPending && pendingDeleteId === w.id}
              onSelect={() => {
                setSelectedWalletId(w.id);
                setStep('amount');
              }}
              onDelete={() => handleDeleteWallet(w.id)}
            />
          ))}
        </>
      ) : null}

      {(walletsLoading || nicknamesLoading) && addressWallets.length === 0 && usernameWallets.length === 0
        ? walletSkeleton
        : null}

      {showNoWalletsNotice({
        addressCount: addressWallets.length,
        usernameCount: usernameWallets.length,
        loading: walletsLoading || nicknamesLoading,
      }) ? (
        <p className="text-sm text-gray-500 text-center py-4">{t('withdraw.noWallets', 'You have no saved wallets yet')}</p>
      ) : null}

      <div className="border-t border-black/10 my-1" />

      <PressableButton variant="white" size="row" onClick={() => setStep('addWallet')}>
        <FiPlus className="w-6 h-6 text-black shrink-0" />
        <span className="flex-1 text-sm font-bold text-black">{t('withdraw.addMethod', 'Add method')}</span>
        <FiChevronRight className="w-5 h-5 text-black shrink-0" />
      </PressableButton>
    </div>
  );

  // --- Paso: elegir usuario (social) -----------------------------------------
  // Misma forma que la lista de wallets, con lo que corresponde a una persona:
  // el alta pide un `@usuario` y no una dirección, y el vacío no habla de
  // wallets guardadas.
  const usernameRows = visibleUsernameWallets.map((w) => (
    <WalletRow
      key={w.id}
      wallet={w}
      displayLabel={labelFor(w)}
      isUser
      avatarConfig={avatars.get(w.address)}
      // Marcado solo cuando se llegó desde el monto, que es cuando hay un
      // destino elegido y se lo está cambiando. Entrando desde el método
      // todavía no se eligió a nadie en este retiro: `selectedWalletId`
      // sobrevive entre aperturas, y pintar esa fila de azul señalaba a la
      // última persona a la que se le mandó como si ya estuviera elegida.
      selected={usernameOrigin === 'amount' && w.id === selectedWalletId}
      deleting={deleteWallet.isPending && pendingDeleteId === w.id}
      onSelect={() => {
        setSelectedWalletId(w.id);
        setUsernameQuery('');
        setStep('amount');
      }}
      onDelete={() => handleDeleteWallet(w.id)}
    />
  ));

  const usernameStep = (
    <div className="flex flex-col gap-2">
      {usernameListScrolls ? (
        <>
          <div className="relative">
            <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 h-4 w-4" />
            <input
              type="search"
              inputMode="search"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={t('withdraw.searchUsername', 'Search vaquitag')}
              aria-label={t('withdraw.searchUsername', 'Search vaquitag')}
              value={usernameQuery}
              onChange={(e) => setUsernameQuery(e.target.value)}
              className="w-full h-12 pl-10 pr-3 rounded-md bg-white border border-black border-b-2 text-sm font-medium text-black placeholder:text-gray-400 outline-none focus:border-b-3"
            />
          </div>

          {/* Alto FIJO (no máximo): filtrar achica la lista, y si la caja se
              achicara con ella la hoja entera saltaría con cada tecla. Entran
              tres filas y asoma la cuarta, que es lo que avisa que hay scroll
              en un celular, donde la barra no se ve hasta tocar.
              `overflow-x-hidden` porque la fila se arrastra de costado para
              borrar y sin eso el arrastre abriría un scroll horizontal. */}
          <div className={USERNAME_LIST_BOX}>
            {usernameRows.length > 0 ? (
              <div className="flex flex-col gap-2 pb-0.5">{usernameRows}</div>
            ) : (
              <p className="flex h-full items-center justify-center text-sm text-gray-500 text-center">
                {t('withdraw.noUsernameMatches', 'No matches')}
              </p>
            )}
          </div>
        </>
      ) : (
        usernameRows
      )}

      {(walletsLoading || nicknamesLoading) && usernameWallets.length === 0 ? walletSkeleton : null}

      {usernameWallets.length === 0 && !walletsLoading && !nicknamesLoading ? (
        <p className="text-sm text-gray-500 text-center py-4">{t('withdraw.noUsernames', 'You have no saved users yet')}</p>
      ) : null}

      <div className="border-t border-black/10 my-1" />

      {/* `primary` y no blanco: es la acción de la pantalla y tiene que
          notarse al lado de filas que van pintadas con el pastel de cada
          avatar, donde un botón blanco o celeste claro era una fila más. */}
      <PressableButton variant="primary" size="row" onClick={() => setStep('addNickname')}>
        <FiAtSign className="w-6 h-6 text-black shrink-0" />
        <span className="flex-1 text-sm font-bold text-black">{t('withdraw.addNickname.cta', 'Add username')}</span>
        <FiChevronRight className="w-5 h-5 text-black shrink-0" />
      </PressableButton>
    </div>
  );

  // --- Paso: confirmación ----------------------------------------------------
  const confirmStep = (
    <div className="flex flex-col gap-4">
      <div className="text-center pt-1">
        <p className="text-sm text-gray-500">{t('withdraw.amountLabel', 'Amount')}</p>
        <p className="text-4xl font-bold text-black">{formatUsdPrecise(numericAmount)}</p>
      </div>

      <div className="flex items-center justify-between text-sm border-b border-black/10 pb-2">
        <span className="text-gray-500">{t('withdraw.fromLabel', 'From')}</span>
        <span className="font-bold text-black">{passiveLabel}</span>
      </div>

      {destination ? (
        <div className="flex items-center gap-3">
          <IoWalletOutline className="w-6 h-6 text-black shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-black truncate">{labelFor(destination)}</p>
            <p className="text-xs text-gray-500">{truncateMiddle(destination.address, 6, 5)}</p>
            {destination.memo ? (
              <p className="text-xs text-gray-400 truncate">
                {t('withdraw.memoLabel', 'Memo')}: {destination.memo}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Se avisa ACÁ, antes de firmar. Si el destino no puede recibir el USDC,
          el pago del salto 2 rebota con `op_no_trust` y para entonces la plata
          ya salió de Blend: le queda al que retira, con el retiro en error. */}
      {destChecking ? (
        <p className="flex items-center gap-1.5 text-xs text-gray-500">
          <Spinner size="sm" color="current" />
          {t('withdraw.dest.checking', 'Checking that account can receive USDC…')}
        </p>
      ) : destTrustline.data === 'unfunded' ? (
        <p className="text-xs text-error">
          {t('withdraw.dest.unfunded', "That account isn't active on Stellar yet, so it can't receive USDC.")}
        </p>
      ) : destTrustline.data === 'missing' ? (
        <p className="text-xs text-error">
          {t(
            'withdraw.dest.noTrustline',
            "This account hasn't enabled USDC yet. Ask them to open the app once, then try again.",
          )}
        </p>
      ) : destCheckFailed ? (
        <p className="text-xs text-gray-500">
          {t('withdraw.dest.checkFailed', "We couldn't check that account. You can still try withdrawing.")}
        </p>
      ) : null}

      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );

  // --- Paso: retiro a medias -------------------------------------------------
  // Los dos saltos con su resultado real: uno salió, el otro no. Es lo que
  // separa esta pantalla de la confirmación —que muestra lo que VA a pasar— y lo
  // que le dice al usuario dónde está su plata sin que tenga que deducirlo.
  const partialStep = halfDone ? (
    <div className="flex flex-col gap-4">
      <div className="text-center pt-1">
        <p className="text-sm text-gray-500">{t('withdraw.amountLabel', 'Amount')}</p>
        <p className="text-4xl font-bold text-black">{formatUsdPrecise(Number(halfDone.payment.amount))}</p>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-3">
          <span className="w-7 h-7 rounded-full bg-success border border-black flex items-center justify-center shrink-0">
            <FiCheck className="w-4 h-4 text-black" strokeWidth={3} />
          </span>
          <span className="text-sm text-black">{t('withdraw.partial.legDone', 'Out of savings and in your wallet')}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="w-7 h-7 rounded-full bg-error/10 border border-error flex items-center justify-center shrink-0">
            <FiX className="w-4 h-4 text-error" strokeWidth={3} />
          </span>
          <span className="text-sm text-black">
            {t('withdraw.partial.legPending', 'Payment to {{destination}}', { destination: halfDone.destination })}
          </span>
        </div>
      </div>

      {error ? <ErrorNotice error={error} /> : null}
    </div>
  ) : null;

  // --- Pasos: procesando / éxito --------------------------------------------
  const processingStep = <ProcessingSteps steps={progressSteps} activeKey={activeStep} />;

  const successStep = (
    <div className="flex flex-col items-center justify-center gap-4 py-10">
      <motion.div
        initial={{ scale: 0, rotate: -30 }}
        animate={{ scale: 1, rotate: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 18 }}
        className="flex items-center justify-center w-20 h-20 rounded-full bg-success border border-black border-b-4"
      >
        <FiCheck className="w-10 h-10 text-black" strokeWidth={3} />
      </motion.div>
      <p className="text-lg font-bold text-black">{t('withdraw.success.title', 'Withdrawal sent!')}</p>
      <p className="text-sm text-gray-500 text-center">
        {t('withdraw.success.subtitle', 'Your funds are on their way to {{label}}.', {
          label: destination?.label ?? '',
        })}
      </p>
    </div>
  );

  const STEP_CONTENT: Record<WithdrawStep, React.ReactNode> = {
    method: methodStep,
    amount: amountStep,
    account: accountStep,
    username: usernameStep,
    addWallet: (
      <AddWalletForm
        onCreated={(w: SavedWallet) => {
          setSelectedWalletId(w.id);
          setStep('amount');
        }}
      />
    ),
    addNickname: (
      <AddNicknameForm
        onCreated={(w: SavedWallet) => {
          setSelectedWalletId(w.id);
          setStep('amount');
        }}
      />
    ),
    confirm: confirmStep,
    partial: partialStep,
    processing: processingStep,
    success: successStep,
  };

  const STEP_TITLE: Record<WithdrawStep, string> = {
    method: t('withdraw.method.title', 'Select method'),
    amount: t('deposit.withdraw.button', 'Withdraw'),
    account: t('withdraw.selectAccount', 'Select account'),
    username: t('withdraw.selectUsername', 'Select user'),
    addWallet: t('withdraw.addMethod', 'Add method'),
    addNickname: t('withdraw.addNickname.cta', 'Add username'),
    confirm: t('withdraw.confirm.title', 'Confirm withdrawal'),
    partial: t('withdraw.partial.title', 'One step left'),
    processing: t('deposit.withdraw.button', 'Withdraw'),
    success: t('deposit.withdraw.button', 'Withdraw'),
  };

  // El back de cada paso. `processing` no vuelve atrás: la transacción ya salió.
  const BACK_TARGET: Partial<Record<WithdrawStep, WithdrawStep>> = {
    amount: 'method',
    account: 'amount',
    addWallet: 'account',
    // El alta por usuario ahora se abre desde su propia lista, no desde la de
    // wallets: el back tiene que devolver ahí.
    addNickname: 'username',
    // Con la transacción en vuelo, volver al monto y pasar de nuevo por Review
    // llega al mismo Confirmar que el footer acaba de sacar de la pantalla.
    // `partial` no figura acá y por eso no tiene back: detrás no hay nada que
    // rehacer, el retiro ya pasó.
    confirm: txPending ? undefined : 'amount',
  };
  const backTarget: WithdrawStep | undefined = step === 'username' ? usernameOrigin : BACK_TARGET[step];

  const footer =
    step === 'amount' ? (
      <PressableButton variant="success" size="cta" className="py-2.5!" onClick={handleReview} disabled={!canReview}>
        {t('withdraw.review', 'Review')}
      </PressableButton>
    ) : step === 'partial' && halfDone ? (
      // Lo único que falta es el pago, y se completa desde Enviar sin volver a
      // tocar el ahorro. Acá NO puede haber un Confirmar: correría los dos
      // saltos y sacaría del ahorro una segunda vez.
      <PressableButton variant="success" size="cta" className="py-2.5!" onClick={() => onResumePayment(halfDone.payment)}>
        {t('withdraw.resumeSendCta', 'Finish the payment')}
      </PressableButton>
    ) : step === 'confirm' ? (
      txPending ? (
        // Salió a la red y todavía puede confirmar: sin botón, porque el único
        // que cabría acá mandaría la misma plata una segunda vez.
        <p className="w-full text-center text-xs text-gray-500">
          {t('withdraw.pendingHint', 'Check your balance in a minute before trying again.')}
        </p>
      ) : (
        <PressableButton
          variant="success"
          size="cta"
          className="py-2.5!"
          onClick={handleConfirm}
          // Bloqueado mientras no se sepa que el destino puede recibir, y también
          // cuando ya se sabe que no: firmar ahí saca la plata de Blend para que
          // el pago rebote después.
          disabled={destChecking || destCannotReceive}
        >
          {t('withdraw.confirmCta', 'Confirm')}
        </PressableButton>
      )
    ) : step === 'processing' ? (
      <p className="w-full text-center text-xs text-gray-500">{t('withdraw.processingHint', 'This may take a few seconds.')}</p>
    ) : step === 'success' ? (
      <PressableButton variant="success" size="cta" className="py-2.5!" onClick={onOpenChange}>
        {t('common.done', 'Done')}
      </PressableButton>
    ) : undefined;

  return (
    <AppModal
      open={open}
      onOpenChange={onOpenChange}
      title={STEP_TITLE[step]}
      size="md"
      // Regla de todos los flujos de plata: desde el monto en adelante no se
      // cierran tocando afuera. Un toque al borde a mitad de tipear el monto o
      // de elegir destino borra todo lo hecho, y el borde es lo más fácil de
      // tocar sin querer con el sheet ocupando media pantalla. Ahí la X es el
      // único cierre. Elegir el método todavía no tiene nada que perder, así
      // que esa primera hoja sí se cierra tocando afuera.
      isDismissable={step === 'method'}
      // Durante la transacción tampoco se puede cerrar ni volver atrás.
      hideClose={step === 'processing'}
      onBack={
        backTarget
          ? () => {
              if (backTarget === 'method') resetMethodSelection();
              setStep(backTarget);
            }
          : undefined
      }
      bodyClassName={'flex flex-col gap-3 ' + (footer ? 'pb-2' : 'pb-6')}
      footer={footer}
    >
      {STEP_CONTENT[step]}
    </AppModal>
  );
}
