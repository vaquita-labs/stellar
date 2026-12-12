import { describe, expect, it } from 'vitest';
import { toBaseUnits } from './sorobanTx';
import { payableAmount, planWithdrawShares, WITHDRAW_FALLBACK_STROOPS } from './withdrawAmounts';

const USDC_DECIMALS = 7;
/** One stroop: the smallest USDC amount the chain can represent. */
const STROOP = 1n;
const usdc = (human: string) => toBaseUnits(human, USDC_DECIMALS);

describe('payableAmount', () => {
  // El caso que originó todo: se pidió 1 USDC y el vault acreditó un stroop
  // menos. Pagar el pedido rebota con `op_underfunded` y deja la plata en la
  // wallet con el retiro ya hecho.
  it('sends the credit when it lands short of the requested amount', () => {
    expect(payableAmount(usdc('1') - STROOP, '1', USDC_DECIMALS, { withdrawAll: false })).toBe('0.9999999');
  });

  // Lo que deja el margen: entró de más, y el destino cobra el número redondo.
  it('sends the requested figure when the credit covers it', () => {
    expect(payableAmount(usdc('1.0001'), '1', USDC_DECIMALS, { withdrawAll: false })).toBe('1.0000000');
  });

  it('sends the requested figure when the credit matches it exactly', () => {
    expect(payableAmount(usdc('1'), '1', USDC_DECIMALS, { withdrawAll: false })).toBe('1.0000000');
  });

  // Retirar TODO saca la posición entera, que con los intereses del último
  // bloque es más que el monto tecleado. Ahí se manda lo que llegó, no lo
  // pedido, o quedaría polvo rindiendo en un ahorro que el usuario cerró.
  it('sends the whole credit on a full withdrawal, even above the typed amount', () => {
    expect(payableAmount(usdc('1.00042'), '1', USDC_DECIMALS, { withdrawAll: true })).toBe('1.0004200');
  });

  it('sends the whole credit on a full withdrawal that came up short', () => {
    expect(payableAmount(usdc('1') - STROOP, '1', USDC_DECIMALS, { withdrawAll: true })).toBe('0.9999999');
  });

  // Una posición vaciada se clampea al saldo de shares y acredita bastante menos
  // de lo pedido: el piso tiene que aguantar eso igual que un stroop.
  it('survives a credit far below the request, not just one stroop', () => {
    expect(payableAmount(usdc('0.5'), '1', USDC_DECIMALS, { withdrawAll: false })).toBe('0.5000000');
  });
});

describe('planWithdrawShares', () => {
  // Share price 1.0: shares and stroops are interchangeable, which keeps the
  // arithmetic readable. The strategy credits `shares - lossy` stroops.
  const base = { totalSupply: 1_000_000_0000000n, totalManaged: 1_000_000_0000000n, balance: usdc('100') };
  const target = usdc('1');
  const lossy = (loss: bigint) => async (shares: bigint) => shares - loss;

  it('burns exactly the target when the strategy loses nothing', async () => {
    const shares = await planWithdrawShares({ ...base, usdcRaw: target, simulateCredit: lossy(0n) });
    expect(shares).toBe(target);
  });

  // The incident: 1 USDC asked, 0.9999999 credited. The plan adds exactly the
  // missing stroop, not a 1000-stroop margin.
  it('adds only the shortfall when the strategy credits one stroop short', async () => {
    const shares = await planWithdrawShares({ ...base, usdcRaw: target, simulateCredit: lossy(1n) });
    expect(shares).toBe(target + STROOP);
    expect(shares - target).toBeLessThan(usdc('0.0001'));
  });

  it('never burns more than the position', async () => {
    const shares = await planWithdrawShares({
      ...base,
      balance: target - 5n,
      usdcRaw: target,
      simulateCredit: lossy(1n),
    });
    expect(shares).toBe(target - 5n);
  });

  it('falls back to the rounding-step margin when the simulation is unavailable', async () => {
    const shares = await planWithdrawShares({ ...base, usdcRaw: target, simulateCredit: async () => null });
    expect(shares).toBe(target + WITHDRAW_FALLBACK_STROOPS);
  });

  it('falls back when the simulation throws', async () => {
    const shares = await planWithdrawShares({
      ...base,
      usdcRaw: target,
      simulateCredit: async () => {
        throw new Error('rpc down');
      },
    });
    expect(shares).toBe(target + WITHDRAW_FALLBACK_STROOPS);
  });

  it('keeps the fallback margin to a handful of stroops', () => {
    expect(WITHDRAW_FALLBACK_STROOPS).toBeLessThanOrEqual(5n);
  });

  it('rounds shares up when the vault has appreciated (price above 1)', async () => {
    // 1 share = 1.1 stroop. Vault-level ceil: ceil(10 * 1e7 / 1.1) shares.
    const totalSupply = 1_000_000_0000000n;
    const totalManaged = 1_100_000_0000000n;
    const credit = async (shares: bigint) => (shares * totalManaged) / totalSupply;
    const shares = await planWithdrawShares({
      totalSupply,
      totalManaged,
      balance: usdc('100'),
      usdcRaw: usdc('10'),
      simulateCredit: credit,
    });
    expect(await credit(shares)).toBeGreaterThanOrEqual(usdc('10'));
    expect(await credit(shares - 1n)).toBeLessThan(usdc('10'));
  });

  it('returns zero for a position with no shares', async () => {
    expect(await planWithdrawShares({ ...base, balance: 0n, usdcRaw: target, simulateCredit: lossy(0n) })).toBe(0n);
  });
});

describe('the two together', () => {
  const requested = '1';

  // What the user sees must match what leaves: a credit that covers the target
  // pays the round figure.
  it('pays the round figure for the credit the plan lands on', async () => {
    const shares = await planWithdrawShares({
      usdcRaw: usdc(requested),
      totalSupply: 10n ** 12n,
      totalManaged: 10n ** 12n,
      balance: usdc('50'),
      simulateCredit: async (s) => s - STROOP,
    });
    expect(payableAmount(shares - STROOP, requested, USDC_DECIMALS, { withdrawAll: false })).toBe('1.0000000');
  });

  it('still pays, just less, when the credit ends short of the request', () => {
    expect(payableAmount(usdc(requested) - STROOP, requested, USDC_DECIMALS, { withdrawAll: false })).toBe('0.9999999');
  });
});
