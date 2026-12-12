import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from './index';
import { resolveLanguage } from './resolveLanguage';

describe('resolveLanguage', () => {
  it('prefers the profile when the app ships that language', () => {
    expect(resolveLanguage({ profile: 'pt', stored: 'es', browser: 'en' })).toBe('pt');
  });

  it('skips an unsupported profile language and uses the next source', () => {
    expect(resolveLanguage({ profile: 'it', stored: 'es', browser: 'en' })).toBe('es');
    expect(resolveLanguage({ profile: 'it', stored: null, browser: 'pt' })).toBe('pt');
  });

  it('falls back to English when nothing is usable', () => {
    expect(resolveLanguage({ profile: 'it', stored: 'fr' })).toBe('en');
    expect(resolveLanguage({})).toBe('en');
  });

  it('ships exactly en, es and pt', () => {
    expect([...SUPPORTED_LANGUAGES]).toEqual(['en', 'es', 'pt']);
  });
});
