import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  walletBalanceHistory: { findMany: vi.fn() },
  vaultFlow: { findMany: vi.fn() },
}));

vi.mock('@vaquita/db', () => ({ prisma }));

const {
  MAX_BUCKETS,
  allocateStretches,
  bucketEarnings,
  bucketsEndingNow,
  computePassiveEarnings,
  earningStretches,
  getPassiveEarnings,
  isValidTimeZone,
} = await import('./index');

const DAY = 86_400_000;
const TZ = 'America/La_Paz'; // UTC-4, no DST
// 2026-10-28 15:00 La Paz = 19:00 UTC
const NOW = Date.UTC(2026, 9, 28, 19, 0, 0);
const midnight = (d: number) => Date.UTC(2026, 9, d, 4, 0, 0);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('bucketsEndingNow', () => {
  it('cuts calendar days in the zone, the last one holding now', () => {
    const b = bucketsEndingNow('daily', 3, NOW, TZ);
    expect(b.map((x) => [x.start, x.end])).toEqual([
      [midnight(26), midnight(27)],
      [midnight(27), midnight(28)],
      [midnight(28), midnight(29)],
    ]);
  });

  it('cuts months and years in the zone', () => {
    const m = bucketsEndingNow('monthly', 2, NOW, TZ);
    expect(m[0]!.start).toBe(Date.UTC(2026, 8, 1, 4));
    expect(m[1]!.start).toBe(Date.UTC(2026, 9, 1, 4));
    expect(m[1]!.end).toBe(Date.UTC(2026, 10, 1, 4));
    const y = bucketsEndingNow('yearly', 2, NOW, TZ);
    expect(y.map((x) => new Date(x.start).toISOString())).toEqual(['2025-01-01T04:00:00.000Z', '2026-01-01T04:00:00.000Z']);
  });

  it('follows the zone, not the server clock', () => {
    const tokyo = bucketsEndingNow('daily', 1, NOW, 'Asia/Tokyo'); // 04:00 on the 29th there
    expect(new Date(tokyo[0]!.start).toISOString()).toBe('2026-10-28T15:00:00.000Z');
    expect(isValidTimeZone('Nowhere/Land')).toBe(false);
    expect(isValidTimeZone('UTC')).toBe(true);
  });

  it('shortens the calendar day that springs forward for DST', () => {
    // America/New_York sprang forward on 2026-03-08 at 02:00 local → that day is 23 hours.
    const springForwardAfternoon = Date.UTC(2026, 2, 8, 19, 0, 0); // 15:00 EDT
    const day = bucketsEndingNow('daily', 1, springForwardAfternoon, 'America/New_York')[0]!;
    expect(day.end - day.start).toBe(23 * 3_600_000);

    const nextAfternoon = Date.UTC(2026, 2, 9, 19, 0, 0);
    const next = bucketsEndingNow('daily', 1, nextAfternoon, 'America/New_York')[0]!;
    expect(next.end - next.start).toBe(DAY);
  });

  it('accepts a single bucket and the maximum count', () => {
    expect(bucketsEndingNow('daily', 1, NOW, TZ)).toHaveLength(1);
    expect(bucketsEndingNow('daily', MAX_BUCKETS, NOW, TZ)).toHaveLength(MAX_BUCKETS);
  });
});

