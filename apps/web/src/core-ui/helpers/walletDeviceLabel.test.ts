import { describe, expect, it } from 'vitest';
import { knownDeviceLabelKey } from './walletDeviceLabel';

describe('knownDeviceLabelKey (BUG-044)', () => {
  it('maps the labels the provider sends, whatever their casing', () => {
    expect(knownDeviceLabelKey('onboarding device')).toBe('walletRecovery.deviceLabels.onboarding');
    expect(knownDeviceLabelKey('Onboarding Device')).toBe('walletRecovery.deviceLabels.onboarding');
    expect(knownDeviceLabelKey('Recovered by email')).toBe('walletRecovery.deviceLabels.email');
    expect(knownDeviceLabelKey(' Recovered  with a passkey ')).toBe('walletRecovery.deviceLabels.passkey');
  });

  it('leaves any other name alone', () => {
    expect(knownDeviceLabelKey("Ale's iPhone")).toBeNull();
    expect(knownDeviceLabelKey('')).toBeNull();
    expect(knownDeviceLabelKey(null)).toBeNull();
    expect(knownDeviceLabelKey(undefined)).toBeNull();
  });
});
