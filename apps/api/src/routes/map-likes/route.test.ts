import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getNetworkName: vi.fn(async () => 'Stellar'),
    getMapLikeCount: vi.fn(async () => 3),
    getLikedMapWallets: vi.fn(async () => []),
    likeMap: vi.fn(async () => ({ success: true, liked: true })),
    unlikeMap: vi.fn(async () => undefined),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: likesRouter } = await import('./route');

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
  app.use('/map-likes', likesRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const call = (method: string, path: string, token: string | null, body?: unknown) =>
  fetch(`${base}/map-likes/wallet/${WALLET}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

describe.each([
  ['GET', '/liked', undefined],
  ['POST', '/like', { targetWallet: OTHER }],
  ['DELETE', `/like/${OTHER}`, undefined],
] as Array<[string, string, unknown]>)('%s /map-likes/wallet/:wallet%s', (method, path, body) => {
  it('answers 401 without a token and 403 with another wallet token, touching nothing', async () => {
    expect((await call(method, path, null, body)).status).toBe(401);
    expect((await call(method, path, issueSessionToken(OTHER).token, body)).status).toBe(403);
    expect(vi.mocked(shared.likeMap)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.unlikeMap)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.getLikedMapWallets)).not.toHaveBeenCalled();
  });

  it('answers 200 to the wallet owner', async () => {
    expect((await call(method, path, issueSessionToken(WALLET).token, body)).status).toBe(200);
  });
});

describe('GET /map-likes/wallet/:wallet/count', () => {
  it('stays public: it is shown on other users profiles', async () => {
    expect((await call('GET', '/count', null)).status).toBe(200);
  });
});
