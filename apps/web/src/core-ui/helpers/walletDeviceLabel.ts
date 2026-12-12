/**
 * The provider names a wallet's devices in English ("onboarding device",
 * "Recovered by email"). The ones it is known to send map to a translation key;
 * anything else is a name the user or another app chose and is shown as it is.
 */
const KNOWN_LABEL_KEYS: Record<string, string> = {
  'onboarding device': 'walletRecovery.deviceLabels.onboarding',
  'recovered by email': 'walletRecovery.deviceLabels.email',
  'recovered with a passkey': 'walletRecovery.deviceLabels.passkey',
};

/** The translation key for a label the provider is known to send, else null. */
export function knownDeviceLabelKey(label: string | null | undefined): string | null {
  if (!label) return null;
  return KNOWN_LABEL_KEYS[label.trim().toLowerCase().replace(/\s+/g, ' ')] ?? null;
}
