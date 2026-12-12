import { prisma } from '@vaquita/db';
import { stellarNetworkNameToDefindexHttpNetwork } from '../stellar/defindexApy';
import { readVaultApySnapshot } from '../stellar/vaultApySnapshot';

/**
 * What the flexible (DeFi) savings earned, per day, month or year.
 *
 * Nothing on chain hands out "interest earned": the vault only exposes a
 * balance. What the server does have is `wallet_balance_history`, an
 * append-only trail of that balance taken whenever the app refreshed it, and
 * `vault_flows`, every deposit into and withdrawal out of the vault. Between
 * two samples the balance moved by (earnings + deposits - withdrawals), so the
 * earnings of that stretch are the balance delta with the flows taken back
 * out. That gain is spread evenly over the stretch, and each bucket collects
 * the part of every stretch that falls inside it.
 *
 * Samples come when the user opens the app, not on a schedule, so a bucket
 * with no sample inside is `estimated`: its figure is the share of a stretch
 * that spans it. After the last sample the wallet's average pace is carried
 * forward to `now`, estimated too. Before the first sample there is nothing to
 * say, and `firstSampleAt` tells the client how far back the figures go.
 *
 * A figure already shown must not move when a later sample arrives (BUG-047: a
 * closed day went from $0.0006 to $0.0004 and the total from $0.0011 to $0.0008
 * with no movement in the account). Two things used to move it:
 *
 *  - The carried-forward pace was the LAST stretch's pace. A stretch of a few
 *    minutes measures noise (the balance has seven decimals), and that noise was
 *    painted over every day up to `now`. The pace is now the average over the
 *    wallet's whole measured history, which one more sample barely shifts.
 *  - When the next sample arrived, its stretch was spread evenly over the whole
 *    gap, rewriting the days that had already been closed with the carried pace.
 *    A stretch's gain is now booked causally: each day it covers before the one
 *    holding the closing sample gets what the pace known when the stretch began
 *    projected (the same figure the earlier read showed), and the closing day
 *    takes the rest, the true-up. Only a stretch that earned less than that
 *    projection can lower an earlier day, and then the sample is the real figure.
 *
 * A stretch that outruns the vault's APY is not yield. A deposit whose ledger
 * row landed after the balance sample (or never landed) shows up as the whole
 * increase, and that pace would otherwise be painted onto every day of the gap
 * and carried forward until the next sample. The ceiling zeros that stretch,
 * so the days stay at nothing instead of at the size of the deposit.
 *
 * Locked positions (the 1, 3 and 6 month terms) are not part of this on
 * purpose: their interest is a contract figure known at deposit time, not
 * something measured.
 */

export type EarningsPeriod = 'daily' | 'monthly' | 'yearly';

export const EARNINGS_PERIODS: EarningsPeriod[] = ['daily', 'monthly', 'yearly'];
/** Bars per period when the client does not say. */
export const DEFAULT_BUCKETS: Record<EarningsPeriod, number> = { daily: 7, monthly: 6, yearly: 3 };
export const MAX_BUCKETS = 60;

/**
 * How far above the vault's APY a stretch may run and still count as yield.
 *
 * Four times the rate leaves room for a strategy that moves during the day.
 * It does not leave room for a deposit: that pace is hundreds of times the
 * APY, and the ceiling sends the stretch to zero rather than trimming it.
 */
export const YIELD_RATE_MARGIN = 4;

/**
 * The ceiling when the vault's own APY is not on hand.
 *
 * Twenty percent is already several times the flexible rate. Times the margin
 * above, a missing snapshot still refuses a deposit counted as earnings, and
 * still lets a real day through.
 */
export const YIELD_APY_FALLBACK_PERCENT = 20;

/** Annual percent and the multiple of it a stretch is allowed to reach. */
export interface YieldCeiling {
  apyPercent: number;
  margin: number;
}

export interface BalanceSample {
  /** Epoch ms. */
  observedAt: number;
  /** The flexible balance at that instant, in USDC. */
  balance: number;
}

export interface BalanceFlow {
  /** Epoch ms. */
  confirmedAt: number;
  direction: 'deposit' | 'withdraw';
  amount: number;
}

export interface Bucket {
  /** Epoch ms, inclusive. */
  start: number;
  /** Epoch ms, exclusive. */
  end: number;
}

