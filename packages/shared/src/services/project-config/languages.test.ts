import type { Config } from '@vaquita/db';
import { describe, expect, it } from 'vitest';
import { APP_LANGUAGES, resolveProfileLanguage, toAppLanguage } from '../releaseNotes';
import { toProjectConfig } from './helpers';

const config = (languages: unknown) =>
  ({ networkName: 'Stellar', type: 'mainnet', languages, currencies: [], depositPlatforms: [] }) as unknown as Config;

describe('languages the project config offers', () => {
  it('drops a language the app has no texts for (Italiano), keeps the shipped ones in order', () => {
    const out = toProjectConfig(
      config([
        { id: 'es', label: 'Español' },
        { id: 'en', label: 'English' },
        { id: 'pt', label: 'Português' },
        { id: 'it', label: 'Italiano', hint: 'Italia' },
      ]),
      [],
    );
    expect(out.languages.map((l) => l.id)).toEqual(['es', 'en', 'pt']);
  });

  it('only ever offers what the shared constant ships', () => {
    const out = toProjectConfig(config(['fr', 'de', 'it', ...APP_LANGUAGES].map((id) => ({ id, label: id }))), []);
    expect(out.languages.map((l) => l.id)).toEqual([...APP_LANGUAGES]);
  });
});

describe('profile language on read', () => {
  it('keeps a shipped language (a regional variant resolves to its language)', () => {
    expect(resolveProfileLanguage('es')).toBe('es');
    expect(resolveProfileLanguage('pt-BR')).toBe('pt');
    expect(toAppLanguage('pt-BR')).toBe('pt');
  });

  it('turns an unsupported stored language into a supported one', () => {
    expect(resolveProfileLanguage('it')).toBe('en');
    expect(APP_LANGUAGES as readonly string[]).toContain(resolveProfileLanguage('fr'));
  });

  it('leaves "no language chosen" empty so the client keeps choosing from the device', () => {
    expect(resolveProfileLanguage(null)).toBe('');
    expect(resolveProfileLanguage(undefined)).toBe('');
    expect(resolveProfileLanguage('')).toBe('');
  });
});
