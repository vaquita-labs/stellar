import { describe, expect, it } from 'vitest';

import { instanceKey, positionKey, target, wasmKey } from './keys';
import { planActions, toBatches } from './plan';
import { DAY, LATEST, POOL, USDC, VAULT, hash } from './testFakes';
import type { Settings, Target } from './types';

const settings: Settings = { thresholdLedgers: 30 * DAY, extendToLedgers: 90 * DAY, warnLedgers: 30 * DAY };

const state = (t: Target, days: number | 'archived' | 'zero') => ({
  keyXdr: t.keyXdr,
  ...(days === 'zero' ? {} : { liveUntilLedgerSeq: days === 'archived' ? LATEST - 1 : LATEST + days * DAY }),
});

describe('planActions', () => {
  const poolInstance = target('A', 'instance', 'pool instance', instanceKey(POOL));
  const vaultWasm = target('A', 'code', 'vault wasm', wasmKey(hash('b')));
  const pos = target('B', 'data', 'position ab', positionKey(POOL, 'ab'.repeat(32)));
  const usdc = target('C', 'instance', 'usdc instance', instanceKey(USDC));

  it('uses a target floor instead of the threshold when it has one', () => {
    const shared = { ...target('A', 'code', 'shared wasm', wasmKey('cd'.repeat(32))), floorLedgers: 7 * DAY };
    const states = (days: number) => [{ keyXdr: shared.keyXdr, liveUntilLedgerSeq: LATEST + days * DAY }];
    expect(planActions([shared], states(10), LATEST, settings).extend).toEqual([]);
    expect(planActions([shared], states(6), LATEST, settings).extend).toEqual([shared]);
  });

  it('extends our contracts below 30 days, not above', () => {
    const below = planActions([poolInstance, vaultWasm], [state(poolInstance, 29), state(vaultWasm, 29)], LATEST, settings);
    expect(below.extend.map((t) => t.label)).toEqual(['pool instance', 'vault wasm']);
    const above = planActions([poolInstance, vaultWasm], [state(poolInstance, 31), state(vaultWasm, 31)], LATEST, settings);
    expect(above.extend).toEqual([]);
    expect(above.restore).toEqual([]);
  });

  it('applies the same rule to our data entries', () => {
    const vaultBalance = target('B', 'data', 'vault share balance', instanceKey(VAULT));
    const below = planActions([pos, vaultBalance], [state(pos, 29), state(vaultBalance, 29)], LATEST, settings);
    expect(below.extend).toHaveLength(2);
    const above = planActions([pos, vaultBalance], [state(pos, 31), state(vaultBalance, 31)], LATEST, settings);
    expect(above.extend).toHaveLength(0);
  });

  it('restores an archived entry and does not extend it in the same run', () => {
    for (const archived of ['zero', 'archived'] as const) {
      const plan = planActions([poolInstance, pos], [state(poolInstance, archived), state(pos, archived)], LATEST, settings);
      expect(plan.restore.map((t) => t.label)).toEqual(['pool instance', 'position ab']);
      expect(plan.extend).toEqual([]);
    }
  });

  it('never extends or restores third-party entries, and warns when they run low', () => {
    const low = planActions([usdc], [state(usdc, 5)], LATEST, settings);
    expect(low.extend).toEqual([]);
    expect(low.warnings).toEqual(['usdc instance: 5 days left (third party, not extended)']);
    const archived = planActions([usdc], [state(usdc, 'archived')], LATEST, settings);
    expect(archived.restore).toEqual([]);
    expect(archived.warnings[0]).toContain('archived');
    const fine = planActions([usdc], [state(usdc, 200)], LATEST, settings);
    expect(fine.warnings).toEqual([]);
    expect(fine.statuses[0]?.remainingDays).toBe(200);
  });

  it('reports a position missing on-chain as stale and a missing contract as missing', () => {
    const plan = planActions([poolInstance, pos], [], LATEST, settings);
    expect(plan.stale.map((t) => t.label)).toEqual(['position ab']);
    expect(plan.missing.map((t) => t.label)).toEqual(['pool instance']);
    expect(plan.extend).toEqual([]);
  });
});

describe('toBatches', () => {
  it('puts each wasm alone and data keys in batches of batchSize', () => {
    const data = Array.from({ length: 120 }, (_, i) =>
      target('B', 'data', `p${i}`, positionKey(POOL, i.toString(16).padStart(64, '0'))),
    );
    const code = target('A', 'code', 'pool wasm', wasmKey(hash('a')));
    const batches = toBatches('extend', [...data, code], 50);
    expect(batches.map((b) => b.targets.length)).toEqual([1, 50, 50, 20]);
    expect(batches[0]?.targets[0]?.label).toBe('pool wasm');
  });
});