export interface EarningsBucket {
  start: string;
  end: string;
  earned: number;
  /** No sample fell inside the bucket: its figure is interpolated or carried forward. */
  estimated: boolean;
}

export interface PassiveEarnings {
  currency: 'USDC';
  period: EarningsPeriod;
  timeZone: string;
  buckets: EarningsBucket[];
  /** Everything the flexible savings earned since the first sample. */
  totalEarned: number;
  firstSampleAt: string | null;
  asOf: string;
}

// --- Calendar buckets in the user's time zone ----------------------------------

const PARTS = new Map<string, Intl.DateTimeFormat>();

const formatter = (timeZone: string): Intl.DateTimeFormat => {
  let f = PARTS.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    PARTS.set(timeZone, f);
  }
  return f;
};

/** Whether the runtime knows the zone; an unknown one would throw on every call. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock parts of an instant in a zone, and that zone's offset at the instant. */
function zoned(ts: number, timeZone: string): { y: number; m: number; d: number; offsetMs: number } {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(new Date(ts))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  const localAsUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  // The offset is a whole number of minutes everywhere; the rounding drops the sub-second part of `ts`.
  const offsetMs = Math.round((localAsUtc - ts) / 60_000) * 60_000;
  return { y: parts.year!, m: parts.month! - 1, d: parts.day!, offsetMs };
}

/** The instant a local calendar date starts, in the zone. */
function zonedStart(y: number, m: number, d: number, timeZone: string): number {
  // Resolve the offset at (roughly) that instant, then once more at the
  // result, so a DST change on that very date lands on the right side.
  const guess = Date.UTC(y, m, d) - zoned(Date.UTC(y, m, d), timeZone).offsetMs;
  return Date.UTC(y, m, d) - zoned(guess, timeZone).offsetMs;
}

/** The last `count` calendar buckets of `period`, oldest first, the last one holding `now`. */
export function bucketsEndingNow(period: EarningsPeriod, count: number, now: number, timeZone: string): Bucket[] {
  const today = zoned(now, timeZone);
  const buckets: Bucket[] = [];
  for (let i = count - 1; i >= 0; i--) {
    if (period === 'daily') {
      buckets.push({
        start: zonedStart(today.y, today.m, today.d - i, timeZone),
        end: zonedStart(today.y, today.m, today.d - i + 1, timeZone),
      });
    } else if (period === 'monthly') {
      buckets.push({
        start: zonedStart(today.y, today.m - i, 1, timeZone),
        end: zonedStart(today.y, today.m - i + 1, 1, timeZone),
      });
    } else {
      buckets.push({ start: zonedStart(today.y - i, 0, 1, timeZone), end: zonedStart(today.y - i + 1, 0, 1, timeZone) });
    }
  }
  return buckets;
}

// --- The arithmetic ---------------------------------------------------------------

export interface Stretch {
  from: number;
  to: number;
  /** Earnings per ms over the stretch. */
  rate: number;
  /** Earnings over the stretch (`rate * (to - from)`). */
  gain: number;
  /** Between two real samples; false for the projection from the last sample to `now`. */
  measured: boolean;
  /**
   * The pace (per ms) the wallet's history gave before this stretch began, or
   * null when there was none. It is what an earlier read would have carried
   * over these days.
   */
  priorPace: number | null;
}

/** A slice of a stretch that lies inside one calendar day, with the earnings booked on it. */
export interface Allocation {
  from: number;
  to: number;
  amount: number;
}

/**
 * The stretches between consecutive samples, each with the pace the balance
 * grew at once the flows in it are taken out, plus one projected from the last
 * sample to `now` at the wallet's average pace so far. A negative gain (a
 * movement nobody recorded) counts as zero rather than as money lost. So does
 * a gain that outruns `ceiling`: that is a deposit or a withdrawal the ledger
 * did not put in this stretch, and such a stretch is left out of the average
 * pace so the movement is not billed to every later day.
 */
