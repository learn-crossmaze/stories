/**
 * Money arithmetic in whole units, and the one place StoryMaze's rounding rules are written down.
 *
 * Amounts are whole numbers in the unit their record stores: billing in paise (the `…Minor` fields), HR in whole
 * rupees (salaries, payslips). Nothing here converts between the two; every helper works the same on either.
 * Fractions are never stored: each helper works on exact integers (no floating-point percentages, which put 8.33% of
 * ₹15,000 at 1249.4999… and round it down a rupee) and rounds once, by a rule chosen below.
 *
 * Rounding rules (every module that rounds money uses one of these):
 * 1. Half away from zero, to the unit (`half-up`, the default). Pay for part of a month (`prorate`), PF (employee,
 *    employer, pension), percentage plan discounts (to the whole rupee, billing/plans.ts).
 * 2. Up (`up`): ESI contributions. ESIC rounds each contribution up to the next rupee; that is the law, kept as it is.
 * 3. Down (`down`): the credit for the unused days of a plan on an upgrade (to the whole rupee, billing/upgrade.ts):
 *    the member is never credited more than the days were worth.
 * 4. A total split into parts (`allocate`): largest remainder, so the parts add up to the total exactly. A salary's
 *    components for part of a month are the prorated gross split this way, so they always add up to the gross.
 * 5. Paise to whole rupees (`wholeRupees`, half away from zero): TDS as the tax department takes it (section 288B of
 *    the Income-tax Act rounds tax deducted to the nearest rupee), and the interest estimate for depositing it late.
 * Amounts that are entered (TDS on payroll, other earnings and deductions, fixed discounts) and slab amounts
 * (professional tax) are used as they are.
 *
 * Rates are percentages to two decimals (12, 0.75, 8.33), worked in basis points (1200, 75, 833) by `bps`.
 */

export type Rounding = 'half-up' | 'up' | 'down';

export interface RoundTo {
  /** How a fraction is rounded (default `half-up`). */
  rounding?: Rounding;
  /** The result is a multiple of this many units (default 1; 100 rounds paise to whole rupees). */
  step?: number;
}

const BPS_PER_WHOLE = 10_000n;

function whole(n: number, what: string): bigint {
  if (!Number.isSafeInteger(n)) throw new Error(`money: ${what} must be a whole number, not ${n}.`);
  return BigInt(n);
}

/** Hundredths of a number given to at most two decimals (a rate in percent, a count of days with half days). */
function hundredths(n: number, what: string): bigint {
  const h = Math.round(n * 100);
  if (!Number.isFinite(n) || Math.abs(n * 100 - h) > 1e-6) throw new Error(`money: ${what} can have at most two decimals, not ${n}.`);
  return BigInt(h);
}

/** n / d (d > 0) as a whole number, rounded by `rounding` (`up` and `down` towards +∞ and −∞). */
function divide(n: bigint, d: bigint, rounding: Rounding): bigint {
  const negative = n < 0n;
  const size = negative ? -n : n;
  let q = size / d;
  const r = size % d;
  if (r !== 0n && (rounding === 'half-up' ? 2n * r >= d : rounding === 'up' ? !negative : negative)) q += 1n;
  return negative ? -q : q;
}

function rounded(n: bigint, d: bigint, { rounding = 'half-up', step = 1 }: RoundTo): number {
  const s = whole(step, 'the step');
  if (s <= 0n) throw new Error('money: the step must be above 0.');
  return Number(divide(n, d * s, rounding) * s);
}

/**
 * A rate in percent as basis points: 12 → 1200, 0.75 → 75, 8.33 → 833. Rates are entered with at most two decimals;
 * one saved with more before that was checked counts to the nearest basis point.
 */
export function bps(percent: number): number {
  if (!Number.isFinite(percent)) throw new Error(`money: a rate must be a number, not ${percent}.`);
  return Math.round(percent * 100);
}

/** `amount` × `rateBps` / 10 000 (a percentage of an amount), rounded once (default: half away from zero). */
export function percentOf(amount: number, rateBps: number, opts: RoundTo = {}): number {
  return rounded(whole(amount, 'an amount') * whole(rateBps, 'a rate in basis points'), BPS_PER_WHOLE, opts);
}

/**
 * `amount` × `part` / `of`: the share of an amount for part of a period, e.g. pay for 15.5 of 31 days. `part` and
 * `of` may have two decimals (half days); `of` must be above 0. Exact: 15.5 of 31 days of ₹29 is ₹14.50, so ₹15.
 */
export function prorate(amount: number, part: number, of: number, opts: RoundTo = {}): number {
  const d = hundredths(of, 'the whole');
  if (d <= 0n) throw new Error('money: prorate needs a whole above 0.');
  return rounded(whole(amount, 'an amount') * hundredths(part, 'the part'), d, opts);
}

/**
 * Splits `total` in proportion to `weights` (whole numbers, not all 0) into whole parts that add up to `total`
 * exactly: each part gets its share rounded down, and the units left over go one each to the parts with the largest
 * remainders (on a tie, the earlier part).
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const t = whole(total, 'the total');
  if (t < 0n) return allocate(-total, weights).map((p) => -p || 0);
  const w = weights.map((x) => whole(x, 'a weight'));
  if (w.some((x) => x < 0n)) throw new Error('money: weights cannot be below 0.');
  const sum = w.reduce((a, b) => a + b, 0n);
  if (sum === 0n) {
    if (t === 0n) return weights.map(() => 0);
    throw new Error('money: cannot split an amount by weights that are all 0.');
  }
  const parts = w.map((x) => (t * x) / sum);
  let left = t - parts.reduce((a, b) => a + b, 0n);
  const order = w.map((x, i) => ({ i, r: (t * x) % sum })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (left <= 0n) break;
    parts[i] += 1n;
    left -= 1n;
  }
  return parts.map(Number);
}

/**
 * Paise as whole rupees (rule 5 above): 12_350 paise is ₹124, 12_349 is ₹123. TDS on a payment is deducted and
 * deposited in whole rupees, so the TDS offered on a payment and a challan's amounts go through here.
 */
export function wholeRupees(paise: number, rounding: Rounding = 'half-up'): number {
  return rounded(whole(paise, 'an amount in paise'), 100n, { rounding });
}
