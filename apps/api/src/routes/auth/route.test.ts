import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const revokeSessionToken = vi.fn(async (_token: string | null) => {});
vi.mock('../../lib/walletAuth', () => ({
  buildAuthChallenge: vi.fn(),
  isValidWalletAddress: vi.fn(() => true),
  issueSessionToken: vi.fn(),
  verifyAuthChallenge: vi.fn(),
  revokeSessionToken: (token: string | null) => revokeSessionToken(token),
}));

const { default: authRouter } = await import('./route');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: object }).log = { info: vi.fn(), warn: vi.fn() };
  next();
});
app.use('/auth', authRouter);

let server: ReturnType<typeof app.listen>;
let base = '';
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe('POST /auth/logout', () => {
  it('revokes the bearer token and answers 200', async () => {
    revokeSessionToken.mockClear();
    const res = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Authorization: 'Bearer abc.def.ghi' } });
    expect(res.status).toBe(200);
    expect(revokeSessionToken).toHaveBeenCalledWith('abc.def.ghi');
  });

  it('answers 200 without a token too', async () => {
    revokeSessionToken.mockClear();
    const res = await fetch(`${base}/auth/logout`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(revokeSessionToken).toHaveBeenCalledWith(null);
  });

  it('answers 200 even when revoking fails', async () => {
    revokeSessionToken.mockRejectedValueOnce(new Error('db down'));
    const res = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Authorization: 'Bearer x' } });
    expect(res.status).toBe(200);
  });
});
