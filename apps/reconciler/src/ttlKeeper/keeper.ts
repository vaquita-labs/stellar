import type { KeeperConfig } from './config';
import {
  codeHashOfKey,
  contractOfKey,
  daysToLedgers,
  instanceKey,
  isCodeKey,
  isInstanceKey,
  isPersistentData,
  normalizeDepositId,
  positionKey,
  shortId,
  target,
  wasmKey,
} from './keys';
import { planActions, stroopsToXlm, toBatches, totalFee, xlmToStroops } from './plan';
import type {
  ChainClient,
  KeeperLogger,
  OpenPosition,
  PositionSource,
  PreparedTx,
  Settings,
  Target,
  TargetStatus,
} from './types';

export type KeeperReport = {
  dryRun: boolean;
  latestLedger: number | null;
  settings: (Settings & { thresholdDays: number; extendToDays: number; sharedWasmFloorDays: number }) | null;
  contracts: { pool: string; vault: string | null; strategies: string[] };
  counts: { A: number; B: number; C: number; positionsDb: number; positionsOnChain: number | null };
  lowestRemainingDays: { A: number | null; B: number | null; C: number | null };
  planned: { restore: string[]; extend: string[]; stale: string[] };
  transactions: Array<{ action: string; labels: string[]; feeXlm: number; hash?: string; ok?: boolean; error?: string }>;
  estimatedFeeXlm: number;
  /** The account that pays: fund this address. */
  keeperAddress: string;
  keeperBalanceXlm: number | null;
  statuses: TargetStatus[];
  warnings: string[];
  failures: string[];
};

export type KeeperDeps = {
  chain: ChainClient;
  positions: PositionSource | null;
  logger: KeeperLogger;
};

const errorText = (value: unknown): string => (value instanceof Error ? value.message : String(value));

const lowest = (statuses: TargetStatus[], group: 'A' | 'B' | 'C'): number | null => {
  const days = statuses.filter((s) => s.group === group && s.remainingDays !== null).map((s) => s.remainingDays as number);
  return days.length ? Math.min(...days) : null;
};

class TargetSet {
  private readonly byKey = new Map<string, Target>();

  add(t: Target): void {
    // First writer wins: a key found as group A or B stays there even if the
    // canary footprint sees it again.
    if (!this.byKey.has(t.keyXdr)) this.byKey.set(t.keyXdr, t);
  }

  has(keyXdr: string): boolean {
    return this.byKey.has(keyXdr);
  }

  list(): Target[] {
    return [...this.byKey.values()];
  }
}

/** The open position the canary simulates a withdrawal for: the oldest one with a known nonce. */
export const pickCanary = (positions: OpenPosition[]): OpenPosition | null => {
  const usable = positions.filter((p) => p.nonce !== null);
  usable.sort((a, b) => (a.confirmedAt?.getTime() ?? 0) - (b.confirmedAt?.getTime() ?? 0));
  return usable[0] ?? null;
};

