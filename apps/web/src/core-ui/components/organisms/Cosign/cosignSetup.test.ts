import { describe, expect, it } from 'vitest';
import { batchTrustAssets, isDeferredAsset, isSetupRequest, setupBatch, visibleRequests } from './cosignSetup';

const account = { kind: 'ACCOUNT', intent: 'add_accounts', operation: undefined, details: {} } as never;
const trust = (asset: string) => ({ kind: 'TX', intent: 'sign', operation: 'change_trust', details: { assetCode: asset } }) as never;
const payment = { kind: 'TX', intent: 'sign', operation: 'payment', details: {} } as never;

describe('isSetupRequest', () => {
  it('recognizes the account and the trustlines, not a payment', () => {
    expect(isSetupRequest(account)).toBe(true);
    expect(isSetupRequest(trust('USDC'))).toBe(true);
    expect(isSetupRequest(payment)).toBe(false);
  });
});

describe('isDeferredAsset', () => {
  const onDemand = ['ARS'];
  it('defers a trustline on the on-demand list', () => {
    expect(isDeferredAsset(trust('ARS'), [], onDemand)).toBe(true);
    expect(isDeferredAsset(trust('ars'), [], onDemand)).toBe(true);
  });
  it('does not defer other assets, other requests, or one someone asked for', () => {
    expect(isDeferredAsset(trust('USDC'), [], onDemand)).toBe(false);
    expect(isDeferredAsset(payment, [], onDemand)).toBe(false);
    expect(isDeferredAsset(trust('ARS'), ['ARS'], onDemand)).toBe(false);
  });
  it('defers nothing by default: a hidden request would still be pending for the flows that wait on it', () => {
    expect(isDeferredAsset(trust('ARS'))).toBe(false);
  });
});

describe('visibleRequests', () => {
  const list = [account, trust('USDC'), trust('ARS')];
  it('shows every request by default, ARS included, so it is approved with the rest of the setup', () => {
    expect(visibleRequests(list)).toEqual(list);
  });
  it('leaves an on-demand asset out until a flow asks for it', () => {
    expect(visibleRequests(list, [], ['ARS'])).toEqual([account, trust('USDC')]);
    expect(visibleRequests(list, ['ARS'], ['ARS'])).toEqual(list);
  });
});

describe('setupBatch (one approval instead of three)', () => {
  it('groups the setup requests, account first', () => {
    const batch = setupBatch([trust('USDC'), account]);
    expect(batch).toEqual([account, trust('USDC')]);
  });
  it('is empty when the first request is not setup', () => {
    expect(setupBatch([payment, account])).toEqual([]);
    expect(setupBatch([])).toEqual([]);
  });
  it('never drags a payment into the batch', () => {
    expect(setupBatch([account, payment, trust('USDC')])).toEqual([account, trust('USDC')]);
  });
});

describe('batchTrustAssets', () => {
  it('lists the assets the batch enables', () => {
    expect(batchTrustAssets([account, trust('USDC')])).toEqual(['USDC']);
  });
});
