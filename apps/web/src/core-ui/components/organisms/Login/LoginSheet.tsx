'use client';

import { isInteractiveAuthAdapter, type WalletId } from '@pollar/core';
import { usePollar } from '@pollar/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FcGoogle } from 'react-icons/fc';
import { FiCreditCard, FiGithub, FiKey, FiLoader } from 'react-icons/fi';
import { AppModal, useModalPresence } from '../../molecules/AppModal';
import { ModalMessage } from '../../molecules/ModalMessage';
import { Notice } from '../../molecules/Notice';
import { PressableButton } from '../../molecules/PressableButton';
import {
  busyMessageKey,
  canVerifyDirectly,
  INITIAL_LOGIN_UI,
  isBusyStep,
  isCompleteCode,
  isValidEmail,
  loginReducer,
  normalizeEmail,
  RESEND_COOLDOWN_SECONDS,
  sanitizeCode,
  secondsLeft,
  type LoginIntent,
  type LoginView,
} from './loginFlow';

const INPUT_CLASSES =
  'w-full bg-white border border-black border-b-2 h-14 px-3 text-black font-medium rounded-sm outline-none transition-colors disabled:opacity-60';

/**
 * Vaquita's own login dialog. It replaces the SDK's login modal, which is no
 * longer opened (nothing calls `openLoginModal()`): this sheet drives the SDK's
 * headless login on the same client and reacts to the same `AuthState`, so
 * everything that follows a login (PollarBridge, the wallet session, the
 * legal gate, referral handling) keeps running off the SDK's session exactly
 * as before. What changes is what the user sees: the email is checked before
 * it is sent, a wrong code keeps the code screen and offers a new one, errors
 * are in the app's language and each screen starts clean.
 */
export function LoginSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const present = useModalPresence(open);
  if (!present) return null;
  return <LoginScreen open={open} onClose={onClose} />;
}