export const runKeeper = async (config: KeeperConfig, deps: KeeperDeps): Promise<KeeperReport> => {
  const { chain, logger } = deps;
  const report: KeeperReport = {
    dryRun: config.dryRun,
    latestLedger: null,
    settings: null,
    contracts: { pool: config.poolId, vault: null, strategies: [] },
    counts: { A: 0, B: 0, C: 0, positionsDb: 0, positionsOnChain: null },
    lowestRemainingDays: { A: null, B: null, C: null },
    planned: { restore: [], extend: [], stale: [] },
    transactions: [],
    estimatedFeeXlm: 0,
    keeperAddress: chain.keeperAddress(),
    keeperBalanceXlm: null,
    statuses: [],
    warnings: [],
    failures: [],
  };

  const latestLedger = await chain.latestLedger();
  const archival = await chain.archivalSettings();
  report.latestLedger = latestLedger;
  const settings: Settings = {
    thresholdLedgers: daysToLedgers(config.thresholdDays),
    extendToLedgers: Math.min(daysToLedgers(config.extendToDays), archival.maxEntryTtl - 1),
    warnLedgers: daysToLedgers(config.warnDays),
  };
  report.settings = {
    ...settings,
    thresholdDays: config.thresholdDays,
    extendToDays: config.extendToDays,
    sharedWasmFloorDays: config.sharedWasmFloorDays,
  };

  // ---- Group A: pool, its vault, the vault's strategies --------------------
  const targets = new TargetSet();
  const owned = new Set<string>([config.poolId]);
  const ownedWasm = new Set<string>();

  const sharedFloorLedgers = daysToLedgers(config.sharedWasmFloorDays);

  // Every instance is ours and kept above the threshold. The pool Wasm is only
  // ours too. Vault and strategy Wasm is shared DeFindex code: kept above the
  // shared floor only, and restored if it ever archives.
  const addContract = (contractId: string, role: string, wasmHash: string | null, sharedWasm: boolean) => {
    targets.add(target('A', 'instance', `${role} ${shortId(contractId)} instance`, instanceKey(contractId)));
    if (wasmHash) {
      ownedWasm.add(wasmHash);
      const label = `${role} ${shortId(contractId)} wasm ${wasmHash.slice(0, 8)}${sharedWasm ? ' (shared)' : ''}`;
      const t = target('A', 'code', label, wasmKey(wasmHash));
      targets.add(sharedWasm ? { ...t, floorLedgers: sharedFloorLedgers } : t);
    }
  };

  const pool = await chain.readInstance(config.poolId);
  if (!pool) {
    report.failures.push(`pool ${config.poolId} has no instance on-chain`);
    return report;
  }
  addContract(config.poolId, 'pool', pool.wasmHash, false);

  const vaultId = typeof pool.storage.get('DeFindexVaultAddress') === 'string' ? (pool.storage.get('DeFindexVaultAddress') as string) : null;
  report.contracts.vault = vaultId;
  if (!vaultId) {
    report.warnings.push('pool instance has no DeFindexVaultAddress: vault and strategies not covered');
  } else {
    owned.add(vaultId);
    const vault = await chain.readInstance(vaultId);
    if (!vault) report.failures.push(`vault ${vaultId} has no instance on-chain`);
    else addContract(vaultId, 'vault', vault.wasmHash, true);

    try {
      report.contracts.strategies = await chain.vaultStrategies(vaultId);
    } catch (err) {
      report.warnings.push(`could not read vault strategies: ${errorText(err)}`);
    }
    for (const strategyId of report.contracts.strategies) {
      owned.add(strategyId);
      const strategy = await chain.readInstance(strategyId);
      if (!strategy) report.failures.push(`strategy ${strategyId} has no instance on-chain`);
      else addContract(strategyId, 'strategy', strategy.wasmHash, true);
    }
  }

  // ---- Group B: open positions --------------------------------------------
  let positions: OpenPosition[] = [];
  if (deps.positions && config.readPositions) {
    positions = await deps.positions.openPositions(config.poolId);
  } else {
    report.warnings.push('no database configured: open positions not covered (dry run only)');
  }
  report.counts.positionsDb = positions.length;
  for (const p of positions) {
    const id = normalizeDepositId(p.depositIdHex);
    if (!id) {
      report.warnings.push(`deposit id "${p.depositIdHex}" is not 32-byte hex: skipped`);
      continue;
    }
    targets.add(target('B', 'data', `position ${id.slice(0, 8)}`, positionKey(config.poolId, id)));
  }

  const onChainCount = pool.storage.get('PositionCount');
  if (typeof onChainCount === 'bigint' || typeof onChainCount === 'number') {
    report.counts.positionsOnChain = Number(onChainCount);
    if (config.readPositions && report.counts.positionsOnChain !== positions.length) {
      report.warnings.push(
        `DB lists ${positions.length} open positions, pool PositionCount is ${report.counts.positionsOnChain}`,
      );
    }
  }

  // ---- Canary: everything else a withdrawal reads --------------------------
  const canary = pickCanary(positions);
  if (!canary) {
    if (config.readPositions) report.warnings.push('no open position with a nonce: canary skipped, group C empty');
  } else {
    try {
      const keys = await chain.withdrawFootprint(config.poolId, canary.owner, canary.nonce as bigint);
      for (const key of keys) {
        if (isCodeKey(key)) {
          const hash = codeHashOfKey(key);
          if (!ownedWasm.has(hash)) targets.add(target('C', 'code', `wasm ${hash.slice(0, 8)}`, key));
          continue;
        }
        if (!isPersistentData(key)) continue; // accounts, trustlines, temporary entries: no rent to manage
        const contract = contractOfKey(key) as string;
        if (isInstanceKey(key)) {
          if (!owned.has(contract)) targets.add(target('C', 'instance', `${shortId(contract)} instance`, key));
          continue;
        }
        const group = owned.has(contract) ? 'B' : 'C';
        targets.add(target(group, 'data', `${shortId(contract)} data ${key.toXDR('base64').slice(-12)}`, key));
      }
    } catch (err) {
      report.warnings.push(`canary withdraw simulation failed: ${errorText(err)}`);
    }
  }

  // ---- Plan ------------------------------------------------------------------
  const all = targets.list();
  for (const t of all) report.counts[t.group] += 1;
  const states = await chain.getEntries(all.map((t) => t.key));
  const plan = planActions(all, states, latestLedger, settings);
  report.statuses = plan.statuses;
  report.warnings.push(...plan.warnings);
  report.planned = {
    restore: plan.restore.map((t) => t.label),
    extend: plan.extend.map((t) => t.label),
    stale: plan.stale.map((t) => t.label),
  };
  for (const t of plan.missing) report.failures.push(`${t.label}: not found on-chain`);
  report.lowestRemainingDays = { A: lowest(plan.statuses, 'A'), B: lowest(plan.statuses, 'B'), C: lowest(plan.statuses, 'C') };
  logger.info(
    { event: 'ttl_keeper_plan', restore: plan.restore.length, extend: plan.extend.length, stale: plan.stale.length },
    'ttl keeper plan ready',
  );

  // ---- Build and simulate ---------------------------------------------------
  const batches = [
    ...toBatches('restore', plan.restore, config.batchSize),
    ...toBatches('extend', plan.extend, config.batchSize),
  ];
  const prepared: PreparedTx[] = [];
  try {
    for (const batch of batches) {
      prepared.push(
        await chain.prepare(
          batch.type,
          batch.targets.map((t) => t.key),
          batch.targets.map((t) => t.label),
          settings.extendToLedgers,
        ),
      );
    }
  } catch (err) {
    report.failures.push(`could not build transactions: ${errorText(err)}`);
    return report;
  }
  const fee = totalFee(prepared);
  report.estimatedFeeXlm = stroopsToXlm(fee);
  report.transactions = prepared.map((tx) => ({ action: tx.action, labels: tx.labels, feeXlm: stroopsToXlm(tx.feeStroops) }));

  if (fee > xlmToStroops(config.maxRunFeeXlm)) {
    report.failures.push(
      `estimated fee ${report.estimatedFeeXlm} XLM is above KEEPER_MAX_RUN_FEE_XLM ${config.maxRunFeeXlm}: nothing sent`,
    );
    return report;
  }

  // ---- Submit ---------------------------------------------------------------
  if (!config.dryRun) {
    for (const [i, tx] of prepared.entries()) {
      const result = await chain.submit(tx);
      const row = report.transactions[i];
      if (row) Object.assign(row, { hash: result.hash, ok: result.ok, ...(result.error ? { error: result.error } : {}) });
      logger.info({ event: 'ttl_keeper_tx', action: tx.action, hash: result.hash, ok: result.ok }, 'ttl keeper tx');
      if (!result.ok) {
        // Later transactions carry later sequence numbers: they cannot land now.
        report.failures.push(`${tx.action} of ${tx.labels.join(', ')} failed: ${result.error ?? 'unknown error'}`);
        break;
      }
    }
  }

  // ---- Post-check -----------------------------------------------------------
  if (!config.dryRun && report.failures.length === 0) {
    const ours = all.filter((t) => t.group !== 'C' && !plan.stale.includes(t) && !plan.missing.includes(t));
    const after = await chain.getEntries(ours.map((t) => t.key));
    const recheck = planActions(ours, after, await chain.latestLedger(), settings);
    for (const t of recheck.restore) report.failures.push(`${t.label}: still archived after the run`);
    for (const t of recheck.extend) report.failures.push(`${t.label}: still under its threshold after the run`);
  }

  const balance = await chain.keeperBalance();
  report.keeperBalanceXlm = stroopsToXlm(balance);
  if (balance < xlmToStroops(config.minBalanceXlm)) {
    const msg = `keeper ${report.keeperAddress} balance ${report.keeperBalanceXlm} XLM is below KEEPER_MIN_BALANCE_XLM ${config.minBalanceXlm}`;
    if (config.dryRun) report.warnings.push(msg);
    else report.failures.push(msg);
  }

  return report;
};
