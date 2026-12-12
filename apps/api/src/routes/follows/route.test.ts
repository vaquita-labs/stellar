import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getNetworkName: vi.fn(async () => 'Stellar'),
    searchFriends: vi.fn(async () => ({ results: [] })),
    getFollowCounts: vi.fn(async () => ({ following: 0, followers: 0 })),
    getFollowingWallets: vi.fn(async () => ({ following: [] })),
    listFollowing: vi.fn(async () => ({ results: [] })),
    listFollowers: vi.fn(async () => ({ results: [] })),
    getFriendSuggestions: vi.fn(async () => ({ suggestions: [] })),
    dismissFriendSuggestion: vi.fn(async () => ({ success: true })),
    followProfile: vi.fn(async () => ({ success: true, following: true })),
    unfollowProfile: vi.fn(async () => undefined),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: followsRouter } = await import('./route');

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const OTHER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/follows', followsRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const call = (method: string, path: string, token: string | null, body?: unknown) =>
  fetch(`${base}/follows/wallet/${WALLET}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const ROUTES: Array<[string, string, unknown?]> = [
  ['GET', '/search?q=ab'],
  ['GET', '/counts'],
  ['GET', '/following'],
  ['GET', '/following/list'],
  ['GET', '/followers/list'],
  ['GET', '/suggestions'],
  ['POST', '/suggestions/dismiss', { targetWallet: OTHER }],
  ['POST', '/follow', { targetWallet: OTHER }],
  ['DELETE', `/follow/${OTHER}`],
];

describe.each(ROUTES)('%s /follows/wallet/:wallet%s', (method, path, body) => {
  it('answers 401 without a token and 403 with another wallet token, touching nothing', async () => {
    expect((await call(method, path, null, body)).status).toBe(401);
    expect((await call(method, path, issueSessionToken(OTHER).token, body)).status).toBe(403);
    expect(vi.mocked(shared.followProfile)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.unfollowProfile)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.getFollowCounts)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.searchFriends)).not.toHaveBeenCalled();
  });

  it('answers 200 to the wallet owner', async () => {
    expect((await call(method, path, issueSessionToken(WALLET).token, body)).status).toBe(200);
  });
});
