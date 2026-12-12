import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ATT = '44444444-4444-4444-8444-444444444444';
const AUTHOR = 'GAUTHOR';
const IMG = Buffer.from([1, 2, 3]);

vi.mock('../../lib/walletAuth', () => ({
  requireSessionWallet: (
    req: { headers: Record<string, string | undefined> },
    res: { locals: Record<string, unknown>; status: (n: number) => { end: () => void } },
    next: () => void,
  ) => {
    const token = req.headers.authorization;
    if (!token) return res.status(401).end();
    res.locals.sessionWallet = token.replace('Bearer ', '');
    next();
  },
  getSessionWallet: (res: { locals: { sessionWallet: string } }) => res.locals.sessionWallet,
}));

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Mirrors the real rule: bytes only for the author's wallet.
    getFeedbackAttachment: vi.fn(async (_id: string, wallet: string) =>
      wallet === AUTHOR ? { contentType: 'image/png', data: IMG } : null,
    ),
  };
});

const { default: feedbackRouter } = await import('./route');

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/feedback', feedbackRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

describe('GET /feedback/attachments/:id', () => {
  it('401 without a session', async () => {
    const res = await fetch(`${base}/feedback/attachments/${ATT}`);
    expect(res.status).toBe(401);
  });

  it('404 for a session that is not the author', async () => {
    const res = await fetch(`${base}/feedback/attachments/${ATT}`, { headers: { authorization: `Bearer ${WALLET}` } });
    expect(res.status).toBe(404);
  });

  it('200 with a private cache header for the author', async () => {
    const res = await fetch(`${base}/feedback/attachments/${ATT}`, { headers: { authorization: `Bearer ${AUTHOR}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(IMG);
  });
});
