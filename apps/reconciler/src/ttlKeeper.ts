import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { parseConfig } from './ttlKeeper/config';
import { runKeeper, type KeeperReport } from './ttlKeeper/keeper';
import { createStellarClient } from './ttlKeeper/stellarClient';
import { logger } from './logger';

// Weekly TTL keeper: keeps the pool, its DeFindex vault and strategy, and the
// open positions from archiving by extending their TTL from a dedicated
// account, so no user transaction ever has to pay a restore. See issue #156.
//
// Env: POOL_CONTRACT_ID, STELLAR_RPC_URL, STELLAR_NETWORK_PASSPHRASE,
// KEEPER_SECRET_KEY (or KEEPER_PUBLIC_KEY on a dry run), DATABASE_URL, and the
// optional KEEPER_* overrides in ./ttlKeeper/config.ts. Dry run unless
// KEEPER_DRY_RUN=false.

const readFlag = (name: string): string | null => {
  const prefix = `--${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
};

const loadDotEnvIfPresent = (): void => {
  try {
    process.loadEnvFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
};

const emit = (artifactPath: string | null, report: KeeperReport | { failures: string[] }): void => {
  const json = `${JSON.stringify(
    {
      workflow_name: 'vaquita-ttl-keeper',
      environment: process.env.GITHUB_ENVIRONMENT ?? process.env.NODE_ENV ?? 'local',
      commit_sha: process.env.GITHUB_SHA ?? null,
      run_id: process.env.GITHUB_RUN_ID ?? null,
      ...report,
    },
    null,
    2,
  )}\n`;
  if (artifactPath) {
    mkdirSync(dirname(artifactPath), { recursive: true });
    writeFileSync(artifactPath, json, 'utf8');
    console.error(`ttl keeper artifact written: ${artifactPath}`);
  }
  process.stdout.write(json);
};

const main = async (): Promise<number> => {
  loadDotEnvIfPresent();
  const artifactPath = readFlag('artifact');

  let config: ReturnType<typeof parseConfig>;
  try {
    config = parseConfig(process.env);
  } catch (err) {
    emit(artifactPath, { failures: [err instanceof Error ? err.message : String(err)] });
    return 1;
  }

  // Imported lazily: the DB client validates DATABASE_URL on load, and a dry
  // run without a database must still work.
  const positions = config.keeper.readPositions ? (await import('./ttlKeeper/dbPositions')).dbPositionSource : null;

  try {
    const report = await runKeeper(config.keeper, {
      chain: createStellarClient(config.chain),
      positions,
      logger,
    });
    emit(artifactPath, report);
    return report.failures.length > 0 ? 1 : 0;
  } finally {
    if (positions) {
      const { prisma } = await import('@vaquita/db');
      await prisma.$disconnect();
    }
  }
};

let exitCode = 1;
try {
  exitCode = await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
}
process.exit(exitCode);