describe('earningStretches', () => {
  it('takes the flows back out of the balance delta', () => {
    const samples = [
      { observedAt: 0, balance: 100 },
      { observedAt: DAY, balance: 150.5 }, // +50 deposited, +0.5 earned
      { observedAt: 2 * DAY, balance: 120.7 }, // -30 withdrawn, +0.2 earned
    ];
    const flows = [
      { confirmedAt: DAY / 2, direction: 'deposit' as const, amount: 50 },
      { confirmedAt: DAY * 1.5, direction: 'withdraw' as const, amount: 30 },
    ];
    const s = earningStretches(samples, flows, 2 * DAY);
    expect(s).toHaveLength(2);
    expect(s[0]!.rate * DAY).toBeCloseTo(0.5, 9);
    expect(s[1]!.rate * DAY).toBeCloseTo(0.2, 9);
  });

  it('nets a deposit and a withdraw inside the same stretch', () => {
    // +40 deposit, -10 withdraw, balance rose by 31 → 1 earned.
    const samples = [
      { observedAt: 0, balance: 100 },
      { observedAt: DAY, balance: 131 },
    ];
    const flows = [
      { confirmedAt: DAY / 3, direction: 'deposit' as const, amount: 40 },
      { confirmedAt: (2 * DAY) / 3, direction: 'withdraw' as const, amount: 10 },
    ];
    const s = earningStretches(samples, flows, DAY);
    expect(s).toHaveLength(1);
    expect(s[0]!.rate * DAY).toBeCloseTo(1, 9);
  });

  it('counts a flow confirmed exactly on the later sample, and ignores one before the first', () => {
    const samples = [
      { observedAt: DAY, balance: 100 },
      { observedAt: 2 * DAY, balance: 160 },
    ];
    const flows = [
      { confirmedAt: DAY - 1, direction: 'deposit' as const, amount: 99 }, // before the stretch
      { confirmedAt: 2 * DAY, direction: 'deposit' as const, amount: 50 }, // on the later sample
    ];
    const s = earningStretches(samples, flows, 2 * DAY);
    expect(s).toHaveLength(1);
    expect(s[0]!.rate * DAY).toBeCloseTo(10, 9); // 160 - 100 - 50
  });

  it('never reports a loss, and carries the average pace so far to now', () => {
    const samples = [
      { observedAt: 0, balance: 100 },
      { observedAt: DAY, balance: 90 }, // a withdrawal nobody recorded
      { observedAt: 2 * DAY, balance: 91 },
    ];
    const s = earningStretches(samples, [], 3 * DAY);
    expect(s[0]!.rate).toBe(0);
    expect(s[1]!.rate * DAY).toBeCloseTo(1, 9);
    // The loss day counts as a day of nothing: (0 + 1) over two days = 0.5 a day, not the last day's 1.
    expect(s[2]).toMatchObject({ from: 2 * DAY, to: 3 * DAY, measured: false });
    expect(s[2]!.rate * DAY).toBeCloseTo(0.5, 9);
  });

  it('treats an unrecorded drop as zero even when a partial flow is present', () => {
    // Balance fell by 20 while only 5 was withdrawn on record → remaining 15 is not a loss.
    const samples = [
      { observedAt: 0, balance: 100 },
      { observedAt: DAY, balance: 80 },
    ];
    const flows = [{ confirmedAt: DAY / 2, direction: 'withdraw' as const, amount: 5 }];
    const s = earningStretches(samples, flows, DAY);
    expect(s[0]!.rate).toBe(0);
  });

  it('is empty with one sample or none', () => {
    expect(earningStretches([], [], DAY)).toEqual([]);
    expect(earningStretches([{ observedAt: 0, balance: 5 }], [], DAY)).toMatchObject([{ from: 0, to: DAY, rate: 0, measured: false }]);
  });

  it('zeros a stretch that outruns the vault and does not carry that pace', () => {
    // A deposit the ledger missed: 260 USDC over eight days on a few dollars.
    const samples = [
      { observedAt: 0, balance: 3 },
      { observedAt: 8 * DAY, balance: 263 },
    ];
    const s = earningStretches(samples, [], 9 * DAY, { apyPercent: 5.5, margin: 4 });
    expect(s).toHaveLength(2);
    expect(s[0]!.rate).toBe(0);
    expect(s[1]!.rate).toBe(0);
  });

  it('keeps yield under the ceiling, including the day a deposit funds an empty vault', () => {
    const samples = [
      { observedAt: 0, balance: 0 },
      { observedAt: DAY, balance: 100.02 },
    ];
    const flows = [{ confirmedAt: DAY / 2, direction: 'deposit' as const, amount: 100 }];
    const s = earningStretches(samples, flows, DAY, { apyPercent: 5.5, margin: 4 });
    expect(s[0]!.rate * DAY).toBeCloseTo(0.02, 9);
  });
});

describe('computePassiveEarnings', () => {
  it('spreads a stretch over the days it covers and flags the days without a sample', () => {
    // Samples at 15:00 on the 25th and 15:00 on the 27th: 2 USDC over two days.
    const samples = [
      { observedAt: midnight(25) + 15 * 3_600_000, balance: 100 },
      { observedAt: midnight(27) + 15 * 3_600_000, balance: 102 },
    ];
    const out = computePassiveEarnings({ samples, flows: [], period: 'daily', count: 4, timeZone: TZ, now: NOW });
    const byDay = Object.fromEntries(out.buckets.map((b) => [new Date(b.start).getUTCDate(), b]));
    expect(byDay[25]!.earned).toBeCloseTo(9 / 24, 6); // 15:00 to midnight at 1/day
    expect(byDay[25]!.estimated).toBe(false);
    expect(byDay[26]!.earned).toBeCloseTo(1, 6);
    expect(byDay[26]!.estimated).toBe(true); // nothing measured that day
    expect(byDay[27]!.earned).toBeCloseTo(15 / 24 + 9 / 24, 6); // to the sample, then carried forward at the same pace
    expect(byDay[27]!.estimated).toBe(false);
    expect(byDay[28]!.earned).toBeCloseTo(15 / 24, 6); // carried forward until 15:00 today
    expect(byDay[28]!.estimated).toBe(true);
    expect(out.totalEarned).toBeCloseTo(3, 6);
    expect(out.firstSampleAt).toBe(new Date(samples[0]!.observedAt).toISOString());
    expect(out.currency).toBe('USDC');
  });

  it('says there is nothing before the first sample', () => {
    const out = computePassiveEarnings({ samples: [], flows: [], period: 'monthly', count: 2, timeZone: TZ, now: NOW });
    expect(out.buckets.every((b) => b.earned === 0 && b.estimated)).toBe(true);
    expect(out.totalEarned).toBe(0);
    expect(out.firstSampleAt).toBeNull();
  });
});

