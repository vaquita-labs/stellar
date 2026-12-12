import { type ActivityItem, dropTransitLegs } from './activity';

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

/** A payment record as the network's public API lists an account's payments. */
export interface NetworkPaymentRecord {
  id?: string;
  type?: string;
  created_at?: string;
  transaction_hash?: string;
  from?: string;
  to?: string;
  amount?: string;
  asset_code?: string;
  asset_issuer?: string;
}

/**
 * The incoming payments of the token among a page of an account's network
 * payments, as received rows. Anything that is not a plain payment to this
 * wallet in this token (issuer included: testnet has several "USDC") is out.
 * These carry no vaquitag: the sender is shown by address.
 */
export function incomingPaymentsToRows(
  records: NetworkPaymentRecord[],
  walletAddress: string,
  token: { symbol: string; issuer: string | null },
): ReceivedTransferRow[] {
  const rows: ReceivedTransferRow[] = [];
  // Anyone can issue an asset called "USDC". Without the real issuer to compare
  // against there is no telling the genuine one from a look-alike, so nothing
  // from the network is listed rather than risk showing fake money as received.
  if (!token.issuer) return rows;
  for (const record of records) {
    if (record.type !== 'payment' || record.to !== walletAddress || !record.from || record.from === walletAddress) continue;
    if (record.asset_code?.toUpperCase() !== token.symbol.toUpperCase()) continue;
    if (token.issuer && record.asset_issuer !== token.issuer) continue;
    const amount = Number(record.amount);
    const confirmedAt = Date.parse(record.created_at ?? '');
    if (!record.transaction_hash || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(confirmedAt)) continue;
    rows.push({
      id: record.id ?? record.transaction_hash,
      amount,
      senderAddress: record.from,
      senderNickname: null,
      transactionHash: record.transaction_hash,
      confirmedAt,
    });
  }
  return rows;
}

/** Server rows win over network rows for the same transaction: they know the sender's vaquitag. */
export function mergeReceivedRows(server: ReceivedTransferRow[], network: ReceivedTransferRow[]): ReceivedTransferRow[] {
  const known = new Set(server.map((row) => row.transactionHash.toLowerCase()));
  return [...server, ...network.filter((row) => !known.has(row.transactionHash.toLowerCase()))];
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
  const known = new Set(pollar.map((item) => item.hash.toLowerCase()));
  const extra = received.filter((item) => !known.has(item.hash.toLowerCase()));
  if (extra.length === 0) return pollar;
  // A received transfer the app then put to work leaves a move into savings that
  // only fed it; Pollar's page could not see the transfer, so that is judged here.
  return dropTransitLegs([...pollar, ...extra]).sort((a, b) => b.timestamp - a.timestamp);
}
