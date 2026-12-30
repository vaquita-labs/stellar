import { PoolV2 } from '@blend-capital/blend-sdk';
import { Account, Contract, Keypair, rpc, scValToNative, TransactionBuilder } from '@stellar/stellar-sdk';
import { resolveSorobanNetwork } from './rpc';

const BPS = 10_000;
/** A hung RPC must not hold back the caller's fallback. */
const TIMEOUT_MS = 10_000;

type ManagedFunds = {
  total_amount: bigint;
  strategy_allocations: { amount: bigint; strategy_address: string }[];
};

type BlendStrategyConfig = { pool?: unknown; asset?: unknown };

/**
 * The rate a DeFindex vault earns right now, in percent, read from the chain.
 *
 * Each strategy's Blend supply APY, weighted by how much of the vault sits in
 * it, less the vault's fee on gains. Idle funds count at 0%, so the figure is
 * what the balance grows at rather than the market's headline rate. DeFindex's
 * own API reports a 7-day average instead, which takes a week to catch up when
 * the vault's allocation changes.
 *
 * Returns `null` when any part cannot be read, including a strategy that is not
 * a Blend one: a partial sum would look like a real, lower rate.
 */
export async function fetchVaultOnChainApy(vaultAddress: string): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
  });
  try {
    return await Promise.race([readVaultApy(vaultAddress), timeout]);
  } catch (error) {
    console.warn('[vaultOnChainApy] read failed', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readVaultApy(vaultAddress: string): Promise<number | null> {
  const { rpcUrl, networkPassphrase: passphrase } = resolveSorobanNetwork();
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });

  const read = async (method: string): Promise<unknown> => {
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
      fee: '100',
      networkPassphrase: passphrase,
    })
      .addOperation(new Contract(vaultAddress).call(method))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
    return sim.result?.retval ? scValToNative(sim.result.retval) : null;
  };

  const strategyApy = async (strategy: string): Promise<number> => {
    const { entries } = await server.getLedgerEntries(new Contract(strategy).getFootprint());
    const storage = entries[0]?.val.contractData().val().instance().storage() ?? [];
    const entry = storage.find((item) => String(scValToNative(item.key())) === 'Config');
    const config = entry ? (scValToNative(entry.val()) as BlendStrategyConfig) : null;
    if (typeof config?.pool !== 'string' || typeof config.asset !== 'string') {
      throw new Error(`${strategy} is not a Blend strategy`);
    }
    const pool = await PoolV2.load({ rpc: rpcUrl, passphrase }, config.pool);
    const apy = pool.reserves.get(config.asset)?.estSupplyApy;
    if (apy == null || !Number.isFinite(apy)) throw new Error(`no supply rate in pool ${config.pool}`);
    return apy * 100;
  };

  const [funds, fees] = (await Promise.all([read('fetch_total_managed_funds'), read('get_fees')])) as [
    ManagedFunds[],
    number[],
  ];
  // Single-asset by design, as in `getVaultTotalManagedFunds`.
  const vault = funds[0];
  const vaultFeeBps = Number(fees[0]);
  if (!vault || vault.total_amount <= 0n || !Number.isFinite(vaultFeeBps)) return null;

  const invested = vault.strategy_allocations.filter((s) => s.amount > 0n);
  const weighted = await Promise.all(
    invested.map(async (s) => (await strategyApy(s.strategy_address)) * (Number(s.amount) / Number(vault.total_amount))),
  );
  return weighted.reduce((sum, apy) => sum + apy, 0) * (1 - vaultFeeBps / BPS);
}