describe('getPassiveEarnings', () => {
  const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  const now = Date.UTC(2026, 9, 28, 19, 0, 0);

  it('sums blend and vault on each sample and ignores soft-deleted flows', async () => {
    const t0 = new Date(now - 2 * DAY);
    const t1 = new Date(now - DAY);
    prisma.walletBalanceHistory.findMany.mockResolvedValue([
      { observedAt: t0, blendUsdc: 40, vaultUsdc: 60 },
      { observedAt: t1, blendUsdc: 0, vaultUsdc: 110.02 },
    ]);
    prisma.vaultFlow.findMany.mockResolvedValue([
      { confirmedAt: new Date(now - DAY * 1.5), direction: 'deposit', amount: 10 },
    ]);

    const out = await getPassiveEarnings({
      walletAddress: WALLET,
      tokenId: 2,
      period: 'daily',
      count: 3,
      timeZone: TZ,
      now,
    });

    expect(prisma.walletBalanceHistory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ walletAddress: WALLET, tokenId: 2 }),
      }),
    );
    expect(prisma.vaultFlow.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          walletAddress: WALLET,
          tokenId: 2,
          deletedAt: null,
          confirmedAt: { gt: t0, lte: new Date(now) },
        }),
      }),
    );
    // 110.02 - 100 - 10 deposit = 0.02 earned over one day, then carried forward another day.
    // Small on purpose: the ceiling refuses a deposit-sized gain, and 0.02/day on ~100 fits under it.
    expect(out.totalEarned).toBeCloseTo(0.04, 6);
    expect(out.firstSampleAt).toBe(t0.toISOString());
  });

  it('skips the flow query and reports zero when there are no samples', async () => {
    prisma.walletBalanceHistory.findMany.mockResolvedValue([]);

    const out = await getPassiveEarnings({
      walletAddress: WALLET,
      tokenId: 2,
      period: 'daily',
      count: 2,
      timeZone: TZ,
      now,
    });

    expect(prisma.vaultFlow.findMany).not.toHaveBeenCalled();
    expect(out.totalEarned).toBe(0);
    expect(out.firstSampleAt).toBeNull();
    expect(out.buckets).toHaveLength(2);
  });

  it('does not book an unrecorded deposit as earnings', async () => {
    const t0 = new Date(now - 9 * DAY);
    const t1 = new Date(now - DAY);
    prisma.walletBalanceHistory.findMany.mockResolvedValue([
      { observedAt: t0, blendUsdc: 0, vaultUsdc: 3 },
      { observedAt: t1, blendUsdc: 0, vaultUsdc: 263 },
    ]);
    prisma.vaultFlow.findMany.mockResolvedValue([]);

    const out = await getPassiveEarnings({
      walletAddress: WALLET,
      tokenId: 2,
      period: 'daily',
      count: 10,
      timeZone: TZ,
      now,
    });

    expect(out.totalEarned).toBe(0);
    expect(out.buckets.every((b) => b.earned === 0)).toBe(true);
  });
});

