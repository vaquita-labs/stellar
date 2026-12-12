import { describe, expect, it } from 'vitest';
import {
  busyMessageKey,
  canVerifyDirectly,
  classifyError,
  INITIAL_LOGIN_UI,
  isBusyStep,
  isCompleteCode,
  isValidEmail,
  loginReducer,
  RESEND_COOLDOWN_SECONDS,
  sanitizeCode,
  secondsLeft,
  type LoginUiState,
} from './loginFlow';

describe('isValidEmail', () => {
  it.each(['a@b.co', 'ana.perez+vaquita@gmail.com', ' ana@correo.com.bo ', 'x_y-z@sub.domain.io'])('accepts %s', (v) => {
    expect(isValidEmail(v)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'abc',
    'abc@',
    '@abc.com',
    'a@b',
    'a@b.c',
    'a b@c.com',
    'a@@b.com',
    'a@b..com',
    '.a@b.com',
    'a.@b.com',
    'a..b@c.com',
    'a@.com',
    `${'x'.repeat(65)}@b.com`,
  ])('rejects %j', (v) => {
    expect(isValidEmail(v)).toBe(false);
  });
});

describe('code helpers', () => {
  it('keeps only the first six digits', () => {
    expect(sanitizeCode('12a3 456789')).toBe('123456');
    expect(sanitizeCode('abc')).toBe('');
  });

  it('knows a complete code', () => {
    expect(isCompleteCode('123456')).toBe(true);
    expect(isCompleteCode('12345')).toBe(false);
    expect(isCompleteCode('12345a')).toBe(false);
  });
});

describe('secondsLeft', () => {
  it('counts down and never goes below zero', () => {
    const until = 10_000 + RESEND_COOLDOWN_SECONDS * 1000;
    expect(secondsLeft(until, 10_000)).toBe(RESEND_COOLDOWN_SECONDS);
    expect(secondsLeft(until, 10_001)).toBe(RESEND_COOLDOWN_SECONDS);
    expect(secondsLeft(until, until - 500)).toBe(1);
    expect(secondsLeft(until, until)).toBe(0);
    expect(secondsLeft(until, until + 5000)).toBe(0);
    expect(secondsLeft(null, 1)).toBe(0);
  });
});

describe('canVerifyDirectly', () => {
  it('accepts the code screen and the retryable code errors only', () => {
    expect(canVerifyDirectly({ step: 'entering_code' })).toBe(true);
    expect(canVerifyDirectly({ step: 'error', errorCode: 'EMAIL_CODE_INVALID', clientSessionId: 's' })).toBe(true);
    expect(canVerifyDirectly({ step: 'error', errorCode: 'EMAIL_VERIFY_FAILED', clientSessionId: 's' })).toBe(true);
    // A failed resend leaves no session in the SDK state: use the provider action.
    expect(canVerifyDirectly({ step: 'error', errorCode: 'EMAIL_SEND_FAILED' })).toBe(false);
    expect(canVerifyDirectly({ step: 'error', errorCode: 'EMAIL_CODE_INVALID' })).toBe(false);
    expect(canVerifyDirectly({ step: 'idle' })).toBe(false);
  });
});

describe('isBusyStep', () => {
  it('locks while a request runs and not on resting steps', () => {
    expect(isBusyStep('sending_email')).toBe(true);
    expect(isBusyStep('verifying_email_code')).toBe(true);
    expect(isBusyStep('entering_code')).toBe(false);
    expect(isBusyStep('error')).toBe(false);
    expect(isBusyStep('wallet_not_installed')).toBe(false);
  });
});

describe('busyMessageKey', () => {
  it('has a line for every busy step and none for the resting ones', () => {
    for (const step of [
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
    ]) {
      expect(isBusyStep(step)).toBe(true);
      expect(busyMessageKey(step)).not.toBeNull();
    }
    expect(busyMessageKey('entering_code')).toBeNull();
    expect(busyMessageKey('error')).toBeNull();
  });
});

describe('classifyError', () => {
  it('turns a wrong or expired code into one message', () => {
    expect(classifyError({ step: 'error', errorCode: 'EMAIL_CODE_INVALID' }, 'verify')).toBe('codeInvalid');
    expect(classifyError({ step: 'error', errorCode: 'EMAIL_CODE_EXPIRED' }, 'verify')).toBe('codeInvalid');
  });

  it('separates a send from a resend and a failed check', () => {
    const send = { step: 'error', errorCode: 'EMAIL_SEND_FAILED' };
    expect(classifyError(send, 'email')).toBe('sendFailed');
    expect(classifyError(send, 'resend')).toBe('resendFailed');
    expect(classifyError({ step: 'error', errorCode: 'EMAIL_VERIFY_FAILED' }, 'verify')).toBe('verifyFailed');
    expect(classifyError({ step: 'error', errorCode: 'SESSION_CREATE_FAILED' }, 'email')).toBe('sendFailed');
  });

  it('asks for a new code when the session of the code is gone', () => {
    expect(classifyError({ step: 'error', errorCode: 'SESSION_EXPIRED' }, 'verify')).toBe('codeInvalid');
    expect(classifyError({ step: 'error', errorCode: 'SESSION_EXPIRED' }, 'social')).toBe('generic');
  });

  it('keeps wallet, passkey and timeout apart', () => {
    expect(classifyError({ step: 'error', errorCode: 'WALLET_CONNECT_FAILED' }, 'wallet')).toBe('walletFailed');
    expect(classifyError({ step: 'error', errorCode: 'WALLET_AUTH_FAILED' }, null)).toBe('walletFailed');
    expect(classifyError({ step: 'error', errorCode: 'PASSKEY_FAILED' }, 'passkey')).toBe('passkeyFailed');
    expect(classifyError({ step: 'error', errorCode: 'LOGIN_TIMEOUT' }, 'social')).toBe('timeout');
    expect(classifyError({ step: 'error', errorCode: 'AUTH_FAILED' }, 'social')).toBe('generic');
    expect(classifyError({ step: 'error', errorCode: 'UNEXPECTED_ERROR' }, null)).toBe('generic');
  });
});

describe('loginReducer', () => {
  const onCode: LoginUiState = { view: 'code', error: null };

  it('moves to the code screen when the code is sent', () => {
    expect(loginReducer(INITIAL_LOGIN_UI, { type: 'auth', state: { step: 'entering_code' }, intent: 'email' })).toEqual({
      view: 'code',
      error: null,
    });
  });

  it('BUG-022: a wrong code stays on the code screen with the translated key', () => {
    const next = loginReducer(onCode, {
      type: 'auth',
      state: { step: 'error', errorCode: 'EMAIL_CODE_INVALID', previousStep: 'verifying_email_code' },
      intent: 'verify',
    });
    expect(next).toEqual({ view: 'code', error: 'codeInvalid' });
  });

  it('BUG-022: any failure of a verify or resend keeps the code screen', () => {
    for (const intent of ['verify', 'resend'] as const) {
      const next = loginReducer(onCode, {
        type: 'auth',
        state: { step: 'error', errorCode: 'AUTH_FAILED' },
        intent,
      });
      expect(next.view).toBe('code');
      expect(next.error).not.toBeNull();
    }
  });

  it('BUG-010: a rejected first send stays on the email screen', () => {
    const next = loginReducer(INITIAL_LOGIN_UI, {
      type: 'auth',
      state: { step: 'error', errorCode: 'EMAIL_SEND_FAILED' },
      intent: 'email',
    });
    expect(next).toEqual({ view: 'methods', error: 'sendFailed' });
  });

  it('BUG-011: navigating clears the error in every direction', () => {
    const wallets = loginReducer(
      { view: 'methods', error: 'sendFailed' },
      { type: 'navigate', view: 'wallets' },
    );
    expect(wallets).toEqual({ view: 'wallets', error: null });

    const notInstalled = loginReducer(wallets, {
      type: 'auth',
      state: { step: 'wallet_not_installed' },
      intent: 'wallet',
    });
    expect(notInstalled).toEqual({ view: 'wallets', error: 'walletNotInstalled' });

    const back = loginReducer(notInstalled, { type: 'navigate', view: 'methods' });
    expect(back).toEqual({ view: 'methods', error: null });
  });

  it('BUG-011: the idle step the SDK emits after cancelling does not bring an error back', () => {
    const after = loginReducer({ view: 'methods', error: null }, { type: 'auth', state: { step: 'idle' }, intent: null });
    expect(after.error).toBeNull();
  });

  it('clears the error when a new request starts', () => {
    const next = loginReducer(
      { view: 'code', error: 'codeInvalid' },
      { type: 'auth', state: { step: 'verifying_email_code' }, intent: 'verify' },
    );
    expect(next).toEqual({ view: 'code', error: null });
  });

  it('returns the same object when nothing changes', () => {
    const idle = loginReducer(INITIAL_LOGIN_UI, { type: 'auth', state: { step: 'idle' }, intent: null });
    expect(idle).toBe(INITIAL_LOGIN_UI);
  });
});
