import { afterEach, describe, expect, it, vi } from 'vitest';
import { DATE_SHORT, formatCalendarDate, formatDate } from './dates';

describe('formatCalendarDate', () => {
  it('writes the legal date in the app language', () => {
    expect(formatCalendarDate('2026-08-25', 'es')).toBe('25 de agosto de 2026');
    expect(formatCalendarDate('2026-08-25', 'pt')).toBe('25 de agosto de 2026');
    expect(formatCalendarDate('2026-08-25', 'en')).toBe('August 25, 2026');
  });

  it('shows the same day west of UTC (UTC-4), where new Date() would give the 24th', () => {
    const original = process.env.TZ;
    process.env.TZ = 'America/La_Paz';
    try {
      // The bug: midnight UTC read in a UTC-4 timezone is the evening before.
      expect(new Date('2026-08-25').getDate()).toBe(24);
      expect(formatCalendarDate('2026-08-25', 'es')).toBe('25 de agosto de 2026');
      expect(formatCalendarDate('2026-08-25', 'en')).toBe('August 25, 2026');
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('leaves what is not a calendar date as it came', () => {
    expect(formatCalendarDate('soon', 'es')).toBe('soon');
    expect(formatCalendarDate('2026-02-31', 'es')).toBe('2026-02-31');
  });

  it('falls back to English for a language Intl does not know', () => {
    expect(formatCalendarDate('2026-08-25', 'xx-invalid-')).toBe('August 25, 2026');
    expect(formatCalendarDate('2026-08-25', '')).toBe('August 25, 2026');
  });
});

describe('formatDate', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('follows the app language, not English', () => {
    const at = new Date('2026-12-11T15:00:00Z');
    expect(formatDate(at, 'es', { ...DATE_SHORT, timeZone: 'UTC' })).toMatch(/11 dic/i);
    expect(formatDate(at, 'pt', { ...DATE_SHORT, timeZone: 'UTC' })).toMatch(/11 de dez/i);
    expect(formatDate(at, 'en', { ...DATE_SHORT, timeZone: 'UTC' })).toBe('Dec 11, 2026');
  });

  it('accepts ISO strings and timestamps', () => {
    const opts = { ...DATE_SHORT, timeZone: 'UTC' };
    expect(formatDate('2026-12-11T15:00:00Z', 'en', opts)).toBe('Dec 11, 2026');
    expect(formatDate(Date.UTC(2026, 11, 11, 15), 'en', opts)).toBe('Dec 11, 2026');
  });

  it('handles empty and invalid input', () => {
    expect(formatDate(undefined, 'es')).toBe('');
    expect(formatDate('', 'es')).toBe('');
    expect(formatDate('garbage', 'es')).toBe('garbage');
  });
});
