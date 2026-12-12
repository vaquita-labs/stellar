import { toBaseUnits } from './sorobanTx';
import { formatBaseUnits, usdcToShares } from './vaultQueries';

/**
 * Stroops of margin used ONLY when the withdraw cannot be simulated
 * (`planWithdrawShares` falls back to it). One stroop per rounding step the
 * vault can introduce between the shares burned and the USDC credited:
 *
 *   1. the vault values the shares at `floor(shares * totalManaged / totalSupply)`
 *      (already neutralised by `usdcToShares` rounding the share count UP),
 *   2. the strategy unwinds that figure and may credit one stroop less (this is
 *      the observed `1 USDC requested, 0.9999999 credited`; the vault holds a
 *      single USDC strategy, so one step),
 *   3. one stroop of slack for the share granularity itself.
 *
 * Three stroops, not the old 1000. It is a heuristic for the fallback path only:
 * `payableAmount` still floors the payment at the real credit, so a miss costs
 * the recipient a stroop, never a bounced payment.
 */
export const WITHDRAW_FALLBACK_STROOPS = 3n;

/** Upper bound on simulate calls while searching for the smallest sufficient share count. */
const MAX_SIMULATIONS = 6;

/**
 * Shares to burn so a withdrawal of `usdcRaw` credits EXACTLY that much (or as
 * close above it as one share allows), instead of asking for a padded figure.
 *
 * How much a withdrawal credits is decided on-chain by the strategy's rounding as
 * it unwinds, not by the shares alone, so the only reliable way to know it is to
 * run the vault's own `withdraw` in simulation (it returns the amounts out). The
 * lower bound is `usdcToShares` (vault-level ceil, nothing smaller can work);
 * from there the share count goes up until the simulated credit covers the
 * target. Credit never decreases as shares go up and the share price only rises
 * between simulation and execution, so the result also holds at submit time.
 *
 * `simulateCredit` returning null means the simulation is unavailable: the plan
 * falls back to asking for `WITHDRAW_FALLBACK_STROOPS` more, which is idle USDC
 * in the user's own wallet either way. The result is capped at `balance` (a
 * request past the position burns the position and credits less; callers floor
 * the payment with `payableAmount`).
 */
export const planWithdrawShares = async ({
  usdcRaw,
  totalSupply,
  totalManaged,
  balance,
  simulateCredit,
}: {
  usdcRaw: bigint;
  totalSupply: bigint;
  totalManaged: bigint;
  balance: bigint;
  simulateCredit: (shares: bigint) => Promise<bigint | null>;
}): Promise<bigint> => {
  const cap = (shares: bigint) => (shares > balance ? balance : shares);
  let shares = cap(usdcToShares(usdcRaw, totalSupply, totalManaged));
  if (shares <= 0n) return shares;

  for (let i = 0; i < MAX_SIMULATIONS; i++) {
    let credit: bigint | null;
    try {
      credit = await simulateCredit(shares);
    } catch {
      credit = null;
    }
    if (credit === null || credit <= 0n) break;
    if (credit >= usdcRaw || shares >= balance) return shares;
    shares = cap(shares + (usdcRaw - credit));
  }
  // Simulation unavailable or did not converge: pad by the rounding steps, and
  // never go below what the search had already reached.
  const padded = cap(usdcToShares(usdcRaw + WITHDRAW_FALLBACK_STROOPS, totalSupply, totalManaged));
  return padded > shares ? padded : shares;
};

/**
 * USDC the payment leg sends: the figure the user approved, floored at what the
 * withdrawal actually credited.
 *
 * It is a floor rather than the requested figure because the margin cannot be
 * guaranteed — a withdrawal that empties the position is clamped at the share
 * balance and credits less than it asked for, and paying the full figure there
 * bounces with `op_underfunded`, stranding the money in the wallet with the
 * withdrawal already settled. A full withdrawal sends the whole credit, which
 * carries interest the typed amount does not.
 */
export const payableAmount = (
  creditedBase: bigint,
  requested: string,
  decimals: number,
  { withdrawAll }: { withdrawAll: boolean },
): string => {
  const requestedBase = toBaseUnits(requested, decimals);
  return formatBaseUnits(withdrawAll || creditedBase < requestedBase ? creditedBase : requestedBase, decimals);
};
