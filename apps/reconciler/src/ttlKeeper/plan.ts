import { LEDGERS_PER_DAY } from './keys';
import type { Action, EntryState, Plan, PreparedTx, Settings, Target, TargetStatus } from './types';

const isArchived = (state: EntryState, latestLedger: number): boolean =>
  !state.liveUntilLedgerSeq || state.liveUntilLedgerSeq < latestLedger;

const roundDays = (ledgers: number): number => Math.round((ledgers / LEDGERS_PER_DAY) * 10) / 10;

/**
 * Decide, for every target, whether to restore it, extend it, or leave it.
 *
 * - An archived entry is restored. A restore already gives the network's
 *   minimum persistent TTL (120 days on mainnet), more than the 90-day target,
 *   so it is not extended in the same run.
 * - A group A or B entry with less than `thresholdLedgers` left is extended,
 *   or less than its own `floorLedgers` when it has one (shared Wasm).
 * - A group C entry is never touched; below `warnLedgers` it raises a warning.
 */
export const planActions = (
  targets: Target[],
  states: EntryState[],
  latestLedger: number,
  settings: Settings,
): Plan => {
  const byKey = new Map(states.map((s) => [s.keyXdr, s]));
  const plan: Plan = { restore: [], extend: [], stale: [], missing: [], warnings: [], statuses: [] };

  for (const t of targets) {
    const state = byKey.get(t.keyXdr);
    const status: TargetStatus = {
      label: t.label,
      group: t.group,
      kind: t.kind,
      liveUntilLedgerSeq: state?.liveUntilLedgerSeq ?? null,
      remainingDays: null,
      status: 'ok',
    };

    if (!state) {
      status.status = 'missing';
      if (t.group === 'A') {
        plan.missing.push(t);
        plan.warnings.push(`${t.label}: not found on-chain`);
      } else if (t.group === 'B') {
        plan.stale.push(t);
      }
      plan.statuses.push(status);
      continue;
    }

    if (isArchived(state, latestLedger)) {
      status.status = 'archived';
      if (t.group === 'C') plan.warnings.push(`${t.label}: archived (third party, not restored)`);
      else plan.restore.push(t);
      plan.statuses.push(status);
      continue;
    }

    const remaining = (state.liveUntilLedgerSeq as number) - latestLedger;
    status.remainingDays = roundDays(remaining);

    if (t.group === 'C') {
      if (remaining < settings.warnLedgers) {
        plan.warnings.push(`${t.label}: ${status.remainingDays} days left (third party, not extended)`);
        status.status = 'below_threshold';
      }
    } else if (remaining < (t.floorLedgers ?? settings.thresholdLedgers)) {
      status.status = 'below_threshold';
      plan.extend.push(t);
    }
    plan.statuses.push(status);
  }

  return plan;
};

/**
 * Split targets into transactions: Wasm keys go one per transaction (a Wasm
 * entry is tens of KB of rent and write bytes), data and instance keys go up
 * to `batchSize` per transaction.
 */
export const toBatches = (type: Action['type'], targets: Target[], batchSize: number): Action[] => {
  const size = Math.max(1, batchSize);
  const code = targets.filter((t) => t.kind === 'code');
  const rest = targets.filter((t) => t.kind !== 'code');
  const batches: Action[] = code.map((t) => ({ type, targets: [t] }));
  for (let i = 0; i < rest.length; i += size) batches.push({ type, targets: rest.slice(i, i + size) });
  return batches;
};

export const totalFee = (txs: PreparedTx[]): bigint => txs.reduce((sum, tx) => sum + tx.feeStroops, 0n);

export const STROOPS_PER_XLM = 10_000_000n;

export const xlmToStroops = (xlm: number): bigint => BigInt(Math.round(xlm * 1e7));

export const stroopsToXlm = (stroops: bigint): number => Number(stroops) / 1e7;
