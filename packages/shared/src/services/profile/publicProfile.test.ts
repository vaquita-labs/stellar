import { describe, expect, it } from 'vitest';

import { DEFAULT_NOTIFICATION_PREFERENCES, type Profile } from '../../types';
import { toProfileResponseDTO, toPublicProfileResponseDTO } from './index';

const profile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 7,
  network_id: 0,
  email: 'someone@example.com',
  full_name: 'Some One',
  nickname: 'someone',
  wallet_address: 'GABC',
  avatar_config: null,
  onboarding_completed: true,
  tutorial_completed: true,
  home_tour_completed: false,
  crypto_savvy: true,
  language: 'es',
  currency: 'usd',
  notification_preferences: { push: false },
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '',
  ...overrides,
});

describe('toPublicProfileResponseDTO', () => {
  it('carries no private field, whatever the profile holds', () => {
    const dto = toPublicProfileResponseDTO('stellar', profile(), '2026-06');
    expect(Object.keys(dto).sort()).toEqual(
      [
        'avatarConfig',
        'createdAt',
        'cryptoSavvy',
        'homeTourCompleted',
        'legalAcceptedVersion',
        'networkName',
        'nickname',
        'onboardingCompleted',
        'tutorialCompleted',
        'walletAddress',
      ].sort(),
    );
    expect(JSON.stringify(dto)).not.toContain('someone@example.com');
    expect(JSON.stringify(dto)).not.toContain('Some One');
  });

  it('keeps who the user is and the fields the boot gates read', () => {
    const dto = toPublicProfileResponseDTO('stellar', profile(), '2026-06');
    expect(dto).toMatchObject({
      nickname: 'someone',
      walletAddress: 'GABC',
      onboardingCompleted: true,
      homeTourCompleted: false,
      legalAcceptedVersion: '2026-06',
    });
  });
});

describe('notification preferences', () => {
  it('leaves the email channel off after an address is saved and nothing else changed', () => {
    const dto = toProfileResponseDTO('stellar', profile({ notification_preferences: null }));
    expect(dto.email).toBe('someone@example.com');
    expect(dto.notificationPreferences.email).toBe(false);
    expect(DEFAULT_NOTIFICATION_PREFERENCES.email).toBe(false);
  });

  it('shows the channel on only when the user turned it on', () => {
    const dto = toProfileResponseDTO('stellar', profile({ notification_preferences: { email: true } }));
    expect(dto.notificationPreferences.email).toBe(true);
  });
});
