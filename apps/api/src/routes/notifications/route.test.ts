import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    listNotifications: vi.fn(async (walletAddress: string) => ({ walletAddress, notifications: [], unread: 0 })),
    markNotificationRead: vi.fn(async () => ({ ok: true })),
    markAllNotificationsRead: vi.fn(async () => ({ ok: true })),
    hasPushSubscription: vi.fn(async () => true),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: notificationsRouter } = await import('./route');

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
  app.use('/notifications', notificationsRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const call = (method: string, path: string, token: string | null, body?: unknown) =>
  fetch(`${base}/notifications/wallet/${WALLET}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

describe('notifications session auth', () => {
  it('GET feed: 200 with the wallet token', async () => {
    const res = await call('GET', '', issueSessionToken(WALLET).token);
    expect(res.status).toBe(200);
    expect(vi.mocked(shared.listNotifications)).toHaveBeenCalledWith(WALLET);
  });

  it('GET feed: 401 without a token', async () => {
    expect((await call('GET', '', null)).status).toBe(401);
    expect(vi.mocked(shared.listNotifications)).not.toHaveBeenCalled();
  });

  it("GET feed: 403 with another wallet's token", async () => {
    expect((await call('GET', '', issueSessionToken(OTHER).token)).status).toBe(403);
    expect(vi.mocked(shared.listNotifications)).not.toHaveBeenCalled();
  });

  it('read, read-all and push-status refuse a missing or foreign token', async () => {
    const foreign = issueSessionToken(OTHER).token;
    expect((await call('POST', '/read', null, { id: '1' })).status).toBe(401);
    expect((await call('POST', '/read', foreign, { id: '1' })).status).toBe(403);
    expect((await call('POST', '/read-all', null)).status).toBe(401);
    expect((await call('POST', '/read-all', foreign)).status).toBe(403);
    expect((await call('GET', '/push-status', null)).status).toBe(401);
    expect((await call('GET', '/push-status', foreign)).status).toBe(403);
    expect(vi.mocked(shared.markNotificationRead)).not.toHaveBeenCalled();
    expect(vi.mocked(shared.markAllNotificationsRead)).not.toHaveBeenCalled();
  });

  it('read and read-all work with the wallet token', async () => {
    const token = issueSessionToken(WALLET).token;
    expect((await call('POST', '/read', token, { id: '1' })).status).toBe(200);
    expect((await call('POST', '/read-all', token)).status).toBe(200);
    expect((await call('GET', '/push-status', token)).status).toBe(200);
  });
});
