import type { xdr } from '@stellar/stellar-sdk';

/**
 * A: instance and Wasm of a contract we own (pool, DeFindex vault, strategy).
 * B: persistent data we own (open positions, vault/strategy entries a withdrawal reads).
 * C: anything else a withdrawal reads. Reported, never extended.
 */
export type TargetGroup = 'A' | 'B' | 'C';

export type TargetKind = 'instance' | 'code' | 'data';

export type Target = {
  group: TargetGroup;
  kind: TargetKind;
  /** Human label for the report, e.g. `pool instance` or `position ab12…`. */
  label: string;
  key: xdr.LedgerKey;
  /** Base64 XDR of `key`: the identity used to dedupe and to match RPC rows. */
  keyXdr: string;
  /**
   * Extend only below this many ledgers instead of the run threshold. Set on
   * Wasm that other contracts share (DeFindex vault and strategy code): their
   * own traffic keeps it alive, so the keeper is only a safety net.
   */
  floorLedgers?: number;
};

export type EntryState = {
  keyXdr: string;
  /** Absent or 0 when the RPC reports the entry as archived. */
  liveUntilLedgerSeq?: number;
};

export type Settings = {
  thresholdLedgers: number;
  extendToLedgers: number;
  /** Below this, a group C entry raises a warning. */
  warnLedgers: number;
};

export type Action = {
  type: 'restore' | 'extend';
  targets: Target[];
};

export type TargetStatus = {
  label: string;
  group: TargetGroup;
  kind: TargetKind;
  liveUntilLedgerSeq: number | null;
  remainingDays: number | null;
  status: 'ok' | 'archived' | 'below_threshold' | 'missing';
};

export type Plan = {
  restore: Target[];
  extend: Target[];
  /** Group B positions the DB lists but the chain no longer holds. */
  stale: Target[];
  /** Group A targets the chain does not hold: a configuration error. */
  missing: Target[];
  warnings: string[];
  statuses: TargetStatus[];
};

/** One open position as the DB lists it. */
export type OpenPosition = {
  depositIdHex: string;
  owner: string;
  nonce: bigint | null;
  confirmedAt: Date | null;
};

export type ArchivalSettings = {
  maxEntryTtl: number;
  minPersistentTtl: number;
};

/** A transaction built and simulated, ready to sign and send. */
export type PreparedTx = {
  action: Action['type'];
  labels: string[];
  /** Resource fee plus inclusion fee, in stroops. */
  feeStroops: bigint;
  /** Opaque handle the chain client signs and submits. */
  handle: unknown;
};

export type SubmitResult = { hash: string; ok: boolean; error?: string };

/** Everything the keeper reads from or sends to the network. */
export interface ChainClient {
  latestLedger(): Promise<number>;
  archivalSettings(): Promise<ArchivalSettings>;
  getEntries(keys: xdr.LedgerKey[]): Promise<EntryState[]>;
  /** Wasm hash and instance storage of a contract, or null if it has no instance. */
  readInstance(contractId: string): Promise<{ wasmHash: string | null; storage: Map<string, unknown> } | null>;
  /** Strategy contract ids of a DeFindex vault (`get_assets()`, simulated). */
  vaultStrategies(vaultId: string): Promise<string[]>;
  /** Ledger keys a simulated `withdraw(owner, nonce)` would read or write. */
  withdrawFootprint(poolId: string, owner: string, nonce: bigint): Promise<xdr.LedgerKey[]>;
  /** Build and simulate one restore or extend transaction. `extendTo` is in ledgers from now. */
  prepare(action: Action['type'], keys: xdr.LedgerKey[], labels: string[], extendTo: number): Promise<PreparedTx>;
  submit(tx: PreparedTx): Promise<SubmitResult>;
  /** Native balance of the keeper account, in stroops. */
  keeperBalance(): Promise<bigint>;
  /** Public address (`G…`) of the keeper account that pays for the run. */
  keeperAddress(): string;
}

export interface PositionSource {
  openPositions(poolId: string): Promise<OpenPosition[]>;
}

export interface KeeperLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}
