import { describe, expect, it } from 'vitest';

import { instanceKey, keyToXdr, normalizeDepositId, positionKey, wasmKey } from './keys';

// Fixtures made with `stellar xdr encode --type LedgerKey` (stellar-cli 28.1.0).
const POOL = 'CDTTAZ3NK4MMDHK2C3I6LRDT4YADJZ2QXINKLKQNZUVX7OTUKQNCQGC4';

describe('ledger keys', () => {
  it('positionKey matches the contract encoding of DataKey::Positions(BytesN<32>)', () => {
    expect(keyToXdr(positionKey(POOL, 'ab'.repeat(32)))).toBe(
      'AAAABgAAAAHnMGdtVxjBnVoW0eXEc+YANOdQuhqlqg3NK3+6dFQaKAAAABAAAAABAAAAAgAAAA8AAAAJUG9zaXRpb25zAAAAAAAADQAAACCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urqwAAAAE=',
    );
  });

  it('instanceKey and wasmKey match the CLI encoding', () => {
    expect(keyToXdr(instanceKey(POOL))).toBe('AAAABgAAAAHnMGdtVxjBnVoW0eXEc+YANOdQuhqlqg3NK3+6dFQaKAAAABQAAAAB');
    expect(keyToXdr(wasmKey('7c16b767fa3f60f6468fde431a738c210892896b10aa32457f4e88245a281537'))).toBe(
      'AAAAB3wWt2f6P2D2Ro/eQxpzjCEIkolrEKoyRX9OiCRaKBU3',
    );
  });

  it('normalizeDepositId accepts 32-byte hex in any case or with 0x, and rejects the rest', () => {
    expect(normalizeDepositId(`0x${'AB'.repeat(32)}`)).toBe('ab'.repeat(32));
    expect(normalizeDepositId('ab'.repeat(31))).toBeNull();
    expect(normalizeDepositId('zz'.repeat(32))).toBeNull();
  });
});
