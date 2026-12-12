import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { walletErrorText } from './walletErrorText';

const t = ((_key: string, fallback: string) => fallback) as unknown as TFunction;
const apiError = (code: string, message: string) => ({ name: 'PollarApiError', code, message: code, body: { message } });

const FORBIDDEN = /turnkey|status=|provider refused|rechaz|pollar|\(status/i;

describe('walletErrorText (BUG-032: no raw provider text on screen)', () => {
  it('a wrong code reads as ours, in every language of the SDK fallback', () => {
    const text = walletErrorText(apiError('SDK_COSIGN_TURNKEY_REJECTED', 'turnkey: Invalid OTP code (status=400)'), 'es', t);
    expect(text).toBe('The code is not valid or has expired. Request a new one.');
  });

  it('a provider refusal that is not about the code is generic and clean', () => {
    const text = walletErrorText(apiError('SDK_COSIGN_TURNKEY_REJECTED', 'turnkey: rate limited (status=429)'), 'es', t);
    expect(text).not.toMatch(FORBIDDEN);
  });

  it('an unknown error never prints its own message', () => {
    for (const err of [
      new Error('turnkey: boom (status=500)'),
      apiError('SDK_SOMETHING_NEW', 'turnkey: Invalid signature (status=401)'),
      { code: 'X', message: 'turnkey says no (status=403)' },
      'turnkey: raw string (status=400)',
      null,
    ]) {
      for (const language of ['en', 'es', 'pt'] as const) {
        expect(walletErrorText(err, language, t)).not.toMatch(FORBIDDEN);
      }
    }
  });
});
