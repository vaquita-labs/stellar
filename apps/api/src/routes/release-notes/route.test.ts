import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const note = {
  id: 2,
  title: 'Ya puedes depositar en Bolivia con QR',
  body: 'Cuerpo en español',
  translations: { en: { title: 'Deposit in Bolivia with QR', body: 'English body' } },
  language: 'es',
  publishedAt: '2026-12-01T00:00:00.000Z',
  imageIds: [],
};
const untranslated = { ...note, id: 1, title: 'Bridge de USDC', translations: {} };

vi.mock('@vaquita/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getProfile: vi.fn(async () => ({ profileData: { id: 7, language: 'en' } })),
    getUnseenReleaseNote: vi.fn(async () => note),
    getRecentReleaseNotes: vi.fn(async () => [note, untranslated]),
  };
});

const { issueSessionToken } = await import('../../lib/walletAuth');
const shared = await import('@vaquita/shared');
const { default: releaseNotesRouter } = await import('./route');

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

let base: string;
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use('/release-notes', releaseNotesRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const latest = async (query = '') => {
  const res = await fetch(`${base}/release-notes/latest${query}`, {
    headers: { Authorization: `Bearer ${issueSessionToken(WALLET).token}` },
  });
  return { status: res.status, body: (await res.json()) as { data: { note: typeof note | null; notes: (typeof note)[] } } };
};

describe('GET /release-notes/latest', () => {
  it('requires the session', async () => {
    expect((await fetch(`${base}/release-notes/latest`)).status).toBe(401);
  });

  it('tells which language each note is in: the profile language when translated, the source otherwise', async () => {
    const { status, body } = await latest();
    expect(status).toBe(200);
    expect(body.data.note).toMatchObject({ title: 'Deposit in Bolivia with QR', language: 'en' });
    expect(body.data.notes.map((n) => [n.id, n.language])).toEqual([
      [2, 'en'],
      [1, 'es'], // no English text yet: the client must not show it to an English reader
    ]);
  });

  it('honours ?lang= over the profile language, and falls back to the source for one with no text', async () => {
    expect((await latest('?lang=es')).body.data.note).toMatchObject({ language: 'es', title: note.title });
    expect((await latest('?lang=pt')).body.data.note).toMatchObject({ language: 'es' });
    expect((await latest('?lang=it')).body.data.note?.language).toBeDefined();
    expect(vi.mocked(shared.getRecentReleaseNotes)).toHaveBeenCalled();
  });
});
