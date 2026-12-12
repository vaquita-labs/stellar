import { Account, BASE_FEE, Keypair, Networks, Operation, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// auth_challenge_nonces as Postgres keeps it: the primary key refuses a second
// redeem of the same nonce, whichever instance sends it.
const redeemed = new Map<string, { walletAddress: string; expiresAt: Date }>();
vi.mock('@vaquita/db', () => ({
  prisma: {
    authChallengeNonce: {
      create: vi.fn(async ({ data }: { data: { nonce: string; walletAddress: string; expiresAt: Date } }) => {
        if (redeemed.has(data.nonce)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        redeemed.set(data.nonce, data);
        return data;
      }),
      findUnique: vi.fn(async ({ where }: { where: { nonce: string } }) =>
        redeemed.has(where.nonce) ? { nonce: where.nonce } : null,
      ),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

const { prisma } = await import('@vaquita/db');
const {
  buildAuthChallenge,
  getOptionalSessionWallet,
  isSessionTokenRevoked,
  issueSessionToken,
  requireSessionWallet,
  requireWalletSession,
  resetRevocationCache,
  revokeSessionToken,
  verifyAuthChallenge,
  walletAuthDeps,
} = await import('./walletAuth');
// Horizon stays out of unit tests: by default the account is not on the ledger
// yet, so its master key is its only signer.
const notOnLedger = async () => null;

// STELLAR_NETWORK is 'testnet' in vitest.config.ts.
const PASSPHRASE = Networks.TESTNET;

function signed(xdr: string, ...signers: Keypair[]): string {
  const tx = new Transaction(xdr, PASSPHRASE);
  for (const signer of signers) tx.sign(signer);
  return tx.toXDR();
}

// A challenge with any nonce, shaped like the ones the API builds (AUTH_HOME_DOMAIN is 'vaquita.app').
function challengeWith(walletAddress: string, nonce: string): string {
  const now = Math.floor(Date.now() / 1000);
  return new TransactionBuilder(new Account(walletAddress, '-1'), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
    timebounds: { minTime: now, maxTime: now + 300 },
  })
    .addOperation(Operation.manageData({ name: 'vaquita.app auth', value: nonce }))
    .build()
    .toXDR();
}

function nonceOf(xdr: string): string {
  const op = new Transaction(xdr, PASSPHRASE).operations[0];
  return op?.type === 'manageData' ? (op.value?.toString('utf8') ?? '') : '';
}

beforeEach(() => {
  redeemed.clear();
  resetRevocationCache();
  vi.restoreAllMocks();
  walletAuthDeps.accountSigners = notOnLedger;
});

describe('wallet challenge nonces', () => {

  it('fits the nonce in a manage_data value', () => {
    const wallet = Keypair.random();
    expect(Buffer.byteLength(nonceOf(buildAuthChallenge(wallet.publicKey()).transaction))).toBeLessThanOrEqual(64);
  });

  it('verifies a challenge without the instance that issued it holding any state', async () => {
    const wallet = Keypair.random();
    const { transaction } = buildAuthChallenge(wallet.publicKey());
    // Nothing is written when the challenge is issued: any instance can verify it.
    expect(redeemed.size).toBe(0);
    await expect(verifyAuthChallenge(signed(transaction, wallet), wallet.publicKey())).resolves.toBe(wallet.publicKey());
    expect(redeemed.size).toBe(1);
  });

  it('refuses a second redeem of the same challenge', async () => {
    const wallet = Keypair.random();
    const xdr = signed(buildAuthChallenge(wallet.publicKey()).transaction, wallet);
    await verifyAuthChallenge(xdr, wallet.publicKey());
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('already used');
  });

  it('refuses a nonce sealed for another wallet', async () => {
    const wallet = Keypair.random();
    const other = Keypair.random();
    const otherNonce = nonceOf(buildAuthChallenge(other.publicKey()).transaction);
    const xdr = signed(challengeWith(wallet.publicKey(), otherNonce), wallet);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('not issued here');
    expect(redeemed.size).toBe(0);
  });

  it('refuses a nonce whose tag was not made with the session secret', async () => {
    const wallet = Keypair.random();
    const [id, expiry] = nonceOf(buildAuthChallenge(wallet.publicKey()).transaction).split('.');
    const forged = `${id}.${expiry}.${Buffer.alloc(16).toString('base64url')}`;
    const xdr = signed(challengeWith(wallet.publicKey(), forged), wallet);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('not issued here');
    expect(redeemed.size).toBe(0);
  });

  it('refuses a nonce whose expiry was pushed out', async () => {
    const wallet = Keypair.random();
    const [id, expiry, tag] = nonceOf(buildAuthChallenge(wallet.publicKey()).transaction).split('.');
    const extended = `${id}.${Number(expiry) + 3600}.${tag}`;
    const xdr = signed(challengeWith(wallet.publicKey(), extended), wallet);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('not issued here');
  });

  it('does not burn the challenge on a bad signature', async () => {
    const wallet = Keypair.random();
    const { transaction } = buildAuthChallenge(wallet.publicKey());
    await expect(verifyAuthChallenge(signed(transaction, Keypair.random()), wallet.publicKey())).rejects.toThrow();
    expect(redeemed.size).toBe(0);
    await expect(verifyAuthChallenge(signed(transaction, wallet), wallet.publicKey())).resolves.toBe(wallet.publicKey());
  });
});

describe('wallet challenge signers', () => {
  it('accepts the signer of a co-signed wallet whose master key weighs 0', async () => {
    const wallet = Keypair.random();
    const turnkey = Keypair.random();
    walletAuthDeps.accountSigners = async () => ({
      signers: [
        { key: turnkey.publicKey(), weight: 1 },
        { key: wallet.publicKey(), weight: 0 },
      ],
      threshold: 1,
    });
    const xdr = signed(buildAuthChallenge(wallet.publicKey()).transaction, turnkey);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).resolves.toBe(wallet.publicKey());
  });

  it('refuses the master key once it weighs 0', async () => {
    const wallet = Keypair.random();
    walletAuthDeps.accountSigners = async () => ({
      signers: [
        { key: Keypair.random().publicKey(), weight: 1 },
        { key: wallet.publicKey(), weight: 0 },
      ],
      threshold: 1,
    });
    const xdr = signed(buildAuthChallenge(wallet.publicKey()).transaction, wallet);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('not signed by the wallet');
  });

  it('refuses a key that is not one of the account signers', async () => {
    const wallet = Keypair.random();
    walletAuthDeps.accountSigners = async () => ({ signers: [{ key: wallet.publicKey(), weight: 1 }], threshold: 1 });
    const xdr = signed(buildAuthChallenge(wallet.publicKey()).transaction, Keypair.random());
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).rejects.toThrow('not signed by the wallet');
  });

  it('needs the signatures of a multisig wallet to reach its threshold', async () => {
    const wallet = Keypair.random();
    const a = Keypair.random();
    const b = Keypair.random();
    walletAuthDeps.accountSigners = async () => ({
      signers: [
        { key: a.publicKey(), weight: 1 },
        { key: b.publicKey(), weight: 1 },
        { key: wallet.publicKey(), weight: 0 },
      ],
      threshold: 2,
    });
    const { transaction } = buildAuthChallenge(wallet.publicKey());
    await expect(verifyAuthChallenge(signed(transaction, a), wallet.publicKey())).rejects.toThrow('not signed by the wallet');
    await expect(verifyAuthChallenge(signed(transaction, a, b), wallet.publicKey())).resolves.toBe(wallet.publicKey());
  });

  it('accepts the master key of an account with its default signers', async () => {
    const wallet = Keypair.random();
    walletAuthDeps.accountSigners = async () => ({ signers: [{ key: wallet.publicKey(), weight: 1 }], threshold: 0 });
    const xdr = signed(buildAuthChallenge(wallet.publicKey()).transaction, wallet);
    await expect(verifyAuthChallenge(xdr, wallet.publicKey())).resolves.toBe(wallet.publicKey());
  });

  it('refuses the login and keeps the challenge when Horizon fails', async () => {
    const wallet = Keypair.random();
    walletAuthDeps.accountSigners = async () => {
      throw new Error('Horizon unavailable');
    };
    const { transaction } = buildAuthChallenge(wallet.publicKey());
    await expect(verifyAuthChallenge(signed(transaction, wallet), wallet.publicKey())).rejects.toThrow('Horizon unavailable');
    expect(redeemed.size).toBe(0);
    walletAuthDeps.accountSigners = notOnLedger;
    await expect(verifyAuthChallenge(signed(transaction, wallet), wallet.publicKey())).resolves.toBe(wallet.publicKey());
  });
});

describe('optional session wallet', () => {
  const wallet = Keypair.random().publicKey();

  it('names the wallet of a valid bearer token', async () => {
    const { token } = issueSessionToken(wallet);
    await expect(getOptionalSessionWallet({ headers: { authorization: `Bearer ${token}` } })).resolves.toBe(wallet);
  });

  it('is null without a token, with a malformed one, or with a forged one', async () => {
    const { token } = issueSessionToken(wallet);
    const forged = `${token.slice(0, -2)}xx`;
    await expect(getOptionalSessionWallet({ headers: {} })).resolves.toBeNull();
    await expect(getOptionalSessionWallet({ headers: { authorization: 'Bearer nope' } })).resolves.toBeNull();
    await expect(getOptionalSessionWallet({ headers: { authorization: `Bearer ${forged}` } })).resolves.toBeNull();
    await expect(getOptionalSessionWallet({ headers: { authorization: token } })).resolves.toBeNull();
  });
});

describe('session revocation (logout)', () => {
  const wallet = Keypair.random().publicKey();

  // Runs a middleware the way Express does and reports what it did.
  async function run(mw: unknown, token: string | null, params: Record<string, string> = {}) {
    const res = {
      locals: {} as Record<string, unknown>,
      statusCode: 0,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json() {
        return this;
      },
      send() {
        return this;
      },
    };
    const req = {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      params,
      log: { warn: vi.fn(), info: vi.fn() },
    };
    let nextCalled = false;
    await (mw as (...a: unknown[]) => unknown)(req, res, () => {
      nextCalled = true;
    });
    return { nextCalled, res };
  }

  // A second, distinct token for the same wallet (iat differs, so mint across a tick).
  function secondToken(): string {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 5_000);
    try {
      return issueSessionToken(wallet).token;
    } finally {
      vi.useRealTimers();
    }
  }

  it('accepts a live token that was never revoked', async () => {
    const { token } = issueSessionToken(wallet);
    expect(await isSessionTokenRevoked(token)).toBe(false);
    expect((await run(requireSessionWallet, token)).nextCalled).toBe(true);
    expect((await run(requireWalletSession, token, { walletAddress: wallet })).nextCalled).toBe(true);
  });

  it('rejects the token with 401 after it is revoked, on every middleware', async () => {
    const { token } = issueSessionToken(wallet);
    await revokeSessionToken(token);
    const [key] = [...redeemed.keys()];
    expect(key).toMatch(/^rv:/);
    expect(key!.length).toBeLessThanOrEqual(32);
    expect(redeemed.get(key!)?.walletAddress).toBe(wallet);

    const a = await run(requireSessionWallet, token);
    expect(a.nextCalled).toBe(false);
    expect(a.res.statusCode).toBe(401);
    const b = await run(requireWalletSession, token, { walletAddress: wallet });
    expect(b.nextCalled).toBe(false);
    expect(b.res.statusCode).toBe(401);
    await expect(getOptionalSessionWallet({ headers: { authorization: `Bearer ${token}` } })).resolves.toBeNull();
  });

  it('is seen by another process: no cache, the row is in the shared table', async () => {
    const { token } = issueSessionToken(wallet);
    await revokeSessionToken(token);
    resetRevocationCache();
    expect(await isSessionTokenRevoked(token)).toBe(true);
  });

  it('keeps another token of the same wallet working', async () => {
    const { token: first } = issueSessionToken(wallet);
    const second = secondToken();
    expect(second).not.toBe(first);
    await revokeSessionToken(first);
    expect((await run(requireSessionWallet, second)).nextCalled).toBe(true);
    expect((await run(requireSessionWallet, first)).res.statusCode).toBe(401);
  });

  it('treats revoking twice as success', async () => {
    const { token } = issueSessionToken(wallet);
    await revokeSessionToken(token);
    await expect(revokeSessionToken(token)).resolves.toBeUndefined();
  });

  it('does nothing, and does not throw, for garbage or forged tokens', async () => {
    const { token } = issueSessionToken(wallet);
    await expect(revokeSessionToken('garbage')).resolves.toBeUndefined();
    await expect(revokeSessionToken(null)).resolves.toBeUndefined();
    await expect(revokeSessionToken(`${token.slice(0, -2)}xx`)).resolves.toBeUndefined();
    expect(redeemed.size).toBe(0);
  });

  it('fails open when the revocation lookup throws', async () => {
    const { token } = issueSessionToken(wallet);
    vi.mocked(prisma.authChallengeNonce.findUnique).mockRejectedValueOnce(new Error('db down'));
    expect(await isSessionTokenRevoked(token)).toBe(false);
    vi.mocked(prisma.authChallengeNonce.findUnique).mockRejectedValueOnce(new Error('db down'));
    expect((await run(requireSessionWallet, token)).nextCalled).toBe(true);
  });

  it('caches "not revoked" briefly, so a request costs one lookup', async () => {
    const { token } = issueSessionToken(wallet);
    const spy = vi.mocked(prisma.authChallengeNonce.findUnique);
    spy.mockClear();
    await isSessionTokenRevoked(token);
    await isSessionTokenRevoked(token);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
