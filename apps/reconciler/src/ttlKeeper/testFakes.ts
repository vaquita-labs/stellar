import type { xdr } from '@stellar/stellar-sdk';

import type { KeeperConfig } from './config';
import { keyToXdr } from './keys';
import type { ChainClient, KeeperLogger, OpenPosition, PositionSource, PreparedTx } from './types';

export const POOL = 'CDTTAZ3NK4MMDHK2C3I6LRDT4YADJZ2QXINKLKQNZUVX7OTUKQNCQGC4';
export const VAULT = 'CB2U6PWS225PXWOAYGFIAWXYJBQHBWBQHEPC6NU2M257DKBRLBGMUPUZ';
export const STRATEGY = 'CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP';
export const USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
export const OWNER = 'GD7N4AVJLDCNPJD3K75KYICGS7MNDGKRR4IDOL4PE4JBMMN7LQYH4WTF';
export const LATEST = 65_000_000;
export const DAY = 17_280;

export const hash = (c: string): string => c.repeat(64).slice(0, 64);

export const baseConfig = (over: Partial<KeeperConfig> = {}): KeeperConfig => ({
  poolId: POOL,
  dryRun: false,
  thresholdDays: 30,
  extendToDays: 90,
  warnDays: 30,
  sharedWasmFloorDays: 7,
  maxRunFeeXlm: 120,
  minBalanceXlm: 10,
  batchSize: 50,
  readPositions: true,
  ...over,
});

export const position = (idByte: string, nonce: bigint | null = 1n, confirmedAt = '2026-08-01'): OpenPosition => ({
  depositIdHex: idByte.repeat(32),
  owner: OWNER,
  nonce,
  confirmedAt: new Date(confirmedAt),
});

type Instance = { wasmHash: string | null; storage: Map<string, unknown> };

/**
 * In-memory chain. Every key starts alive for `defaultDays` unless `ttl`
 * overrides it (0 = archived, null = missing). A successful submit applies the
 * restore or extend, so the post-check sees the result like on a real network.
 */
export class FakeChain implements ChainClient {
  instances = new Map<string, Instance>();
  ttl = new Map<string, number | null>();
  strategies: string[] = [STRATEGY];
  footprint: xdr.LedgerKey[] = [];
  footprintError: Error | null = null;
  feePerTx = 1_000_000n;
  balance = 2_000_000_000n;
  maxEntryTtl = 3_110_400;
  minPersistentTtl = 2_073_600;
  applySubmits = true;
  defaultDays = 100;
  prepared: PreparedTx[] = [];
  submitted: PreparedTx[] = [];

  constructor() {
    this.instances.set(POOL, {
      wasmHash: hash('a'),
      storage: new Map<string, unknown>([
        ['DeFindexVaultAddress', VAULT],
        ['PositionCount', 2n],
      ]),
    });
    this.instances.set(VAULT, { wasmHash: hash('b'), storage: new Map() });
    this.instances.set(STRATEGY, { wasmHash: hash('c'), storage: new Map() });
  }

  setTtl(key: xdr.LedgerKey, value: number | null): void {
    this.ttl.set(keyToXdr(key), value);
  }

  async latestLedger() {
    return LATEST;
  }

  async archivalSettings() {
    return { maxEntryTtl: this.maxEntryTtl, minPersistentTtl: this.minPersistentTtl };
  }

  async getEntries(keys: xdr.LedgerKey[]) {
    return keys.flatMap((k) => {
      const x = keyToXdr(k);
      const v = this.ttl.has(x) ? this.ttl.get(x) : LATEST + this.defaultDays * DAY;
      if (v === null || v === undefined) return [];
      return [{ keyXdr: x, ...(v > 0 ? { liveUntilLedgerSeq: v } : {}) }];
    });
  }

  async readInstance(contractId: string) {
    return this.instances.get(contractId) ?? null;
  }

  async vaultStrategies() {
    return this.strategies;
  }

  async withdrawFootprint() {
    if (this.footprintError) throw this.footprintError;
    return this.footprint;
  }

  async prepare(action: 'restore' | 'extend', keys: xdr.LedgerKey[], labels: string[], extendTo: number) {
    const tx: PreparedTx = { action, labels, feeStroops: this.feePerTx, handle: { keys, extendTo } };
    this.prepared.push(tx);
    return tx;
  }

  async submit(tx: PreparedTx) {
    this.submitted.push(tx);
    if (this.applySubmits) {
      const { keys, extendTo } = tx.handle as { keys: xdr.LedgerKey[]; extendTo: number };
      for (const k of keys) {
        this.ttl.set(keyToXdr(k), LATEST + (tx.action === 'restore' ? this.minPersistentTtl : extendTo));
      }
    }
    return { hash: `hash${this.submitted.length}`, ok: true };
  }

  keeperAddress() {
    return OWNER;
  }

  async keeperBalance() {
    return this.balance;
  }
}

export const fakePositions = (rows: OpenPosition[]): PositionSource => ({
  openPositions: async () => rows,
});

export const captureLogger = (): KeeperLogger & { lines: string[] } => {
  const lines: string[] = [];
  const push = (obj: Record<string, unknown>, msg: string) => lines.push(JSON.stringify({ ...obj, msg }));
  return { lines, info: push, warn: push, error: push };
};
