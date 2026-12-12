import { describe, expect, it } from 'vitest';
import {
  SavedWalletApiError,
  profileFieldErrorKey,
  savedWalletErrorKey,
  translateProfileFieldError,
  translateSavedWalletError,
} from './apiErrorMessages';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import pt from '../i18n/locales/pt.json';

const get = (obj: unknown, path: string) =>
  path.split('.').reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);

describe('profileFieldErrorKey', () => {
  it('maps a known code to its key', () => {
    expect(profileFieldErrorKey('invalid_email')).toBe('profilePages.edit.errors.invalid_email');
  });
  it('falls back to generic for unknown or missing codes', () => {
    expect(profileFieldErrorKey('???')).toBe('profilePages.edit.errors.generic');
    expect(profileFieldErrorKey(null)).toBe('profilePages.edit.errors.generic');
    expect(profileFieldErrorKey(undefined)).toBe('profilePages.edit.errors.generic');
  });
  it('never returns raw text, only the translated key output', () => {
    const t = (k: string) => `T(${k})`;
    expect(translateProfileFieldError(t, 'nickname_taken')).toBe('T(profilePages.edit.errors.nickname_taken)');
  });
});

describe('savedWalletErrorKey', () => {
  it('distinguishes an existing vaquitag from an existing wallet', () => {
    expect(savedWalletErrorKey('already_saved', '@other')).toEqual({
      key: 'withdraw.addWallet.errors.already_saved_vaquitag',
      options: { label: '@other' },
    });
    expect(savedWalletErrorKey('already_saved', 'Binance').key).toBe('withdraw.addWallet.errors.already_saved_wallet');
    expect(savedWalletErrorKey('already_saved').key).toBe('withdraw.addWallet.errors.already_saved');
  });
  it('falls back to generic', () => {
    expect(savedWalletErrorKey(undefined).key).toBe('withdraw.addWallet.errors.generic');
    expect(translateSavedWalletError((k) => k, new Error('Request failed'))).toBe('withdraw.addWallet.errors.generic');
    expect(translateSavedWalletError((k) => k, new SavedWalletApiError('x', 'memo_too_long'))).toBe(
      'withdraw.addWallet.errors.memo_too_long',
    );
  });
});

describe('locale coverage', () => {
  const keys = [
    ...[
      'nickname_required', 'nickname_invalid_format', 'nickname_not_allowed', 'nickname_taken',
      'email_required', 'email_too_long', 'invalid_email', 'email_taken', 'generic',
    ].map((c) => `profilePages.edit.errors.${c}`),
    ...[
      'label_required', 'label_too_long', 'address_required', 'address_too_long', 'address_has_spaces',
      'memo_too_long', 'network_required', 'network_unsupported', 'already_saved', 'already_saved_vaquitag',
      'already_saved_wallet', 'not_found', 'profile_not_found', 'generic',
    ].map((c) => `withdraw.addWallet.errors.${c}`),
  ];
  it.each([['en', en], ['es', es], ['pt', pt]])('%s has every code translated', (_n, locale) => {
    for (const k of keys) expect(typeof get(locale, k), k).toBe('string');
  });
});
