import { describe, expect, it } from 'vitest';
import type { ActivityItem } from './activity';
import { incomingPaymentsToRows, mergeReceivedRows, mergeReceivedTransfers, receivedTransferToActivity } from './receivedTransfers';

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

describe('mergeReceivedTransfers with savings moves', () => {
  it('drops the savings deposit that only fed a received transfer the app could not see', () => {
    const deposit: ActivityItem = { ...pollar('dep', 2500), kind: 'flexibleIn', amount: 0.5 };
    const merged = mergeReceivedTransfers([deposit], [receivedTransferToActivity({ ...row, confirmedAt: 2000 })]);
    expect(merged.map((i) => i.hash)).toEqual(['h1']);
  });

  it('keeps a deposit of another amount or much later', () => {
    const deposit: ActivityItem = { ...pollar('dep', 2500), kind: 'flexibleIn', amount: 3 };
    expect(mergeReceivedTransfers([deposit], [receivedTransferToActivity(row)]).map((i) => i.hash)).toEqual(['dep', 'h1']);
    const later: ActivityItem = { ...pollar('dep2', 2000 + 10 * 60_000), kind: 'flexibleIn', amount: 0.5 };
    expect(mergeReceivedTransfers([later], [receivedTransferToActivity(row)])).toHaveLength(2);
  });

  it('sorts a received transfer older than every Pollar record last, not dropped', () => {
    const merged = mergeReceivedTransfers([pollar('a', 9_000_000), pollar('b', 8_000_000)], [receivedTransferToActivity(row)]);
    expect(merged.map((i) => i.hash)).toEqual(['a', 'b', 'h1']);
  });
});

describe('incomingPaymentsToRows', () => {
  const token = { symbol: 'USDC', issuer: 'GISSUER' };
  const payment = (over: Record<string, unknown> = {}) => ({
    id: 'op1',
    type: 'payment',
    created_at: '2026-12-11T18:47:40Z',
    transaction_hash: 'hash1',
    from: 'GSENDER',
    to: 'GME',
    amount: '0.1000000',
    asset_code: 'USDC',
    asset_issuer: 'GISSUER',
    ...over,
  });

  it('turns an incoming payment of the token into a row', () => {
    expect(incomingPaymentsToRows([payment()], 'GME', token)).toEqual([
      {
        id: 'op1',
        amount: 0.1,
        senderAddress: 'GSENDER',
        senderNickname: null,
        transactionHash: 'hash1',
        confirmedAt: Date.parse('2026-12-11T18:47:40Z'),
      },
    ]);
  });

  it('skips outgoing, other assets, other issuers and other operations', () => {
    const records = [
      payment({ to: 'GOTHER', from: 'GME' }),
      payment({ from: 'GME' }),
      payment({ asset_code: 'EURC' }),
      payment({ asset_issuer: 'GFAKE' }),
      payment({ type: 'create_account' }),
      payment({ amount: '0' }),
      payment({ transaction_hash: undefined }),
    ];
    expect(incomingPaymentsToRows(records, 'GME', token)).toEqual([]);
  });
});

describe('mergeReceivedRows', () => {
  it('keeps the server row, which knows the vaquitag, when both list the transaction', () => {
    const server = [{ ...row, transactionHash: 'HASH' }];
    const network = [{ ...row, id: 'n', senderNickname: null, transactionHash: 'hash' }, { ...row, id: 'm', transactionHash: 'other' }];
    expect(mergeReceivedRows(server, network).map((r) => r.id)).toEqual(['1', 'm']);
  });
});
