import { prisma } from '@vaquita/db';
import { DepositStatus, WithdrawalStatus } from '@vaquita/shared/types/commons';

import type { OpenPosition, PositionSource } from './types';

/**
 * Open positions as the DB knows them: confirmed deposits with a contract
 * deposit id and no confirmed withdrawal. Rows with no contract address are
 * included on purpose: missing a live position costs a lot more than a stale
 * row, which the keeper checks on-chain and only reports.
 */
export const dbPositionSource: PositionSource = {
  async openPositions(poolId: string): Promise<OpenPosition[]> {
    const rows = await prisma.deposit.findMany({
      where: {
        OR: [{ vaquitaContractAddress: poolId }, { vaquitaContractAddress: null }],
        depositIdHex: { not: null },
        deletedAt: null,
        status: DepositStatus.CONFIRMED,
        withdrawals: { none: { status: WithdrawalStatus.CONFIRMED, deletedAt: null } },
      },
      select: { depositIdHex: true, walletAddress: true, nonce: true, confirmedAt: true },
    });
    return rows.map((r) => ({
      depositIdHex: r.depositIdHex as string,
      owner: r.walletAddress,
      nonce: r.nonce,
      confirmedAt: r.confirmedAt,
    }));
  },
};
