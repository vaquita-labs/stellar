import { describe, expect, it } from 'vitest';
import { PollarTxError, TxPendingError } from '@/networks/stellar/pollarError';
import { parseVaultError } from '@/networks/stellar/vaultError';
import { humanizeTxError, isTransientTxError } from './txError';

describe('humanizeTxError', () => {
  it('reports a still-confirming transaction without inviting a retry', () => {
    const result = humanizeTxError(new TxPendingError('HASH'));

    expect(result.pending).toBe(true);
    expect(result.hash).toBe('HASH');
    expect(result.title).toContain('still confirming');
    expect(result.title).not.toMatch(/try again\.$/);
  });

  it('reads a declined signature as a cancellation, not a failure', () => {
    expect(humanizeTxError(new Error('User declined the signature request in the wallet')).title).toBe(
      'You cancelled the signature. No changes were made.',
    );
    expect(humanizeTxError('The user rejected the transaction').title).toContain('cancelled the signature');
  });

  it('does not read a network, sponsor or contract rejection as a cancellation', () => {
    for (const raw of [
      'The network rejected the transaction',
      'Transaction rejected by sponsor: fee above limit',
      'Request rejected',
    ]) {
      expect(humanizeTxError(new Error(raw)).title).not.toContain('cancelled');
    }
    expect(humanizeTxError('User rejected the request').title).toContain('cancelled the signature');
    expect(humanizeTxError('Transaction was rejected by the user').title).toContain('cancelled the signature');
  });

  it('explains a fee-limit refusal by its Pollar code, even when the text says rejected', () => {
    const typed = humanizeTxError(new PollarTxError('User declined the signature request in the wallet', 'TX_FEE_LIMIT_EXCEEDED'));
    expect(typed.title).toContain('network fee');
    expect(typed.title).toContain('Nothing was charged');

    // A caller that rewraps the error as a plain Error still carries the code in the text.
    const rewrapped = humanizeTxError(new Error('Fee rejected [TX_FEE_LIMIT_EXCEEDED]'));
    expect(rewrapped.title).toBe(typed.title);
  });

  it('maps other Pollar codes, and never an unknown one to a cancellation', () => {
    expect(humanizeTxError(new PollarTxError('x', 'OPERATION_BLOCKED')).title).toContain("isn't available right now");
    expect(humanizeTxError(new PollarTxError('x', 'TX_NO_TRUSTLINE')).title).toContain('trustline');
    expect(humanizeTxError(new PollarTxError('rejected', 'TX_BAD_SEQUENCE')).title).toBe(
      "We couldn't complete the transaction. Please try again in a moment.",
    );
    // A sign failure is the one code that can still be the user cancelling.
    expect(humanizeTxError(new PollarTxError('User declined', 'TX_SIGN_FAILED')).title).toContain('cancelled');
  });

  it('maps a known contract error to its explanation', () => {
    expect(humanizeTxError(new Error('HostError: Error(Contract, #10)')).title).toContain("don't have enough USDC");
    expect(humanizeTxError(new Error('Error(Contract, #13)')).title).toContain('trustline');
  });

  it('maps an unknown contract error to the generic rejection', () => {
    expect(humanizeTxError(new Error('Error(Contract, #999)')).title).toBe(
      'The network rejected the transaction. Please try again.',
    );
  });

  it('explica el rechazo del vault y conserva el código para el log', () => {
    // Este es el caso de la pantalla de fondos ociosos: antes el código se
    // perdía en el rethrow y esto devolvía el genérico.
    const result = humanizeTxError(parseVaultError(new Error('HostError: Error(Contract, #451)')));

    expect(result.title).toBe('Amount is too small');
    expect(result.raw).toContain('#451');
  });

  it('no matchea el texto traducido, solo el error tipado', () => {
    // Si algún día alguien "arregla" esto agregando /too small/i a la escalera
    // de regex, esta prueba se rompe: ese atajo funciona en inglés y se cae en
    // cuanto el usuario tiene la app en español.
    expect(humanizeTxError(new Error('Amount is too small')).title).toBe(
      "We couldn't complete the transaction. Please try again in a moment.",
    );
  });

  it('tells the user to check the balance before retrying a timeout', () => {
    const result = humanizeTxError(new Error('request timed out'));

    // A timeout can hide an already-submitted transaction, so it never promises
    // that repeating is safe.
    expect(result.title).toContain('Check your balance');
    expect(result.pending).toBeUndefined();
  });

  it('never leaks a raw SDK message into the title', () => {
    const result = humanizeTxError(new Error('Pollar withdraw failed'));

    expect(result.title).toBe("We couldn't complete the transaction. Please try again in a moment.");
    expect(result.raw).toBe('Pollar withdraw failed');
  });

  it('handles an empty or missing error', () => {
    expect(humanizeTxError(null).title).toBe("We couldn't complete the transaction. Please try again in a moment.");
    expect(humanizeTxError(null).raw).toBe('');
  });
});

describe('isTransientTxError', () => {
  it('is true for a request that never came back', () => {
    expect(isTransientTxError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransientTxError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(isTransientTxError(new Error('Load failed'))).toBe(true);
  });

  it('is false for a refusal, a verdict or a transaction still in flight', () => {
    expect(isTransientTxError(new Error('User declined the signature request in the wallet'))).toBe(false);
    expect(isTransientTxError(new Error('The network rejected the transaction'))).toBe(false);
    expect(isTransientTxError(new Error('Failed to fetch [TX_FEE_LIMIT_EXCEEDED]'))).toBe(false);
    expect(isTransientTxError(new PollarTxError('Failed to fetch', 'TX_CONTRACT_FAILED'))).toBe(false);
    expect(isTransientTxError(new TxPendingError('HASH'))).toBe(false);
    expect(isTransientTxError(new Error('Error(Contract, #10) fetch'))).toBe(false);
    expect(isTransientTxError(new Error('Pollar deposit failed'))).toBe(false);
    expect(isTransientTxError(undefined)).toBe(false);
  });
});
