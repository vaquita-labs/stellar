import { PoolV2 } from '@blend-capital/blend-sdk';
import { nativeToScVal, rpc, StrKey } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchVaultOnChainApy } from './vaultOnChainApy';

vi.mock('./rpc', () => ({
  resolveSorobanNetwork: () => ({ rpcUrl: 'https://rpc.test', networkPassphrase: 'Test SDF Network ; September 2015' }),
}));

const id = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const [VAULT, A, B, POOL_A, POOL_B, USDC] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];

let allocations: { amount: bigint; strategy_address: string }[];
let total: bigint;
let configs: Record<string, unknown>;

beforeEach(() => {
  total = 1_000n;
  allocations = [{ amount: 1_000n, strategy_address: A }];
  configs = { [A]: { pool: POOL_A, asset: USDC }, [B]: { pool: POOL_B, asset: USDC } };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  vi.spyOn(rpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
    const op = (tx as unknown as { operations: { func: { invokeContract(): { functionName(): unknown } } }[] }).operations[0]!;
    const method = String(op.func.invokeContract().functionName());
    const value = method === 'get_fees' ? [100, 5_000] : [{ total_amount: total, strategy_allocations: allocations }];
    return { result: { retval: nativeToScVal(value) } } as never;
  });
  vi.spyOn(rpc.Server.prototype, 'getLedgerEntries').mockImplementation(async (key) => {
    const strategy = StrKey.encodeContract((key as never as { contractData(): any }).contractData().contract().contractId());
    const storage = configs[strategy]
      ? [{ key: () => nativeToScVal(['Config']), val: () => nativeToScVal(configs[strategy]) }]
      : [];
    return { entries: [{ val: { contractData: () => ({ val: () => ({ instance: () => ({ storage: () => storage }) }) }) } }] } as never;
  });
  vi.spyOn(PoolV2, 'load').mockImplementation(async (_network, pool) => {
    return { reserves: new Map([[USDC, { estSupplyApy: pool === POOL_A ? 0.05 : 0.01 }]]) } as never;
  });
});

afterEach(() => vi.restoreAllMocks());

describe('fetchVaultOnChainApy', () => {
  it('takes the vault fee off the Blend rate', async () => {
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeCloseTo(5 * 0.99, 10);
  });

  it('counts idle funds at 0%', async () => {
    allocations = [{ amount: 100n, strategy_address: A }];
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeCloseTo(0.5 * 0.99, 10);
  });

  it('weighs several strategies and ignores empty ones', async () => {
    configs[id(9)] = undefined;
    allocations = [
      { amount: 750n, strategy_address: A },
      { amount: 250n, strategy_address: B },
      { amount: 0n, strategy_address: id(9) },
    ];
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeCloseTo((0.75 * 5 + 0.25 * 1) * 0.99, 10);
  });

  it('reports nothing for a strategy it cannot price, or an empty vault', async () => {
    configs = {};
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeNull();
    total = 0n;
    allocations = [];
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeNull();
  });

  it('gives up on an RPC that never answers', async () => {
    vi.useFakeTimers();
    vi.mocked(rpc.Server.prototype.simulateTransaction).mockReturnValue(new Promise(() => undefined));
    const read = fetchVaultOnChainApy(VAULT);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(read).resolves.toBeNull();
    vi.useRealTimers();
  });

  it('reports nothing when the RPC fails', async () => {
    vi.mocked(rpc.Server.prototype.simulateTransaction).mockRejectedValue(new Error('down'));
    await expect(fetchVaultOnChainApy(VAULT)).resolves.toBeNull();
  });
});
