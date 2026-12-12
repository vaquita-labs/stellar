import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getNetworkName: vi.fn(async () => 'Stellar'),
    getExploreFeed: vi.fn(async () => ({ rows: [], total: 0, limit: 10, offset: 0, hasMore: false })),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: exploreRouter } = await import('./route');

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const OTHER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/explore', exploreRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const get = (token: string | null) =>
  fetch(`${base}/explore/wallet/${WALLET}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);

describe('GET /explore/wallet/:wallet', () => {
  it('is the viewer own feed: 401 without a token, 403 with another wallet token', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get(issueSessionToken(OTHER).token)).status).toBe(403);
    expect(vi.mocked(shared.getExploreFeed)).not.toHaveBeenCalled();
  });

  it('answers 200 to the wallet owner', async () => {
    expect((await get(issueSessionToken(WALLET).token)).status).toBe(200);
  });
});
