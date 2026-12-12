import { describe, expect, it } from 'vitest';
import { partitionSavedWallets, showNoWalletsNotice } from './savedWalletLists';

const w = (address: string) => ({ id: address, address });

describe('partitionSavedWallets', () => {
  const wallets = [w('GA'), w('GB'), w('GC'), w('GD')];
  const nicknames = new Map<string, string | null>([
    ['GA', 'ana'],
    ['GB', null],
    ['GC', ''],
  ]);

  it('separates vaquitags from plain wallets by resolved address', () => {
    const { usernameWallets, addressWallets } = partitionSavedWallets(wallets, nicknames);
    expect(usernameWallets.map((x) => x.address)).toEqual(['GA']);
    expect(addressWallets.map((x) => x.address)).toEqual(['GB']);
  });

  it('keeps unresolved addresses out of both lists', () => {
    const { usernameWallets, addressWallets } = partitionSavedWallets(wallets, nicknames);
    const all = [...usernameWallets, ...addressWallets].map((x) => x.address);
    expect(all).not.toContain('GD');
    expect(all).not.toContain('GC');
  });
});

describe('showNoWalletsNotice', () => {
  it('shows only when nothing is saved and nothing is loading', () => {
    expect(showNoWalletsNotice({ addressCount: 0, usernameCount: 0, loading: false })).toBe(true);
  });
  it('hides when only a vaquitag is saved', () => {
    expect(showNoWalletsNotice({ addressCount: 0, usernameCount: 1, loading: false })).toBe(false);
  });
  it('hides when only a wallet is saved', () => {
    expect(showNoWalletsNotice({ addressCount: 1, usernameCount: 0, loading: false })).toBe(false);
  });
  it('hides while loading', () => {
    expect(showNoWalletsNotice({ addressCount: 0, usernameCount: 0, loading: true })).toBe(false);
  });
});
