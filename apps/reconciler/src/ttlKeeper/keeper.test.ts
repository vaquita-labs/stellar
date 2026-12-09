import { Address, Keypair, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { parseConfig } from './config';
import { runKeeper } from './keeper';
import { instanceKey, positionKey, wasmKey } from './keys';
import {
  DAY,
  FakeChain,
  LATEST,
  OWNER,
  POOL,
  STRATEGY,
  USDC,
  VAULT,
  baseConfig,
  captureLogger,
  fakePositions,
  hash,
  position,
} from './testFakes';

const dataKey = (contract: string, sym: string, durability = xdr.ContractDataDurability.persistent()) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(sym), new Address(POOL).toScVal()]),
      durability,
    }),
  );

const run = (chain: FakeChain, rows = [position('ab'), position('cd')], over = {}) =>
  runKeeper(baseConfig(over), { chain, positions: fakePositions(rows), logger: captureLogger() });

describe('runKeeper', () => {
  it('discovers pool, vault and strategy from the chain and covers instance and wasm of each', async () => {
    const chain = new FakeChain();
    const report = await run(chain);
    expect(report.contracts).toEqual({ pool: POOL, vault: VAULT, strategies: [STRATEGY] });
    expect(report.keeperAddress).toBe(OWNER);
    const groupA = report.statuses.filter((s) => s.group === 'A').map((s) => s.label);
    expect(groupA).toHaveLength(6);
    expect(groupA.filter((l) => l.includes('wasm'))).toHaveLength(3);
  });

  it('follows a new wasm hash on an instance after an upgrade', async () => {
    const chain = new FakeChain();
    const poolInstance = chain.instances.get(POOL);
    if (poolInstance) poolInstance.wasmHash = hash('e');
    chain.setTtl(wasmKey(hash('e')), LATEST + 10 * DAY);
    const report = await run(chain);
    expect(report.planned.extend).toEqual(['pool CDTT…QGC4 wasm eeeeeeee']);
  });

  it('extends what is under 30 days to 90 days, capped by the network max', async () => {
    const chain = new FakeChain();
    chain.setTtl(instanceKey(VAULT), LATEST + 29 * DAY);
    await run(chain);
    expect(chain.prepared).toHaveLength(1);
    expect((chain.prepared[0]?.handle as { extendTo: number } | undefined)?.extendTo).toBe(90 * DAY);

    const capped = new FakeChain();
    capped.maxEntryTtl = 1_000_000;
    capped.setTtl(instanceKey(VAULT), LATEST + 29 * DAY);
    const report = await run(capped);
    expect(report.settings?.extendToLedgers).toBe(999_999);
  });

  it('keeps every instance and the pool wasm above the threshold, shared wasm only above its floor', async () => {
    const chain = new FakeChain();
    for (const id of [POOL, VAULT, STRATEGY]) chain.setTtl(instanceKey(id), LATEST + 20 * DAY);
    chain.setTtl(wasmKey(hash('a')), LATEST + 20 * DAY); // pool wasm: only ours
    chain.setTtl(wasmKey(hash('b')), LATEST + 20 * DAY); // vault wasm: shared, above the 7-day floor
    chain.setTtl(wasmKey(hash('c')), LATEST + 6 * DAY); // strategy wasm: shared, below the floor
    const report = await run(chain);
    expect(report.planned.extend.sort()).toEqual(
      [
        'pool CDTT…QGC4 instance',
        'pool CDTT…QGC4 wasm aaaaaaaa',
        'vault CB2U…UPUZ instance',
        'strategy CDB2…ZSAP instance',
        'strategy CDB2…ZSAP wasm cccccccc (shared)',
      ].sort(),
    );
    expect(report.statuses.find((s) => s.label === 'vault CB2U…UPUZ wasm bbbbbbbb (shared)')?.status).toBe('ok');
    expect(report.failures).toEqual([]);
  });

  it('restores an archived shared wasm', async () => {
    const chain = new FakeChain();
    chain.setTtl(wasmKey(hash('b')), 0);
    const report = await run(chain);
    expect(report.planned.restore).toEqual(['vault CB2U…UPUZ wasm bbbbbbbb (shared)']);
  });

  it('restores archived entries first, then extends, in one run', async () => {
    const chain = new FakeChain();
    chain.setTtl(instanceKey(POOL), 0);
    chain.setTtl(wasmKey(hash('a')), 0);
    chain.setTtl(instanceKey(VAULT), LATEST + 29 * DAY);
    const report = await run(chain);
    expect(chain.submitted.map((t) => t.action)).toEqual(['restore', 'restore', 'extend']);
    expect(report.failures).toEqual([]);
  });

  it('skips a position the chain no longer holds and reports it as stale', async () => {
    const chain = new FakeChain();
    chain.setTtl(positionKey(POOL, 'cd'.repeat(32)), null);
    const report = await run(chain);
    expect(report.planned.stale).toEqual(['position cdcdcdcd']);
    expect(chain.prepared).toHaveLength(0);
    expect(report.failures).toEqual([]);
  });

  it('warns, without failing, when the DB and PositionCount disagree', async () => {
    const chain = new FakeChain();
    const report = await run(chain, [position('ab')]);
    expect(report.warnings).toContain('DB lists 1 open positions, pool PositionCount is 2');
    expect(report.failures).toEqual([]);
  });

  it('sorts canary footprint keys into our data (B) and third parties (C), ignoring the rest', async () => {
    const chain = new FakeChain();
    const temp = dataKey(USDC, 'Allowance', xdr.ContractDataDurability.temporary());
    const account = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(OWNER).xdrAccountId() }),
    );
    chain.footprint = [
      instanceKey(POOL),
      wasmKey(hash('a')),
      dataKey(VAULT, 'Balance'),
      dataKey(STRATEGY, 'Reserves'),
      instanceKey(USDC),
      dataKey(USDC, 'Balance'),
      wasmKey(hash('f')),
      temp,
      account,
    ];
    const report = await run(chain);
    expect(report.counts).toMatchObject({ A: 6, B: 4, C: 3 });
  });

  it('keeps going with groups A and B when the canary simulation fails', async () => {
    const chain = new FakeChain();
    chain.footprintError = new Error('rpc down');
    chain.setTtl(instanceKey(POOL), LATEST + 5 * DAY);
    const report = await run(chain);
    expect(report.warnings).toContain('canary withdraw simulation failed: rpc down');
    expect(report.planned.extend).toEqual(['pool CDTT…QGC4 instance']);
    expect(report.failures).toEqual([]);
  });

  it('stops before sending anything when the fee is above the budget', async () => {
    const chain = new FakeChain();
    chain.setTtl(instanceKey(POOL), 0);
    chain.feePerTx = 1_300_000_000n; // 130 XLM
    const report = await run(chain);
    expect(chain.submitted).toHaveLength(0);
    expect(report.failures[0]).toContain('above KEEPER_MAX_RUN_FEE_XLM 120');
  });

  it('never submits on a dry run, but still plans and prices', async () => {
    const chain = new FakeChain();
    chain.setTtl(instanceKey(POOL), 0);
    const report = await run(chain, undefined, { dryRun: true });
    expect(chain.submitted).toHaveLength(0);
    expect(report.planned.restore).toEqual(['pool CDTT…QGC4 instance']);
    expect(report.estimatedFeeXlm).toBe(0.1);
    expect(report.failures).toEqual([]);
  });

  it('fails the run when an entry is still archived after it, or the balance is low', async () => {
    const chain = new FakeChain();
    chain.setTtl(instanceKey(POOL), 0);
    chain.applySubmits = false;
    const stuck = await run(chain);
    expect(stuck.failures).toContain('pool CDTT…QGC4 instance: still archived after the run');

    const poor = new FakeChain();
    poor.balance = 50_000_000n; // 5 XLM
    const report = await run(poor);
    expect(report.failures).toContain(`keeper ${OWNER} balance 5 XLM is below KEEPER_MIN_BALANCE_XLM 10`);
  });

  it('never puts the secret in the logs or the report', async () => {
    const secret = Keypair.random().secret();
    const { keeper } = parseConfig({
      POOL_CONTRACT_ID: POOL,
      STELLAR_RPC_URL: 'https://rpc.test',
      STELLAR_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      KEEPER_SECRET_KEY: secret,
      KEEPER_DRY_RUN: 'false',
      DATABASE_URL: 'postgresql://x',
    });
    const chain = new FakeChain();
    chain.setTtl(instanceKey(POOL), 0);
    const logger = captureLogger();
    const report = await runKeeper(keeper, { chain, positions: fakePositions([position('ab')]), logger });
    expect(JSON.stringify(keeper)).not.toContain(secret);
    expect(JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(secret);
    expect(logger.lines.join('\n')).not.toContain(secret);
  });
});

