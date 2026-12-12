import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

vi.mock('../../lib/walletAuth', () => ({
  requireSessionWallet: (req: { headers: Record<string, string> }, res: any, next: () => void) => {
    if (!req.headers.authorization) return res.status(401).json({ status: 'error' });
    res.locals.sessionWallet = WALLET;
    next();
  },
  getSessionWallet: (res: { locals: { sessionWallet: string } }) => res.locals.sessionWallet,
}));
vi.mock('../../lib/walletBalanceRefresh', () => ({ refreshWalletBalanceAfterEvent: vi.fn() }));

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, listReceivedWalletTransfers: vi.fn() };
});

const { listReceivedWalletTransfers } = await import('@vaquita/shared');
const { default: router } = await import('./route');

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/wallet-transfers', router);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

describe('GET /wallet-transfers/received', () => {
  it('401s without a session', async () => {
    const res = await fetch(`${base}/wallet-transfers/received`);
    expect(res.status).toBe(401);
    expect(listReceivedWalletTransfers).not.toHaveBeenCalled();
  });

  it('asks for the session wallet only and returns its transfers', async () => {
    const transfers = [
      { id: '1', amount: 0.5, senderAddress: 'GSEND', senderNickname: 'ana', transactionHash: 'h', confirmedAt: 1 },
    ];
    vi.mocked(listReceivedWalletTransfers).mockResolvedValue({ data: transfers, error: null });
    const res = await fetch(`${base}/wallet-transfers/received`, { headers: { authorization: 'Bearer x' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'success', data: { transfers } });
    expect(vi.mocked(listReceivedWalletTransfers).mock.calls[0]?.[1]).toBe(WALLET);
  });

  it('500s when the read fails', async () => {
    vi.mocked(listReceivedWalletTransfers).mockResolvedValue({ data: [], error: new Error('x') });
    const res = await fetch(`${base}/wallet-transfers/received`, { headers: { authorization: 'Bearer x' } });
    expect(res.status).toBe(500);
  });
});