export function earningStretches(
  samples: BalanceSample[],
  flows: BalanceFlow[],
  now: number,
  ceiling?: YieldCeiling,
): Stretch[] {
  const sorted = [...samples].sort((a, b) => a.observedAt - b.observedAt);
  const stretches: Stretch[] = [];
  // Running totals of the trustworthy stretches: the average pace is gain / span.
  let paceGain = 0;
  let paceSpan = 0;
  const pace = () => (paceSpan > 0 ? paceGain / paceSpan : null);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const span = curr.observedAt - prev.observedAt;
    if (span <= 0) continue;
    let net = 0;
    for (const flow of flows) {
      if (flow.confirmedAt > prev.observedAt && flow.confirmedAt <= curr.observedAt)
        net += flow.direction === 'deposit' ? flow.amount : -flow.amount;
    }
    const rawGain = Math.max(0, curr.balance - prev.balance - net);
    const rate = yieldRate(rawGain, span, prev.balance, curr.balance, ceiling);
    const gain = rate * span;
    stretches.push({ from: prev.observedAt, to: curr.observedAt, rate, gain, measured: true, priorPace: pace() });
    // A stretch zeroed by the ceiling is a movement, not yield: its span says nothing about the pace.
    if (!(rate === 0 && rawGain > 0)) {
      paceGain += gain;
      paceSpan += span;
    }
  }
  const last = sorted[sorted.length - 1];
  if (last && now > last.observedAt) {
    const carried = pace() ?? 0;
    stretches.push({
      from: last.observedAt,
      to: now,
      rate: carried,
      gain: carried * (now - last.observedAt),
      measured: false,
      priorPace: carried,
    });
  }
  return stretches;
}

/**
 * Books each stretch's gain on the calendar days it covers.
 *
 * A projected stretch, and the first measured one (no history to project from),
 * is spread evenly. A later measured stretch is booked causally: every day
 * before the one holding its closing sample gets `priorPace * time` (capped by
 * what the stretch earned), which is exactly what the previous read showed for
 * those days; the closing day takes what is left. The slices always add up to
 * the stretch's gain.
 */
export function allocateStretches(stretches: Stretch[], timeZone: string): Allocation[] {
  const out: Allocation[] = [];
  for (const s of stretches) {
    if (s.to <= s.from) continue;
    if (s.measured === false || s.priorPace === null || s.gain <= 0) {
      out.push({ from: s.from, to: s.to, amount: s.gain });
      continue;
    }
    const cuts = dayCuts(s.from, s.to, timeZone);
    let remaining = s.gain;
    for (let i = 0; i < cuts.length - 1; i++) {
      const from = cuts[i]!;
      const to = cuts[i + 1]!;
      const isLast = i === cuts.length - 2;
      const amount = isLast ? remaining : Math.min(s.priorPace * (to - from), remaining);
      remaining -= amount;
      out.push({ from, to, amount });
    }
  }
  return out;
}

/** `from`, every local midnight strictly inside (from, to), and `to`. */
function dayCuts(from: number, to: number, timeZone: string): number[] {
  const start = zoned(from, timeZone);
  const cuts = [from];
  for (let d = 1; ; d++) {
    const midnight = zonedStart(start.y, start.m, start.d + d, timeZone);
    if (midnight >= to) break;
    if (midnight > from) cuts.push(midnight);
  }
  cuts.push(to);
  return cuts;
}