describe('parseConfig', () => {
  const env = {
    POOL_CONTRACT_ID: POOL,
    STELLAR_RPC_URL: 'https://rpc.test',
    STELLAR_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  };

  it('defaults to a dry run and accepts a public key without a secret', () => {
    const { keeper, chain } = parseConfig({ ...env, KEEPER_PUBLIC_KEY: OWNER });
    expect(keeper.dryRun).toBe(true);
    expect(keeper.readPositions).toBe(false);
    expect(chain.secretKey).toBeUndefined();
    expect(keeper).toMatchObject({
      thresholdDays: 14,
      extendToDays: 45,
      sharedWasmFloorDays: 7,
      maxRunFeeXlm: 120,
      minBalanceXlm: 10,
    });
  });

  it('requires a secret and a database for a live run', () => {
    expect(() => parseConfig({ ...env, KEEPER_DRY_RUN: 'false', KEEPER_PUBLIC_KEY: OWNER })).toThrow(
      'Missing KEEPER_SECRET_KEY',
    );
    expect(() =>
      parseConfig({ ...env, KEEPER_DRY_RUN: 'false', KEEPER_SECRET_KEY: Keypair.random().secret() }),
    ).toThrow('Missing DATABASE_URL');
  });

  it('treats anything but an explicit "false" as a dry run', () => {
    expect(parseConfig({ ...env, KEEPER_PUBLIC_KEY: OWNER, KEEPER_DRY_RUN: 'flase' }).keeper.dryRun).toBe(true);
  });
});
