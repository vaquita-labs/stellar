import type { ActivityItem } from './activity';

/** A transfer another Vaquita user sent to this wallet, as the API returns it. */
export interface ReceivedTransferRow {
  id: string;
  amount: number;
  senderAddress: string;
  senderNickname: string | null;
  transactionHash: string;
  /** Epoch ms. */
  confirmedAt: number;
}

const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** One received transfer as a movement row. */
export function receivedTransferToActivity(row: ReceivedTransferRow, symbol = 'USDC'): ActivityItem {
  return {
    id: `recv-${row.id}`,
    kind: 'received',
    summary: 'payment',
    amount: row.amount,
    asset: symbol,
    counterparty: row.senderNickname ? `@${row.senderNickname}` : shortAddress(row.senderAddress),
    counterpartyAddress: row.senderAddress,
    status: 'SUCCESS',
    timestamp: row.confirmedAt,
    hash: row.transactionHash,
    fee: null,
    nonce: null,
  };
}

/**
 * Pollar's records plus the received transfers it never sees, newest first.
 * When Pollar already has a hash its record wins and the server row is dropped.
 */
export function mergeReceivedTransfers(pollar: ActivityItem[], received: ActivityItem[]): ActivityItem[] {
  if (received.length === 0) return pollar;
  const known = new Set(pollar.map((item) => item.hash));
  const extra = received.filter((item) => !known.has(item.hash));
  if (extra.length === 0) return pollar;
  return [...pollar, ...extra].sort((a, b) => b.timestamp - a.timestamp);
}