/** What the allocations add up to inside each bucket, and whether a sample backs the bucket. */
export function bucketEarnings(
  buckets: Bucket[],
  allocations: Allocation[],
  samples: BalanceSample[],
  now: number,
): EarningsBucket[] {
  return buckets.map((bucket) => {
    const end = Math.min(bucket.end, now);
    let earned = 0;
    for (const a of allocations) {
      const from = Math.max(a.from, bucket.start);
      const to = Math.min(a.to, end);
      if (to > from) earned += a.amount * ((to - from) / (a.to - a.from));
    }
    const sampled = samples.some((s) => s.observedAt >= bucket.start && s.observedAt < end);
    return {
      start: new Date(bucket.start).toISOString(),
      end: new Date(bucket.end).toISOString(),
      earned: round(earned),
      estimated: !sampled,
    };
  });
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Earnings per ms, or zero when the pace cannot be yield.
 *
 * The base is the larger of the two balances. The smaller one would put a
 * ceiling of zero on the stretch that starts from an empty vault, and the
 * real yield of that first day would disappear with the deposit. A deposit
 * counted as earnings still clears the ceiling on the larger balance.
 */
function yieldRate(gain: number, span: number, prev: number, curr: number, ceiling?: YieldCeiling): number {
  const rate = gain / span;
  if (!ceiling || ceiling.apyPercent <= 0 || ceiling.margin <= 0) return rate;
  const base = Math.max(prev, curr, 0);
  const maxRate = (base * (ceiling.apyPercent / 100) * ceiling.margin) / YEAR_MS;
  return rate > maxRate ? 0 : rate;
}

const round = (value: number) => Math.round(value * 1e7) / 1e7;

export function computePassiveEarnings(input: {
  samples: BalanceSample[];
  flows: BalanceFlow[];
  period: EarningsPeriod;
  count: number;
  timeZone: string;
  now: number;
  ceiling?: YieldCeiling;
}): PassiveEarnings {
  const { samples, flows, period, count, timeZone, now, ceiling } = input;
  const stretches = earningStretches(samples, flows, now, ceiling);
  const allocations = allocateStretches(stretches, timeZone);
  const buckets = bucketEarnings(bucketsEndingNow(period, count, now, timeZone), allocations, samples, now);
  const totalEarned = round(allocations.reduce((sum, a) => sum + a.amount, 0));
  const first = samples.length ? Math.min(...samples.map((s) => s.observedAt)) : null;
  return {
    currency: 'USDC',
    period,
    timeZone,
    buckets,
    totalEarned,
    firstSampleAt: first === null ? null : new Date(first).toISOString(),
    asOf: new Date(now).toISOString(),
  };
}

// --- Reading the trail ----------------------------------------------------------

/**
 * The APY the ceiling is measured against.
 *
 * The snapshot is the vault's own rate. When it is missing, stale, or the
 * read fails, the fallback still refuses a deposit-sized stretch: earnings
 * must not depend on the APY cache being warm.
 */
async function flexibleYieldApyPercent(tokenId: number): Promise<number> {
  try {
    const token = await prisma.token.findFirst({
      where: { id: tokenId, deletedAt: null },
      select: { defindexVaultContractAddress: true },
    });
    const vaultAddress = token?.defindexVaultContractAddress;
    if (!vaultAddress) return YIELD_APY_FALLBACK_PERCENT;
    const config = await prisma.config.findFirst({ select: { networkName: true } });
    const network = stellarNetworkNameToDefindexHttpNetwork(config?.networkName ?? '');
    if (!network) return YIELD_APY_FALLBACK_PERCENT;
    const apy = await readVaultApySnapshot(network, vaultAddress);
    return apy != null && apy > 0 ? apy : YIELD_APY_FALLBACK_PERCENT;
  } catch {
    return YIELD_APY_FALLBACK_PERCENT;
  }
}

/** The wallet's flexible earnings from the stored samples and flows. */
export async function getPassiveEarnings(input: {
  walletAddress: string;
  tokenId: number;
  period: EarningsPeriod;
  count: number;
  timeZone: string;
  now?: number;
}): Promise<PassiveEarnings> {
  const now = input.now ?? Date.now();
  const rows = await prisma.walletBalanceHistory.findMany({
    where: { walletAddress: input.walletAddress, tokenId: input.tokenId, observedAt: { lte: new Date(now) } },
    orderBy: { observedAt: 'asc' },
    select: { observedAt: true, blendUsdc: true, vaultUsdc: true },
  });
  // Both products are flexible savings; a wallet holds one of them at a time
  // and the migration between them is recorded as two flows that cancel out.
  const samples: BalanceSample[] = rows.map((r) => ({
    observedAt: r.observedAt.getTime(),
    balance: Number(r.blendUsdc) + Number(r.vaultUsdc),
  }));
  const flowRows = samples.length
    ? await prisma.vaultFlow.findMany({
        where: {
          walletAddress: input.walletAddress,
          tokenId: input.tokenId,
          deletedAt: null,
          confirmedAt: { gt: new Date(samples[0]!.observedAt), lte: new Date(now) },
        },
        select: { confirmedAt: true, direction: true, amount: true },
      })
    : [];
  const flows: BalanceFlow[] = flowRows.map((f) => ({
    confirmedAt: f.confirmedAt.getTime(),
    direction: f.direction === 'withdraw' ? 'withdraw' : 'deposit',
    amount: Number(f.amount),
  }));
  const ceiling = { apyPercent: await flexibleYieldApyPercent(input.tokenId), margin: YIELD_RATE_MARGIN };
  return computePassiveEarnings({ samples, flows, period: input.period, count: input.count, timeZone: input.timeZone, now, ceiling });
}