function LoginScreen({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { getClient, styles, appConfig, configStatus, retryConfig } = usePollar();

  const [ui, dispatch] = useReducer(loginReducer, INITIAL_LOGIN_UI);
  const [step, setStep] = useState('idle');
  const [email, setEmail] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [code, setCode] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [sentEmail, setSentEmail] = useState('');
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const intentRef = useRef<LoginIntent | null>(null);
  const pendingEmailRef = useRef<string | null>(null);
  // The session a code was sent for. Kept apart from the SDK state because a
  // failed resend replaces that state with an error that carries no session.
  const sessionRef = useRef<{ clientSessionId: string; email: string } | null>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  // Read through a ref: the parent passes a new function every render, and a
  // dependency on it would resubscribe (and cancel the login) mid-flow.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const busy = isBusyStep(step);
  const view = ui.view;

  const fail = useCallback(
    (intent: LoginIntent) => {
      dispatch({ type: 'auth', state: { step: 'error', errorCode: 'UNEXPECTED_ERROR' }, intent });
    },
    [dispatch],
  );

  // Subscribe to the SDK's auth state while the sheet is open. Starts from a
  // clean slate: a state left over from an earlier attempt (an old error) must
  // not show up as if it were new.
  useEffect(() => {
    if (!open) return;
    const client = getClient();
    client.cancelLogin();
    const off = client.onAuthStateChange((state) => {
      setStep(state.step);

      if (state.step === 'entering_email' && pendingEmailRef.current) {
        const pending = pendingEmailRef.current;
        pendingEmailRef.current = null;
        try {
          client.sendEmailCode(pending);
        } catch (err) {
          console.warn('[login] could not send the code', err);
          fail(intentRef.current ?? 'email');
        }
        return;
      }

      if (state.step === 'entering_code') {
        sessionRef.current = { clientSessionId: state.clientSessionId, email: state.email };
        setSentEmail(state.email);
        setCooldownUntil(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
        setNow(Date.now());
        setCode('');
        setResent(intentRef.current === 'resend');
      }

      if (state.step === 'error') {
        pendingEmailRef.current = null;
        if (
          state.errorCode === 'EMAIL_CODE_INVALID' ||
          state.errorCode === 'EMAIL_CODE_EXPIRED' ||
          state.errorCode === 'EMAIL_VERIFY_FAILED'
        ) {
          setCode('');
        }
      }

      if (state.step === 'verifying_email_code' || state.step === 'sending_email') setResent(false);

      dispatch({ type: 'auth', state, intent: intentRef.current });

      // The page this sheet lives on moves on by itself once the session exists;
      // closing here only matters where it is used on a screen that stays.
      if (state.step === 'authenticated') onCloseRef.current();
    });
    return off;
  }, [open, getClient, fail]);

  // Tick once a second only while the resend cooldown runs.
  useEffect(() => {
    if (cooldownUntil === null) return;
    const id = setInterval(() => {
      const t0 = Date.now();
      setNow(t0);
      if (secondsLeft(cooldownUntil, t0) === 0) setCooldownUntil(null);
    }, 500);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  // After a wrong code the field is empty again: put the cursor back in it.
  useEffect(() => {
    if (view === 'code' && ui.error && !busy) codeInputRef.current?.focus();
  }, [view, ui.error, busy]);

  const walletAdapters = useMemo(() => {
    const client = getClient();
    const served = appConfig?.application?.chains;
    return client
      .listWalletAdapters()
      .filter((a) => !served || served.includes(a.chain))
      // Adapters that bring their own login form (email and social inside the
      // adapter) cannot be driven from here; the app registers none.
      .filter((a) => !isInteractiveAuthAdapter(client.getWalletAdapter(a.id)));
  }, [getClient, appConfig]);

  const rootAdapters = walletAdapters.filter((a) => !a.meta.group);
  const walletGroups = walletAdapters
    .filter((a) => a.meta.group)
    .reduce<{ label: string; adapters: typeof walletAdapters }[]>((acc, a) => {
      const label = a.meta.group as string;
      const existing = acc.find((g) => g.label === label);
      if (existing) existing.adapters.push(a);
      else acc.push({ label, adapters: [a] });
      return acc;
    }, []);
  const activeGroupAdapters = walletGroups.find((g) => g.label === group)?.adapters ?? [];

  const run = (intent: LoginIntent, action: () => void) => {
    intentRef.current = intent;
    try {
      action();
    } catch (err) {
      console.warn('[login] the sign in step could not start', err);
      fail(intent);
    }
  };

  const goTo = (next: LoginView, nextGroup: string | null = null) => {
    getClient().cancelLogin();
    setGroup(nextGroup);
    setCode('');
    setResent(false);
    dispatch({ type: 'navigate', view: next });
  };

  const handleClose = () => {
    getClient().cancelLogin();
    onClose();
  };

  const emailValid = isValidEmail(email);
  const submitEmail = () => {
    if (!emailValid || busy) return;
    setEmailTouched(true);
    const target = normalizeEmail(email);
    run('email', () => {
      pendingEmailRef.current = target;
      getClient().beginEmailLogin();
    });
  };

  const submitCode = () => {
    if (!isCompleteCode(code) || busy) return;
    const session = sessionRef.current;
    if (!session) return;
    run('verify', () => {
      const client = getClient();
      const state = client.getAuthState();
      if (canVerifyDirectly(state as Parameters<typeof canVerifyDirectly>[0])) {
        client.verifyEmailCode(code);
      } else {
        client.providerAction('email', 'verifyCode', { code, ...session });
      }
    });
  };

  const secondsToResend = secondsLeft(cooldownUntil, now);
  const resend = () => {
    const session = sessionRef.current;
    if (!session || busy || secondsToResend > 0) return;
    run('resend', () => {
      pendingEmailRef.current = session.email;
      getClient().beginEmailLogin();
    });
  };

  const social = (provider: 'google' | 'github') => run('social', () => getClient().login({ provider }));
  const connectWallet = (id: WalletId) => run('wallet', () => getClient().login({ provider: id }));

  const emailEnabled = !!styles?.emailEnabled;
  const providers = styles?.providers;
  const showGoogle = !!providers?.google;
  const showGithub = !!providers?.github;
  const showSocial = showGoogle || showGithub;
  const showWallets = !!styles?.embeddedWallets && (walletGroups.length > 0 || rootAdapters.length > 0);
  const showPasskey = !!styles?.smartWallet;

  const configReady = configStatus === 'ready';

  const titleByView: Record<LoginView, string> = {
    methods: t('auth.login.sheet.title', 'Sign in or sign up'),
    wallets: t('auth.login.sheet.walletsTitle', 'Choose your wallet'),
    passkey: t('auth.login.sheet.passkeyTitle', 'Use a passkey'),
    code: t('auth.login.sheet.codeTitle', 'Check your email'),
  };

  const busyKey = busyMessageKey(step);
  const busyLine = busyKey ? t(`auth.login.sheet.busy.${busyKey}`) : null;

  const errorText = ui.error ? t(`auth.login.sheet.errors.${ui.error}`) : null;

  const walletLabel = (label: string) => (label === 'Wallet' ? t('auth.login.sheet.wallets', 'Use a wallet') : label);

  const walletButton = (a: (typeof walletAdapters)[number]) => (
    <PressableButton key={a.id} variant="white" size="md" fullWidth disabled={busy} onClick={() => connectWallet(a.id)}>
      <span className="flex items-center justify-center gap-2">
        {a.meta.iconUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.meta.iconUrl} alt="" className="h-5 w-5 rounded" />
        ) : (
          <FiCreditCard className="h-4 w-4" />
        )}
        {a.meta.label}
      </span>
    </PressableButton>
  );

  let body;
  let footer;

  if (!configReady) {
    body =
      configStatus === 'error' ? (
        <ModalMessage
          icon={FiKey}
          title={t('auth.login.sheet.loadErrorTitle', 'We could not load the sign in options')}
          body={t('auth.login.sheet.loadErrorBody', 'Check your connection and try again.')}
        >
          <PressableButton variant="success" size="md" onClick={retryConfig}>
            {t('common.retry', 'Retry')}
          </PressableButton>
        </ModalMessage>
      ) : (
        <ModalMessage
          figure={<FiLoader className="h-8 w-8 animate-spin text-black" />}
          title={t('auth.login.sheet.loading', 'Getting things ready')}
        />
      );
  } else if (view === 'code') {
    const sentTo = sentEmail || normalizeEmail(email);
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-gray-600 text-center">
          {t('auth.login.sheet.codeBody', 'Enter the 6-digit code we sent to {{email}}', { email: sentTo })}
        </p>
        {errorText && <Notice tone="warn">{errorText}</Notice>}
        {resent && !errorText && <Notice tone="ok">{t('auth.login.sheet.codeResent', 'We sent you a new code.')}</Notice>}
        <input
          ref={codeInputRef}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          autoFocus
          disabled={busy}
          value={code}
          aria-label={t('auth.login.sheet.codeLabel', '6-digit code')}
          placeholder={t('auth.login.sheet.codePlaceholder', '6-digit code')}
          onChange={(e) => setCode(sanitizeCode(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitCode();
          }}
          className={`${INPUT_CLASSES} text-center text-xl tracking-widest`}
        />
        {busyLine && <p className="text-sm text-gray-600 text-center">{busyLine}</p>}
        <PressableButton
          variant="white"
          size="md"
          fullWidth
          disabled={busy || secondsToResend > 0}
          onClick={resend}
        >
          {secondsToResend > 0
            ? t('auth.login.sheet.resendIn', 'Resend code in {{seconds}} s', { seconds: secondsToResend })
            : t('auth.login.sheet.resend', 'Resend code')}
        </PressableButton>
      </div>
    );
    footer = (
      <PressableButton variant="success" size="md" fullWidth disabled={busy || !isCompleteCode(code)} onClick={submitCode}>
        {t('common.continue', 'Continue')}
      </PressableButton>
    );
  } else if (view === 'wallets') {
    body = (
      <div className="flex flex-col gap-3">
        {errorText && <Notice tone="warn">{errorText}</Notice>}
        {busyLine && <p className="text-sm text-gray-600 text-center">{busyLine}</p>}
        {activeGroupAdapters.map(walletButton)}
      </div>
    );
  } else if (view === 'passkey') {
    body = (
      <div className="flex flex-col gap-3">
        {errorText && <Notice tone="warn">{errorText}</Notice>}
        {busyLine && <p className="text-sm text-gray-600 text-center">{busyLine}</p>}
        <PressableButton
          variant="success"
          size="md"
          fullWidth
          disabled={busy}
          onClick={() => run('passkey', () => getClient().createSmartWallet())}
        >
          {t('auth.login.sheet.passkeyCreate', 'Create a new wallet')}
        </PressableButton>
        <PressableButton
          variant="white"
          size="md"
          fullWidth
          disabled={busy}
          onClick={() => run('passkey', () => getClient().loginSmartWallet())}
        >
          {t('auth.login.sheet.passkeyExisting', 'Use an existing wallet')}
        </PressableButton>
      </div>
    );
  } else {
    const showEmailError = emailTouched && email.length > 0 && !emailValid;
    body = (
      <div className="flex flex-col gap-3">
        {errorText && <Notice tone="warn">{errorText}</Notice>}
        {emailEnabled && (
          <div className="flex flex-col gap-2">
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
              value={email}
              aria-label={t('auth.login.sheet.emailLabel', 'Email')}
              aria-invalid={showEmailError}
              aria-describedby={showEmailError ? 'login-email-error' : undefined}
              placeholder={t('auth.login.sheet.emailPlaceholder', 'you@email.com')}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => setEmailTouched(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitEmail();
              }}
              className={INPUT_CLASSES}
            />
            {showEmailError && (
              <p id="login-email-error" className="text-xs text-[#9A6B00]">
                {t('auth.login.sheet.emailInvalid', 'Enter a valid email')}
              </p>
            )}
            <PressableButton variant="success" size="md" fullWidth disabled={busy || !emailValid} onClick={submitEmail}>
              {t('common.continue', 'Continue')}
            </PressableButton>
          </div>
        )}
        {busyLine && <p className="text-sm text-gray-600 text-center">{busyLine}</p>}
        {emailEnabled && (showSocial || showWallets || showPasskey) && (
          <p className="text-xs text-gray-500 text-center">{t('auth.login.sheet.orContinueWith', 'or continue with')}</p>
        )}
        {showGoogle && (
          <PressableButton variant="white" size="md" fullWidth disabled={busy} onClick={() => social('google')}>
            <span className="flex items-center justify-center gap-2">
              <FcGoogle className="h-5 w-5" />
              {t('auth.login.sheet.google', 'Continue with Google')}
            </span>
          </PressableButton>
        )}
        {showGithub && (
          <PressableButton variant="white" size="md" fullWidth disabled={busy} onClick={() => social('github')}>
            <span className="flex items-center justify-center gap-2">
              <FiGithub className="h-5 w-5" />
              {t('auth.login.sheet.github', 'Continue with GitHub')}
            </span>
          </PressableButton>
        )}
        {showWallets && walletGroups.map((g) => (
          <PressableButton
            key={g.label}
            variant="white"
            size="md"
            fullWidth
            disabled={busy}
            onClick={() => goTo('wallets', g.label)}
          >
            <span className="flex items-center justify-center gap-2">
              <FiCreditCard className="h-4 w-4" />
              {walletLabel(g.label)}
            </span>
          </PressableButton>
        ))}
        {showWallets && rootAdapters.map(walletButton)}
        {showPasskey && (
          <PressableButton variant="white" size="md" fullWidth disabled={busy} onClick={() => goTo('passkey')}>
            <span className="flex items-center justify-center gap-2">
              <FiKey className="h-4 w-4" />
              {t('auth.login.sheet.passkey', 'Use a passkey')}
            </span>
          </PressableButton>
        )}
      </div>
    );
  }

  return (
    <AppModal
      open={open}
      onOpenChange={handleClose}
      title={titleByView[view]}
      size="sm"
      // Only the first screen closes by tapping outside: a tap beside the code
      // or a wallet prompt must not throw the attempt away.
      isDismissable={view === 'methods' && !busy}
      onBack={view === 'methods' ? undefined : () => goTo('methods')}
      footer={footer}
    >
      {body}
    </AppModal>
  );
}
