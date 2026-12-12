import { describe, expect, it } from 'vitest';
import { isOtpInvalidMessage, recoveryErrorKind } from './walletRecoveryError';

const refused = (message: string) => ({ code: 'SDK_COSIGN_TURNKEY_REJECTED', body: { message }, message: 'x' });

describe('recoveryErrorKind', () => {
  it('detects an expired/invalid OTP from the provider message', () => {
    expect(
      recoveryErrorKind(refused('turnkey: the OTP code has either expired or is invalid (status=401)')),
    ).toBe('otp-invalid');
  });
  it('treats any other provider refusal as generic, never as OTP', () => {
    expect(recoveryErrorKind(refused('turnkey: rate limited (status=429)'))).toBe('provider-refused');
    expect(recoveryErrorKind(refused('invalid signature'))).toBe('provider-refused');
  });
  it('ignores errors that are not provider refusals', () => {
    expect(recoveryErrorKind(new Error('boom'))).toBeNull();
    expect(recoveryErrorKind({ code: 'OTHER', body: { message: 'OTP expired' } })).toBeNull();
    expect(recoveryErrorKind(null)).toBeNull();
  });
});

describe('isOtpInvalidMessage', () => {
  it('needs both OTP and expired/invalid', () => {
    expect(isOtpInvalidMessage('OTP code is invalid')).toBe(true);
    expect(isOtpInvalidMessage('the OTP was sent')).toBe(false);
    expect(isOtpInvalidMessage('token expired')).toBe(false);
  });
});
