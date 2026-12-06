import { Address, xdr } from '@stellar/stellar-sdk';

import type { Target, TargetGroup, TargetKind } from './types';

export const LEDGERS_PER_DAY = 17_280;

const DEPOSIT_ID_RE = /^[0-9a-f]{64}$/;

export const keyToXdr = (key: xdr.LedgerKey): string => key.toXDR('base64');

export const instanceKey = (contractId: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );

export const wasmKey = (wasmHashHex: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHashHex, 'hex') }));

/** Lowercase 64-char hex, or null when the DB value cannot be a `BytesN<32>` id. */
export const normalizeDepositId = (raw: string): string | null => {
  const hex = raw.trim().toLowerCase().replace(/^0x/, '');
  return DEPOSIT_ID_RE.test(hex) ? hex : null;
};

/**
 * `DataKey::Positions(BytesN<32>)` of the pool, as `#[contracttype]` encodes an
 * enum variant with data: `ScVec[Symbol("Positions"), Bytes(id)]`, persistent.
 */
export const positionKey = (poolId: string, depositIdHex: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(poolId).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Positions'), xdr.ScVal.scvBytes(Buffer.from(depositIdHex, 'hex'))]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );

export const target = (group: TargetGroup, kind: TargetKind, label: string, key: xdr.LedgerKey): Target => ({
  group,
  kind,
  label,
  key,
  keyXdr: keyToXdr(key),
});

/** `C…` id of the contract a contract-data key belongs to, or null for any other key type. */
export const contractOfKey = (key: xdr.LedgerKey): string | null => {
  if (key.switch() !== xdr.LedgerEntryType.contractData()) return null;
  return Address.fromScAddress(key.contractData().contract()).toString();
};

export const isPersistentData = (key: xdr.LedgerKey): boolean =>
  key.switch() === xdr.LedgerEntryType.contractData() &&
  key.contractData().durability() === xdr.ContractDataDurability.persistent();

export const isInstanceKey = (key: xdr.LedgerKey): boolean =>
  isPersistentData(key) && key.contractData().key().switch() === xdr.ScValType.scvLedgerKeyContractInstance();

export const isCodeKey = (key: xdr.LedgerKey): boolean => key.switch() === xdr.LedgerEntryType.contractCode();

export const codeHashOfKey = (key: xdr.LedgerKey): string => key.contractCode().hash().toString('hex');

export const shortId = (value: string): string => (value.length > 10 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value);

export const daysToLedgers = (days: number): number => Math.round(days * LEDGERS_PER_DAY);
