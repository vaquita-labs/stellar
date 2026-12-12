import { describe, expect, it } from 'vitest';
import { formatLiveBalance } from './LiveBalance';

describe('formatLiveBalance', () => {
  // QA BUG-037: right after depositing 0.60 the vault valued it at 0.59999994.
  it('shows $0.60 and zero sub-digits for a balance a few stroops under the cent', () => {
    expect(formatLiveBalance(0.59999994, 8)).toEqual({ big: '$0.60', sub: '000000' });
    expect(formatLiveBalance(0.1999999, 8)).toEqual({ big: '$0.20', sub: '000000' });
  });

  it('keeps flooring real balances, big and small digits consistent', () => {
    expect(formatLiveBalance(0.595, 8)).toEqual({ big: '$0.59', sub: '500000' });
    expect(formatLiveBalance(0.60000004, 8)).toEqual({ big: '$0.60', sub: '000004' });
    expect(formatLiveBalance(12.34567891, 8)).toEqual({ big: '$12.34', sub: '567891' });
  });
});
