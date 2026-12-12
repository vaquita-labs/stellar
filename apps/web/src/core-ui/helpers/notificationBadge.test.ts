import { describe, expect, it } from 'vitest';
import { notificationBadgeKey } from './notificationBadge';

const titles = { first_deposit: 'First Deposit', century_saver: 'Century Saver' };

describe('notificationBadgeKey', () => {
  it('uses the key a new notification carries', () => {
    expect(notificationBadgeKey({ params: { name: 'First Deposit', key: 'first_deposit' }, link: '' }, titles)).toBe('first_deposit');
  });

  it('reads the key from the ?badge= link of a notification stored before the param existed', () => {
    expect(
      notificationBadgeKey({ params: { name: 'First Deposit' }, link: '/profile/achievements?badge=century_saver' }, titles),
    ).toBe('century_saver');
  });

  it('matches the stored English name when only that is left (bare /profile/achievements link)', () => {
    expect(notificationBadgeKey({ params: { name: 'first deposit' }, link: '/profile/achievements' }, titles)).toBe('first_deposit');
  });

  it('gives up on a badge the app has no translation for', () => {
    expect(notificationBadgeKey({ params: { name: 'Mystery' }, link: '/profile/achievements?badge=mystery' }, titles)).toBeNull();
  });
});
