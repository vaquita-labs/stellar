import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pollar/core', () => ({ isWalletNotReady: () => false }));
vi.mock('@/core-ui/config/clientEnv', () => ({ clientEnv: { NEXT_PUBLIC_SERVICES_URL: 'https://api.test' } }));
vi.mock('@/core-ui/stores/wallet-recovery', () => ({ useWalletRecoveryStore: { getState: () => ({}) } }));
vi.mock('@/core-ui/stores/signing-intent', () => ({ declareSigningIntent: vi.fn() }));
vi.mock('./wallet/adapters/pollar-adapter', () => ({ getPollarBinding: () => null }));
vi.mock('./walletReady', () => ({
  ensureWalletAddress: vi.fn(),
  isDeviceNotEnrolled: vi.fn(),
  isWalletRecoveryRequired: vi.fn(),
  sessionSigningBlocked: vi.fn(),
  waitForWalletReady: vi.fn(),
  WalletNotReadyError: class extends Error {},
  WalletRecoveryRequiredError: class extends Error {},
}));

const store = new Map<string, string>();
const { revokeWalletSession } = await import('./walletSession');

beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('revokeWalletSession', () => {
  it('posts the stored token to the logout endpoint, even one inside the renew margin', () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    store.set(
      'vaquita-wallet-session',
      JSON.stringify({ walletAddress: 'G1', token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 5 }),
    );
    revokeWalletSession();
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/v1/auth/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      keepalive: true,
    });
  });

  it('does nothing without a stored token', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    revokeWalletSession();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when the request fails or storage is corrupt', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    store.set('vaquita-wallet-session', JSON.stringify({ token: 't' }));
    expect(() => revokeWalletSession()).not.toThrow();
    store.set('vaquita-wallet-session', '{not json');
    expect(() => revokeWalletSession()).not.toThrow();
    await Promise.resolve();
  });
});