// BUG-047: "earned so far" fell from $0.0011 to $0.0008 within minutes and a closed
// day changed after it was shown, with no movement in the account.
describe('earnings that were already shown do not move when a later sample arrives', () => {
  const HOUR = 3_600_000;
  const at = (d: number, h: number, min = 0) => midnight(d) + h * HOUR + min * 60_000;
  const READ = { flows: [], period: 'daily' as const, count: 4, timeZone: TZ };

  /** The algorithm before the fix, kept here to show what it did: even spread, last pace carried. */
  const legacy = (samples: { observedAt: number; balance: number }[], now: number) => {
    const stretches: { from: number; to: number; rate: number }[] = [];
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1]!, samples[i]!];
      stretches.push({ from: a.observedAt, to: b.observedAt, rate: Math.max(0, b.balance - a.balance) / (b.observedAt - a.observedAt) });
    }
    const last = samples[samples.length - 1]!;
    stretches.push({ from: last.observedAt, to: now, rate: stretches[stretches.length - 1]!.rate });
    const buckets = bucketsEndingNow('daily', 4, now, TZ);
    return {
      days: Object.fromEntries(
        buckets.map((bk) => [
          new Date(bk.start).getUTCDate(),
          stretches.reduce((sum, s) => sum + s.rate * Math.max(0, Math.min(s.to, bk.end, now) - Math.max(s.from, bk.start)), 0),
        ]),
      ) as Record<number, number>,
      total: stretches.reduce((sum, s) => sum + s.rate * (s.to - s.from), 0),
    };
  };

  // Two quiet days of steady yield (1/day), then a 4-minute stretch on the 26th whose
  // balance ticked 0.01 (an extrapolated 3.6/day), then the user comes back on the 28th.
  const history = [
    { observedAt: at(24, 12), balance: 100 },
    { observedAt: at(26, 12), balance: 102 },
    { observedAt: at(26, 12, 4), balance: 102.01 },
  ];
  const next = { observedAt: at(28, 10), balance: 103.8 }; // really ~0.9/day since the 26th
  const readAt = at(27, 18);
  const readAfter = at(28, 11);

  it('the previous logic rewrote closed days and cut the total', () => {
    const before = legacy(history, readAt);
    const after = legacy([...history, next], readAfter);
    // The 26th was already over in the first read and still changed.
    expect(after.days[26]).not.toBeCloseTo(before.days[26]!, 3);
    // And the total went down although only time passed.
    expect(after.total).toBeLessThan(before.total);
  });

  it('keeps every closed day at the figure already shown, and the total from going down', () => {
    const base = READ;
    const before = computePassiveEarnings({ ...base, samples: history, now: readAt });
    const after = computePassiveEarnings({ ...base, samples: [...history, next], now: readAfter });
    const closed = (r: typeof before) => Object.fromEntries(r.buckets.map((b) => [new Date(b.start).getUTCDate(), b.earned]));
    // The 25th and the 26th were over when the first read was made (the 27th was still open).
    expect(closed(after)[26]).toBeCloseTo(closed(before)[26]!, 7);
    expect(closed(after)[25]).toBeCloseTo(closed(before)[25]!, 7);
    expect(after.totalEarned).toBeGreaterThanOrEqual(before.totalEarned);
  });

  it('does not let a few minutes of balance noise set the pace for the days after', () => {
    const out = computePassiveEarnings({ ...READ, samples: history, now: readAt });
    const noisyPace = (0.01 / 4) * 60 * 24; // 3.6 a day if the last stretch were carried
    const day27 = out.buckets.find((b) => new Date(b.start).getUTCDate() === 27)!; // open: 18 of 24 hours
    expect(day27.earned).toBeLessThan((noisyPace * 18) / 24 / 2);
    expect(day27.earned).toBeCloseTo(0.75, 1); // the wallet averages about a unit a day
  });

  it('is the same on every read of the same data, whatever the server clock', () => {
    const a = computePassiveEarnings({ ...READ, samples: history, now: readAt });
    const b = computePassiveEarnings({ ...READ, samples: history, now: readAt });
    expect(b).toEqual(a);
    // A read a few minutes later only grows the open day.
    const later = computePassiveEarnings({ ...READ, samples: history, now: readAt + 10 * 60_000 });
    for (const bucket of a.buckets.slice(0, -1)) {
      expect(later.buckets.find((x) => x.start === bucket.start)!.earned).toBe(bucket.earned);
    }
    expect(later.totalEarned).toBeGreaterThanOrEqual(a.totalEarned);
  });

  it('books a stretch causally: earlier days at the known pace, the closing day takes the rest', () => {
    const stretches = earningStretches([...history, next], [], readAfter);
    const measured = stretches.filter((s) => s.measured).pop()!;
    const parts = allocateStretches([measured], TZ);
    expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBeCloseTo(measured.gain, 9);
    const closing = parts[parts.length - 1]!;
    expect(closing.to).toBe(next.observedAt);
    for (const p of parts.slice(0, -1)) expect(p.amount).toBeCloseTo(measured.priorPace! * (p.to - p.from), 9);
  });

  it('never books more than the stretch earned, even when the pace was higher', () => {
    const samples = [
      { observedAt: at(24, 12), balance: 100 },
      { observedAt: at(25, 12), balance: 101 }, // 1/day so far
      { observedAt: at(28, 12), balance: 101.3 }, // only 0.3 over three days
    ];
    const buckets = bucketEarnings(
      bucketsEndingNow('daily', 5, at(28, 12), TZ),
      allocateStretches(earningStretches(samples, [], at(28, 12)), TZ),
      samples,
      at(28, 12),
    );
    expect(buckets.every((b) => b.earned >= 0)).toBe(true);
    expect(buckets.reduce((sum, b) => sum + b.earned, 0)).toBeCloseTo(1.3, 6);
  });
});
