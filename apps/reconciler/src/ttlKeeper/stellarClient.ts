import {
  Account,
  Address,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';

import { keyToXdr } from './keys';
import type { ArchivalSettings, ChainClient, EntryState, PreparedTx, SubmitResult } from './types';

const ENTRY_BATCH = 200;
const TX_TIMEOUT_SECONDS = 300;

type Options = {
  rpcUrl: string;
  networkPassphrase: string;
  /** Account that pays and signs. Simulation only needs it to exist. */
  sourcePublicKey: string;
  /** Required to submit. Never logged, never returned. */
  secretKey?: string;
  /** Inclusion fee cap per transaction, in stroops. */
  inclusionFee: number;
};

const errorText = (value: unknown): string => (value instanceof Error ? value.message : String(value));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `ChainClient` over Stellar RPC. Everything else in the keeper is pure and tested with fakes. */
export const createStellarClient = (options: Options): ChainClient => {
  const server = new rpc.Server(options.rpcUrl, { allowHttp: options.rpcUrl.startsWith('http://') });
  // Sequence numbers advance as transactions are built, so one Account object
  // is shared by every transaction of a run, in the order they are prepared.
  let account: Account | null = null;

  // getLatestLedger and getTransaction are called over plain JSON-RPC: the SDK
  // decodes the ledger header and the transaction meta, and it fails on
  // protocol versions newer than the SDK. Only plain fields are read here.
  let rpcId = 0;
  const jsonRpc = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const res = await fetch(options.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) }),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { message?: string } };
    if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? 'no result'}`);
    return body.result;
  };
  const loadAccount = async (): Promise<Account> => {
    if (!account) account = await server.getAccount(options.sourcePublicKey);
    return account;
  };

  const rawEntries = async (keys: xdr.LedgerKey[]): Promise<rpc.Api.LedgerEntryResult[]> => {
    const out: rpc.Api.LedgerEntryResult[] = [];
    for (let i = 0; i < keys.length; i += ENTRY_BATCH) {
      const res = await server.getLedgerEntries(...keys.slice(i, i + ENTRY_BATCH));
      out.push(...res.entries);
    }
    return out;
  };

  /** Simulate a contract call (never sent) and return the success response. */
  const simulateCall = async (contractId: string, method: string, args: xdr.ScVal[]) => {
    const tx = new TransactionBuilder(new Account(options.sourcePublicKey, '0'), {
      fee: '100',
      networkPassphrase: options.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
    return sim as rpc.Api.SimulateTransactionSuccessResponse;
  };

  return {
    async latestLedger() {
      return (await jsonRpc<{ sequence: number }>('getLatestLedger')).sequence;
    },

    async archivalSettings(): Promise<ArchivalSettings> {
      const key = xdr.LedgerKey.configSetting(
        new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival() }),
      );
      const [entry] = await rawEntries([key]);
      if (!entry) throw new Error('state archival config setting not found');
      const settings = entry.val.configSetting().stateArchivalSettings();
      return { maxEntryTtl: settings.maxEntryTtl(), minPersistentTtl: settings.minPersistentTtl() };
    },

    async getEntries(keys): Promise<EntryState[]> {
      const entries = await rawEntries(keys);
      return entries.map((e) => ({
        keyXdr: keyToXdr(e.key),
        ...(e.liveUntilLedgerSeq ? { liveUntilLedgerSeq: e.liveUntilLedgerSeq } : {}),
      }));
    },

    async readInstance(contractId) {
      const key = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      );
      const [entry] = await rawEntries([key]);
      if (!entry) return null;
      const instance = entry.val.contractData().val().instance();
      const executable = instance.executable();
      const wasmHash =
        executable.switch() === xdr.ContractExecutableType.contractExecutableWasm()
          ? executable.wasmHash().toString('hex')
          : null;
      // Only single-symbol keys (`DataKey::Admin`-style) are needed: they map
      // to the symbol name. Keys with data are skipped.
      const storage = new Map<string, unknown>();
      for (const item of instance.storage() ?? []) {
        const k = item.key();
        if (k.switch() !== xdr.ScValType.scvVec()) continue;
        const parts = k.vec() ?? [];
        const [name] = parts;
        if (parts.length !== 1 || !name || name.switch() !== xdr.ScValType.scvSymbol()) continue;
        storage.set(name.sym().toString(), scValToNative(item.val()));
      }
      return { wasmHash, storage };
    },

    async vaultStrategies(vaultId) {
      const sim = await simulateCall(vaultId, 'get_assets', []);
      const assets = sim.result ? (scValToNative(sim.result.retval) as Array<{ strategies?: Array<{ address?: string }> }>) : [];
      const ids = new Set<string>();
      for (const asset of assets ?? []) {
        for (const strategy of asset.strategies ?? []) if (strategy.address) ids.add(strategy.address);
      }
      return [...ids];
    },

    async withdrawFootprint(poolId, owner, nonce) {
      const sim = await simulateCall(poolId, 'withdraw', [
        nativeToScVal(owner, { type: 'address' }),
        nativeToScVal(nonce, { type: 'u64' }),
      ]);
      const footprint = sim.transactionData.build().resources().footprint();
      return [...footprint.readOnly(), ...footprint.readWrite()];
    },

    async prepare(action, keys, labels, extendTo): Promise<PreparedTx> {
      const source = await loadAccount();
      const data = new SorobanDataBuilder();
      if (action === 'extend') data.setReadOnly(keys);
      else data.setReadWrite(keys);
      const op: xdr.Operation =
        action === 'extend' ? Operation.extendFootprintTtl({ extendTo }) : Operation.restoreFootprint({});
      const raw = new TransactionBuilder(source, {
        fee: String(options.inclusionFee),
        networkPassphrase: options.networkPassphrase,
      })
        .setSorobanData(data.build())
        .addOperation(op)
        .setTimeout(TX_TIMEOUT_SECONDS)
        .build();
      const sim = await server.simulateTransaction(raw);
      if (rpc.Api.isSimulationError(sim)) throw new Error(`${action} simulation failed: ${sim.error}`);
      const tx = rpc.assembleTransaction(raw, sim).build();
      return { action, labels, feeStroops: BigInt(tx.fee), handle: tx };
    },

    async submit(prepared): Promise<SubmitResult> {
      if (!options.secretKey) return { hash: '', ok: false, error: 'no signing key configured' };
      const tx = prepared.handle as Transaction;
      tx.sign(Keypair.fromSecret(options.secretKey));
      const hash = tx.hash().toString('hex');
      try {
        const sent = await server.sendTransaction(tx);
        if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
          return { hash, ok: false, error: `send status ${sent.status}` };
        }
        for (let attempt = 0; attempt < 30; attempt += 1) {
          await sleep(2_000);
          const { status } = await jsonRpc<{ status: string }>('getTransaction', { hash });
          if (status === 'SUCCESS') return { hash, ok: true };
          if (status === 'FAILED') return { hash, ok: false, error: 'final status FAILED' };
        }
        return { hash, ok: false, error: 'not confirmed after 60 s' };
      } catch (err) {
        return { hash, ok: false, error: errorText(err) };
      }
    },

    keeperAddress() {
      return options.sourcePublicKey;
    },

    async keeperBalance() {
      const key = xdr.LedgerKey.account(
        new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(options.sourcePublicKey).xdrAccountId() }),
      );
      const [entry] = await rawEntries([key]);
      if (!entry) return 0n;
      return BigInt(entry.val.account().balance().toString());
    },
  };
};
