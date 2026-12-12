import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getProfile: vi.fn(async () => ({ success: true, profileData: { id: 1 } })),
    getNetworkName: vi.fn(async () => 'Stellar'),
    getProjectConfig: vi.fn(async () => ({
      languages: [
        { id: 'es', label: 'Español' },
        { id: 'en', label: 'English' },
        { id: 'it', label: 'Italiano' },
      ],
      currencies: [{ id: 'usd', label: 'USD' }],
    })),
    getRewardsData: vi.fn(async () => ({ success: true, rewards: [{ name: 'daily', amount: 5 }] })),
    toProfileRewardsResponseDTO: vi.fn(async () => ({ rewards: [] })),
    toProfileExperienceResponseDTO: vi.fn(async () => ({ experience: 1 })),
    toProfileStreakResponseDTO: vi.fn(async () => ({ streak: 1 })),
    toProfileMapObjectsResponseDTO: vi.fn(async () => ({ objects: [] })),
    toProfileMapObjectsAvailableResponseDTO: vi.fn(async () => ({ objects: [] })),
  };
});

const shared = await import('@vaquita/shared');
const { issueSessionToken } = await import('../../lib/walletAuth');
const { default: profileRouter } = await import('./route');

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
  app.use('/profile', profileRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const get = (path: string, token: string | null) =>
  fetch(`${base}/profile/wallet/${WALLET}${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);

// Owner-only: the web only ever reads these for the signed-in wallet.
describe.each(['/daily-check', '/rewards', '/map-objects-available'])('GET /profile/wallet/:wallet%s', (path) => {
  it('answers 401 without a token and 403 with another wallet token, without reading the profile', async () => {
    expect((await get(path, null)).status).toBe(401);
    expect((await get(path, issueSessionToken(OTHER).token)).status).toBe(403);
    expect(vi.mocked(shared.getProfile)).not.toHaveBeenCalled();
  });

  it('answers 200 to the wallet owner', async () => {
    expect((await get(path, issueSessionToken(WALLET).token)).status).toBe(200);
  });
});

// Public on purpose: the leaderboard and other users' maps read these for someone else.
describe.each(['/experience', '/streak', '/map-objects'])('GET /profile/wallet/:wallet%s', (path) => {
  it('stays readable without a session', async () => {
    expect((await get(path, null)).status).toBe(200);
  });
});

describe('PATCH /profile/wallet/:wallet/preferences', () => {
  const patch = (body: unknown, token: string | null) =>
    fetch(`${base}/profile/wallet/${WALLET}/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

  it('refuses a language the app does not ship, even if the config still lists it (Italiano)', async () => {
    const res = await patch({ language: 'it' }, issueSessionToken(WALLET).token);
    expect(res.status).toBe(400);
    expect(vi.mocked(shared.getProfile)).not.toHaveBeenCalled();
  });
});
