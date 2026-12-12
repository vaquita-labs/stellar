import { type PollarLanguage, transactionErrorMessage } from '@pollar/core';
import type { TFunction } from 'i18next';
import { recoveryErrorKind } from './walletRecoveryError';

const codeOf = (err: unknown): string | null => {
  if (typeof err !== 'object' || err === null) return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
};

/**
 * The sentence to show for an error from the wallet's recovery or approval
 * flows. Never the provider's own words: not its name, not its status, not a
 * raw `message`. Known codes get the SDK's translated sentence, a wrong or
 * expired email code gets ours, and everything else the SDK's generic one. The
 * raw error stays in the console for support.
 */
export function walletErrorText(err: unknown, language: PollarLanguage, t: TFunction): string {
  const kind = recoveryErrorKind(err);
  if (kind) {
    return kind === 'otp-invalid'
      ? t('walletRecovery.errors.otpInvalid', 'The code is not valid or has expired. Request a new one.')
      : t('walletRecovery.errors.providerRefused', 'The wallet provider could not complete the request. Please try again.');
  }
  // `details` is null on purpose: `transactionErrorMessage` would print it when it is not a code.
  return transactionErrorMessage(codeOf(err), null, language);
}
