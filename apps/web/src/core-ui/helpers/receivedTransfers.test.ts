import { describe, expect, it } from 'vitest';
import type { ActivityItem } from './activity';
import { mergeReceivedTransfers, receivedTransferToActivity } from './receivedTransfers';

const row = { id: '1', amount: 0.5, senderAddress: 'GABCDEFGHIJKLMNOP', senderNickname: 'ana', transactionHash: 'h1', confirmedAt: 2000 };

const pollar = (hash: string, timestamp: number): ActivityItem => ({
  id: `p-${hash}`,
  kind: 'sent',
  summary: 'x',
  amount: 1,
  asset: 'USDC',
  counterparty: null,
  counterpartyAddress: null,
  status: 'SUCCESS',
  timestamp,
  hash,
  fee: null,
  nonce: null,
});

describe('receivedTransferToActivity', () => {
  it('maps a row to a received movement', () => {
    expect(receivedTransferToActivity(row)).toMatchObject({
      id: 'recv-1',
      kind: 'received',
      amount: 0.5,
      asset: 'USDC',
      status: 'SUCCESS',
      counterparty: '@ana',
      counterpartyAddress: 'GABCDEFGHIJKLMNOP',
      hash: 'h1',
      timestamp: 2000,
    });
  });

  it('falls back to a shortened address without a nickname', () => {
    expect(receivedTransferToActivity({ ...row, senderNickname: null }).counterparty).toBe('GABC…MNOP');
  });
});

describe('mergeReceivedTransfers', () => {
  it('interleaves by time, newest first', () => {
    const merged = mergeReceivedTransfers([pollar('a', 3000), pollar('b', 1000)], [receivedTransferToActivity(row)]);
    expect(merged.map((i) => i.hash)).toEqual(['a', 'h1', 'b']);
  });

  it('keeps the Pollar record when the hash is already there', () => {
    const merged = mergeReceivedTransfers([pollar('h1', 2000)], [receivedTransferToActivity(row)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe('p-h1');
  });

  it('returns the Pollar list when nothing was received', () => {
    const list = [pollar('a', 1)];
    expect(mergeReceivedTransfers(list, [])).toBe(list);
  });
});
