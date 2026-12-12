import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getProfile: vi.fn(async () => ({ success: true, profileData: { id: 7 } })),
    createSavedWallet: vi.fn(),
    findActiveSavedWallet: vi.fn(),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: savedRouter } = await import('./saved.route');

const createSavedWallet = vi.mocked(shared.createSavedWallet);
const findActiveSavedWallet = vi.mocked(shared.findActiveSavedWallet);

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ADDRESS = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/wallets/saved', savedRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  vi.clearAllMocks();
});

const post = (body: unknown) =>
  fetch(`${base}/wallets/saved`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${issueSessionToken(WALLET).token}` },
    body: JSON.stringify(body),
  });

type ErrBody = { status: string; message: string; errors?: { code?: string; existingLabel?: string | null } };

describe('POST /wallets/saved error codes', () => {
  const valid = { label: 'Mine', address: ADDRESS, network: 'stellar-testnet' };

  it.each([
    [{ ...valid, label: '' }, 'label_required'],
    [{ ...valid, label: 'x'.repeat(61) }, 'label_too_long'],
    [{ ...valid, address: '' }, 'address_required'],
    [{ ...valid, address: 'a'.repeat(129) }, 'address_too_long'],
    [{ ...valid, address: 'G A' }, 'address_has_spaces'],
    [{ ...valid, memo: 'm'.repeat(65) }, 'memo_too_long'],
    [{ ...valid, network: '' }, 'network_required'],
    [{ ...valid, network: 'nope-chain' }, 'network_unsupported'],
  ])('validation %# answers 400 with code %s', async (body, code) => {
    const res = await post(body);
    const json = (await res.json()) as ErrBody;
    expect(res.status).toBe(400);
    expect(json.errors?.code).toBe(code);
    expect(typeof json.message).toBe('string');
  });

  it('answers 409 already_saved with the label the address is stored under', async () => {
    createSavedWallet.mockRejectedValue({ code: 'P2002' });
    findActiveSavedWallet.mockResolvedValue({ label: '@other' } as never);

    const res = await post(valid);
    const json = (await res.json()) as ErrBody;

    expect(res.status).toBe(409);
    expect(json.message).toBe('You already saved that address for this network.');
    expect(json.errors).toEqual({ code: 'already_saved', existingLabel: '@other' });
    expect(findActiveSavedWallet).toHaveBeenCalledWith(7, ADDRESS, 'stellar-testnet');
  });

  it('still answers the 409 when the existing row cannot be read', async () => {
    createSavedWallet.mockRejectedValue({ code: 'P2002' });
    findActiveSavedWallet.mockRejectedValue(new Error('db down'));

    const res = await post(valid);
    const json = (await res.json()) as ErrBody;

    expect(res.status).toBe(409);
    expect(json.errors).toEqual({ code: 'already_saved', existingLabel: null });
  });
});
