import type { RampRoute } from '@pollar/core';
import { describe, expect, it } from 'vitest';
import { appRoutesForCountry, isStellarUsdcRoute, rampCountryCodes } from './rampCountries';

/** A real route carries more fields; only the fiat side matters here. */
const route = (country: string, currency: string, asset: { chain: string; code: string } = { chain: 'STELLAR', code: 'USDC' }) =>
  ({ fiat: { country, currency, rail: 'QR' }, asset, legs: [] }) as unknown as RampRoute;

describe('rampCountryCodes', () => {
  it('keeps the countries the routes reach, so a listed corridor can open', () => {
    expect(rampCountryCodes([route('BO', 'BOB'), route('BR', 'BRL')])).toEqual(['BO', 'BR']);
  });

  it('matches a code the provider wrote in lowercase', () => {
    // The picker compares against upper-case 'BO': without normalizing, a 'bo'
    // from the provider would switch off a corridor that is enabled.
    expect(rampCountryCodes([route(' bo ', 'BOB')])).toEqual(['BO']);
  });

  it('yields nothing when there is no route at all', () => {
    // Testnet, where the corridor does not exist. Empty means everything off.
    expect(rampCountryCodes([])).toEqual([]);
  });

  it('yields nothing when there was no response to read', () => {
    expect(rampCountryCodes(undefined)).toEqual([]);
    expect(rampCountryCodes(null)).toEqual([]);
  });

  it('drops routes with no usable country instead of enabling an empty one', () => {
    expect(rampCountryCodes([route('', 'BOB'), route('   ', 'BOB')])).toEqual([]);
  });

  it('lists a country once even if several routes reach it', () => {
    expect(rampCountryCodes([route('BO', 'BOB'), route('bo', 'BOB')])).toEqual(['BO']);
  });
});

describe('what the app can really complete', () => {
  it('only counts routes that move USDC on Stellar', () => {
    expect(isStellarUsdcRoute(route('BO', 'BOB'))).toBe(true);
    expect(isStellarUsdcRoute(route('PE', 'PEN', { chain: 'STELLAR', code: 'usdc' }))).toBe(true);
    expect(isStellarUsdcRoute(route('PE', 'PEN', { chain: 'POLYGON', code: 'USDC' }))).toBe(false);
    expect(isStellarUsdcRoute(route('PE', 'PEN', { chain: 'STELLAR', code: 'XLM' }))).toBe(false);
  });

  it('does not offer a country whose only route the app cannot use (the Peru dead end)', () => {
    const routes = [route('BO', 'BOB'), route('PE', 'PEN', { chain: 'POLYGON', code: 'USDC' })];
    expect(rampCountryCodes(routes)).toEqual(['BO']);
  });

  it('offers exactly the countries the deposit screen finds a route for', () => {
    const routes = [route('BR', 'BRL'), route('PE', 'PEN', { chain: 'ETHEREUM', code: 'USDT' }), route('bo', 'BOB')];
    for (const code of ['BR', 'PE', 'BO', 'CO']) {
      expect(appRoutesForCountry(routes, code).length > 0).toBe(rampCountryCodes(routes).includes(code));
    }
  });
});
