import { Keypair, StrKey } from '@stellar/stellar-sdk';

export type KeeperConfig = {
  poolId: string;
  dryRun: boolean;
  thresholdDays: number;
  extendToDays: number;
  /** Third-party entries below this many days raise a warning. */
  warnDays: number;
  /**
   * Vault and strategy Wasm is DeFindex code other vaults and strategies share,
   * and their traffic keeps it alive. It is extended only below this many days.
   * The vault and strategy instances are ours and follow `thresholdDays`.
   */
  sharedWasmFloorDays: number;
  maxRunFeeXlm: number;
  minBalanceXlm: number;
  batchSize: number;
  /** False when no DATABASE_URL is set on a dry run: positions are skipped. */
  readPositions: boolean;
};

/** What only the chain client sees. Kept apart so the secret can never reach the report or the logs. */
export type ChainConfig = {
  rpcUrl: string;
  networkPassphrase: string;
  sourcePublicKey: string;
  secretKey?: string;
  inclusionFee: number;
};

type Env = Record<string, string | undefined>;

const positiveNumber = (env: Env, name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
};

const required = (env: Env, name: string): string => {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};

export const parseConfig = (env: Env): { keeper: KeeperConfig; chain: ChainConfig } => {
  const poolId = required(env, 'POOL_CONTRACT_ID');
  if (!StrKey.isValidContract(poolId)) throw new Error('POOL_CONTRACT_ID is not a valid contract id');

  // Anything other than an explicit "false" is a dry run: a typo must not send transactions.
  const dryRun = (env.KEEPER_DRY_RUN ?? 'true').trim().toLowerCase() !== 'false';

  const secretKey = env.KEEPER_SECRET_KEY?.trim() || undefined;
  let sourcePublicKey: string;
  if (secretKey) {
    if (!StrKey.isValidEd25519SecretSeed(secretKey)) throw new Error('KEEPER_SECRET_KEY is not a valid secret key');
    sourcePublicKey = Keypair.fromSecret(secretKey).publicKey();
  } else if (dryRun && env.KEEPER_PUBLIC_KEY?.trim()) {
    sourcePublicKey = env.KEEPER_PUBLIC_KEY.trim();
    if (!StrKey.isValidEd25519PublicKey(sourcePublicKey)) throw new Error('KEEPER_PUBLIC_KEY is not a valid public key');
  } else {
    throw new Error(
      dryRun ? 'Missing KEEPER_SECRET_KEY (or KEEPER_PUBLIC_KEY for a dry run)' : 'Missing KEEPER_SECRET_KEY',
    );
  }

  const hasDb = Boolean(env.DATABASE_URL?.trim());
  if (!hasDb && !dryRun) throw new Error('Missing DATABASE_URL: a live run must cover open positions');

  return {
    keeper: {
      poolId,
      dryRun,
      thresholdDays: positiveNumber(env, 'KEEPER_THRESHOLD_DAYS', 14),
      extendToDays: positiveNumber(env, 'KEEPER_EXTEND_TO_DAYS', 45),
      warnDays: positiveNumber(env, 'KEEPER_WARN_DAYS', 30),
      sharedWasmFloorDays: positiveNumber(env, 'KEEPER_SHARED_WASM_FLOOR_DAYS', 7),
      maxRunFeeXlm: positiveNumber(env, 'KEEPER_MAX_RUN_FEE_XLM', 120),
      minBalanceXlm: positiveNumber(env, 'KEEPER_MIN_BALANCE_XLM', 10),
      batchSize: Math.floor(positiveNumber(env, 'KEEPER_BATCH_SIZE', 50)),
      readPositions: hasDb,
    },
    chain: {
      rpcUrl: required(env, 'STELLAR_RPC_URL'),
      networkPassphrase: required(env, 'STELLAR_NETWORK_PASSPHRASE'),
      sourcePublicKey,
      ...(secretKey ? { secretKey } : {}),
      inclusionFee: Math.floor(positiveNumber(env, 'KEEPER_INCLUSION_FEE', 100_000)),
    },
  };
};
