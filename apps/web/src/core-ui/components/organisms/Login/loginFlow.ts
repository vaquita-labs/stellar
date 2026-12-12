/**
 * Pure rules behind Vaquita's login sheet. The sheet drives the SDK's headless
 * login (`PollarClient.beginEmailLogin / sendEmailCode / verifyEmailCode / login`)
 * and listens to its `AuthState`; everything that decides what the user sees
 * lives here so it can be tested without a browser or a real login.
 */

/** The slice of the SDK's `AuthState` these rules read. */
export interface AuthStep {
  step: string;
  errorCode?: string;
  previousStep?: string;
}

export type LoginView = 'methods' | 'wallets' | 'passkey' | 'code';

/** What the user asked for last; decides which sentence an SDK failure becomes. */
export type LoginIntent = 'email' | 'resend' | 'verify' | 'social' | 'wallet' | 'passkey';

export type LoginErrorKey =
  | 'sendFailed'
  | 'resendFailed'
  | 'codeInvalid'
  | 'verifyFailed'
  | 'walletNotInstalled'
  | 'walletFailed'
  | 'passkeyFailed'
  | 'timeout'
  | 'generic';

export interface LoginUiState {
  view: LoginView;
  /** Only ever describes the screen the user is on: every screen change clears it. */
  error: LoginErrorKey | null;
}

export type LoginUiEvent =
  | { type: 'navigate'; view: LoginView }
  | { type: 'auth'; state: AuthStep; intent: LoginIntent | null };

export const INITIAL_LOGIN_UI: LoginUiState = { view: 'methods', error: null };

/** Key (under auth.login.sheet.busy) of the line shown while the SDK step runs. */
export function busyMessageKey(step: string): string | null {
  switch (step) {
    case 'creating_session':
    case 'sending_email':
      return 'sending';
    case 'verifying_email_code':
      return 'verifying';
    case 'opening_oauth':
      return 'opening';
    case 'connecting_wallet':
      return 'connecting';
    case 'signing_wallet_challenge':
      return 'confirmWallet';
    case 'creating_passkey':
      return 'passkey';
    case 'deploying_smart_account':
      return 'creatingWallet';
    case 'authenticating_wallet':
    case 'authenticating':
      return 'signingIn';
    default:
      return null;
  }
}

/** Seconds the user waits before asking for another code. */
export const RESEND_COOLDOWN_SECONDS = 30;

/** Length of the emailed code. */
export const CODE_LENGTH = 6;

/** SDK steps where a request is in flight: controls are locked and no old error may linger. */
const BUSY_STEPS = new Set([
  'creating_session',
  'sending_email',
  'verifying_email_code',
  'opening_oauth',
  'connecting_wallet',
  'signing_wallet_challenge',
  'authenticating_wallet',
  'creating_passkey',
  'deploying_smart_account',
  'authenticating',
]);

export function isBusyStep(step: string): boolean {
  return BUSY_STEPS.has(step);
}

// Pragmatic format check, the same kind the provider applies: one "@", something
// before it, a dotted domain after it, no spaces. It rejects "abc" and "a@b"
// without trying to be a full RFC parser (the provider is the final judge).
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function normalizeEmail(raw: string): string {
  return raw.trim();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  if (email.length === 0 || email.length > 254) return false;
  const [local] = email.split('@');
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (!EMAIL_PATTERN.test(email)) return false;
  // The last label (the TLD) needs at least two letters.
  return /\.[^\s@.]{2,}$/.test(email);
}

/** Digits only, capped at the code length: what survives typing or pasting. */
export function sanitizeCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

export function isCompleteCode(code: string): boolean {
  return code.length === CODE_LENGTH && /^\d+$/.test(code);
}

/** Whole seconds left until `until`, never negative. `null` means no cooldown running. */
export function secondsLeft(until: number | null, now: number): number {
  if (until === null) return 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * Whether `client.verifyEmailCode()` accepts the current SDK state. It throws
 * outside `entering_code` and the retryable error states, so any other state
 * (a failed resend, say) goes through `providerAction('email', 'verifyCode')`
 * with the session the code was sent for.
 */
export function canVerifyDirectly(state: AuthStep & { clientSessionId?: string | null }): boolean {
  if (state.step === 'entering_code') return true;
  return (
    state.step === 'error' &&
    state.clientSessionId != null &&
    (state.errorCode === 'EMAIL_CODE_INVALID' ||
      state.errorCode === 'EMAIL_CODE_EXPIRED' ||
      state.errorCode === 'EMAIL_VERIFY_FAILED')
  );
}

export function classifyError(state: AuthStep, intent: LoginIntent | null): LoginErrorKey {
  switch (state.errorCode) {
    case 'EMAIL_CODE_INVALID':
    case 'EMAIL_CODE_EXPIRED':
      return 'codeInvalid';
    case 'EMAIL_VERIFY_FAILED':
      return 'verifyFailed';
    case 'LOGIN_TIMEOUT':
      return 'timeout';
    case 'SESSION_EXPIRED':
    case 'SESSION_INVALID':
      // The session the code belongs to is gone: only a new code helps.
      return intent === 'verify' ? 'codeInvalid' : 'generic';
    default:
      break;
  }
  switch (intent) {
    case 'resend':
      return 'resendFailed';
    case 'email':
      return 'sendFailed';
    case 'verify':
      return 'verifyFailed';
    case 'wallet':
      return 'walletFailed';
    case 'passkey':
      return 'passkeyFailed';
    default:
      break;
  }
  if (state.errorCode === 'EMAIL_SEND_FAILED') return 'sendFailed';
  if (state.errorCode?.startsWith('WALLET_')) return 'walletFailed';
  if (state.errorCode === 'PASSKEY_FAILED') return 'passkeyFailed';
  return 'generic';
}

function isCodeError(errorCode: string | undefined): boolean {
  return (
    errorCode === 'EMAIL_CODE_INVALID' || errorCode === 'EMAIL_CODE_EXPIRED' || errorCode === 'EMAIL_VERIFY_FAILED'
  );
}

/**
 * The screen state machine. Two invariants the QA report asked for:
 *  - a wrong or expired code keeps the user on the code screen (it never sends
 *    them back to the email screen);
 *  - an error belongs to the screen it happened on: any navigation, and any new
 *    request, clears it.
 */
export function loginReducer(state: LoginUiState, event: LoginUiEvent): LoginUiState {
  if (event.type === 'navigate') {
    return { view: event.view, error: null };
  }

  const { state: auth, intent } = event;

  if (auth.step === 'entering_code') return { view: 'code', error: null };

  if (auth.step === 'wallet_not_installed') {
    return { view: state.view, error: 'walletNotInstalled' };
  }

  if (auth.step === 'error') {
    const stayOnCode = isCodeError(auth.errorCode) || intent === 'verify' || intent === 'resend';
    return { view: stayOnCode ? 'code' : state.view, error: classifyError(auth, intent) };
  }

  // A request started: whatever was wrong before is being retried.
  if (isBusyStep(auth.step)) {
    return state.error === null ? state : { view: state.view, error: null };
  }

  // idle, entering_email, authenticated: nothing to show or hide.
  return state;
}
