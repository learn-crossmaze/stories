// Speed figures (Master control → Speed, Super Admins; docs/ARCHITECTURE.md, "Speed figures"): how long each action,
// scheduled job, webhook and sender takes, and how many Firestore documents it reads (Firestore bills and waits per
// document). Measure first, then make the slow parts fast.
//
// Each call is timed, and the documents it reads are counted: the Admin SDK's reads (a query, a document or several,
// the same through a transaction, a count) are wrapped once, and each call keeps its own count in an
// AsyncLocalStorage, so calls served at the same time never mix. Every call writes one structured log line (the call,
// its time, its reads, how it ended). The figures are added up per call in this instance's memory and written to
// `perfStats/{India date}` (one read and one write) after an instance's first call, then at most every FLUSH_MS, so
// measuring costs next to nothing: numbers only, never who called or with what. Cloud Run gives an instance no CPU
// between calls, so the figures are written while a call is still being served (an HTTP function's answer waits for
// them, `timedAnswer`) and an instance that stops loses at most the calls of its last FLUSH_MS. Writing them is
// measured too (FLUSH_NAME), so the time a call waits for it shows on the page.
//
// The figures are kept on the live project only (core/options.ts IN_PRODUCTION): tests and the emulators count and log,
// and write nothing unless a test switches them on (`enablePerf`).
import { AsyncLocalStorage } from 'node:async_hooks';

import { DocumentReference, Firestore, Query, Timestamp, Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { AppError } from './errors.js';
import { db } from './firebase.js';
import { IN_PRODUCTION } from './options.js';
import { dateKeyIST } from './time.js';

/** A call slower than this counts as slow. */
export const SLOW_MS = 2000;
/** The figures are written at most this often per instance (and only when something was measured). */
export const FLUSH_MS = 2 * 60_000;
/** Days the daily figures are kept (`expireAt`, a TTL policy in firebase/firestore.indexes.json). */
export const KEEP_DAYS = 60;
/** At most this many names per instance: every action, job and webhook fits many times over. */
const MAX_NAMES = 1000;
/** The name writing the figures is measured under (Master control → Speed shows it like any call). */
export const FLUSH_NAME = 'perf:flush';

export const perfRef = (date: string) => db.doc(`perfStats/${date}`);

// ---------------------------------------------------------------- counting reads

interface Usage {
  reads: number;
}
const current = new AsyncLocalStorage<Usage>();
let counting = false;

/** Documents a read result stands for: a query's documents (an empty one is billed as one), else one. */
function documentsOf(result: unknown): number {
  const size = (result as { size?: unknown } | null)?.size;
  return typeof size === 'number' ? Math.max(1, size) : 1;
}

/** A count is billed one read per 1000 documents it counted (at least one). */
function countedOf(result: unknown): number {
  const data = (result as { data?: () => Record<string, unknown> } | null)?.data?.();
  const n = data && typeof data.count === 'number' ? data.count : 0;
  return Math.max(1, Math.ceil(n / 1000));
}

const refsIn = (args: unknown[]) => args.filter((a) => a instanceof DocumentReference).length;

/**
 * Wraps the Admin SDK's reads once, so every measured call counts the documents it reads. A document's `get()` is
 * `Firestore.getAll()` inside, and a transaction's reads use the SDK's own internals: each read is counted once.
 */
export function countReads(): void {
  if (counting) return;
  counting = true;
  const wrap = (proto: object, name: string, count: (args: unknown[], result: unknown) => number) => {
    const target = proto as Record<string, unknown>;
    const original = target[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (typeof original !== 'function') return;
    target[name] = function (this: unknown, ...args: unknown[]) {
      const usage = current.getStore();
      const p = original.apply(this, args);
      if (!usage) return p;
      return p.then((result) => {
        usage.reads += count(args, result);
        return result;
      });
    };
  };
  wrap(Query.prototype, 'get', (_a, r) => documentsOf(r));
  wrap(Firestore.prototype, 'getAll', (a) => refsIn(a));
  wrap(Transaction.prototype, 'get', (_a, r) => (r && typeof (r as { data?: unknown }).data === 'function' && !('exists' in (r as object)) ? countedOf(r) : documentsOf(r)));
  wrap(Transaction.prototype, 'getAll', (a) => refsIn(a));
  // A count's class is not exported: it is the prototype of what `count()` makes (making one reads nothing).
  wrap(Object.getPrototypeOf(db.collection('perfStats').count()) as object, 'get', (_a, r) => countedOf(r));
}

/** Runs `fn` counting the documents it reads, then gives the count to `done` (also when `fn` fails). */
export async function measured<T>(fn: () => Promise<T>, done: (reads: number) => void): Promise<T> {
  countReads();
  const usage: Usage = { reads: 0 };
  try {
    return await current.run(usage, fn);
  } finally {
    done(usage.reads);
  }
}

// ---------------------------------------------------------------- adding up

/** One call's figures, added up. */
export interface Tally {
  name: string;
  n: number;
  ms: number;
  maxMs: number;
  reads: number;
  maxReads: number;
  /** Calls slower than SLOW_MS. */
  slow: number;
  /** Calls refused (a reason the caller is told: not allowed, wrong input, a rule). */
  refused: number;
  /** Calls that failed (something went wrong, or the database was busy). */
  failed: number;
}

export type Outcome = 'ok' | 'refused' | 'failed';

let enabled = IN_PRODUCTION;
const tallies = new Map<string, Tally>();
// Never yet: an instance writes its first call's figures at once. Many instances serve one call, or a few, and stop
// (a webhook, a sender, the website's endpoints, `api` scaled out for a moment), and their first call, the one that
// started them, is often the slowest.
let lastFlush = 0;

/**
 * Switches keeping the figures on or off (on for the live project; tests switch it on). Off forgets what was added up.
 * `lastWritten`: when this instance last wrote its figures (0: never, as a new instance; tests that look at what is
 * added up start as an instance that has just written).
 */
export function enablePerf(on = true, lastWritten = Date.now()): void {
  enabled = on;
  lastFlush = lastWritten;
  if (!on) tallies.clear();
}

/** What this instance has added up and not yet written (tests). */
export const pendingTallies = (): Tally[] => [...tallies.values()].map((t) => ({ ...t }));

/** Adds one call. */
export function record(name: string, ms: number, reads: number, outcome: Outcome): void {
  if (!enabled || !Number.isFinite(ms) || ms < 0) return;
  let t = tallies.get(name);
  if (!t) {
    if (tallies.size >= MAX_NAMES) return;
    t = { name, n: 0, ms: 0, maxMs: 0, reads: 0, maxReads: 0, slow: 0, refused: 0, failed: 0 };
    tallies.set(name, t);
  }
  const whole = Math.min(Math.round(ms), 3_600_000);
  t.n += 1;
  t.ms += whole;
  t.maxMs = Math.max(t.maxMs, whole);
  t.reads += reads;
  t.maxReads = Math.max(t.maxReads, reads);
  if (whole >= SLOW_MS) t.slow += 1;
  if (outcome === 'refused') t.refused += 1;
  if (outcome === 'failed') t.failed += 1;
}

/** Two tallies of the same call as one. */
export function joined(a: Partial<Tally> | undefined, b: Partial<Tally>): Tally {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    name: b.name ?? a?.name ?? '',
    n: num(a?.n) + num(b.n),
    ms: num(a?.ms) + num(b.ms),
    maxMs: Math.max(num(a?.maxMs), num(b.maxMs)),
    reads: num(a?.reads) + num(b.reads),
    maxReads: Math.max(num(a?.maxReads), num(b.maxReads)),
    slow: num(a?.slow) + num(b.slow),
    refused: num(a?.refused) + num(b.refused),
    failed: num(a?.failed) + num(b.failed),
  };
}

/** The key of a call in the day's document: its name with nothing Firestore reads as a path or treats specially. */
export const keyOf = (name: string) => name.replace(/[^\w:-]/g, '_').slice(0, 120);

/**
 * Writes what was added up since the last time, when FLUSH_MS has passed since the instance last wrote (or it never
 * has, or `force`): into today's document, in a transaction, so instances writing at once add up. Measuring never
 * breaks a call: a failed write drops its figures. The write is itself added up (FLUSH_NAME), to be written next time.
 * Resolves to whether something was written.
 */
export async function flushPerf(force = false, now = new Date()): Promise<boolean> {
  if (!enabled || !tallies.size) return false;
  if (!force && lastFlush && now.getTime() - lastFlush < FLUSH_MS) return false;
  lastFlush = now.getTime();
  const batch = [...tallies.values()];
  tallies.clear();
  const date = dateKeyIST(now);
  const ref = perfRef(date);
  const started = performance.now();
  let outcome: Outcome = 'ok';
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const calls = { ...((snap.get('calls') as Record<string, Partial<Tally>> | undefined) ?? {}) };
      for (const t of batch) calls[keyOf(t.name)] = joined(calls[keyOf(t.name)], t);
      tx.set(ref, { date, calls, updatedAt: Timestamp.fromDate(now), expireAt: Timestamp.fromMillis(now.getTime() + KEEP_DAYS * 86_400_000) });
    });
    return true;
  } catch (e) {
    outcome = 'failed';
    logger.warn('perf: could not write the speed figures', { error: e instanceof Error ? e.message : String(e), calls: batch.length });
    return false;
  } finally {
    record(FLUSH_NAME, performance.now() - started, 1, outcome);
  }
}

// ---------------------------------------------------------------- timing a call

/** How a call ended: refusals carry a reason the caller is told; anything else (and BUSY, INTERNAL) failed. */
export function outcomeOf(e: unknown): Outcome {
  if (e instanceof AppError && e.reason !== 'INTERNAL' && e.reason !== 'BUSY') return 'refused';
  return 'failed';
}

/**
 * Runs one call measured: its time and documents read, one log line, added to the day's figures, written when due
 * (`flush: 'now'` for a scheduled job, whose instance may not see another call before it stops). The figures are
 * written after the work, and before the caller has its answer: a callable's and a trigger's answer is sent once
 * this resolves (an HTTP function's goes through `timedAnswer`).
 */
export async function timed<T>(name: string, fn: () => Promise<T>, opts: { flush?: 'due' | 'now' } = {}): Promise<T> {
  const started = performance.now();
  let outcome: Outcome = 'ok';
  try {
    return await measured(
      () =>
        fn().catch((e: unknown) => {
          outcome = outcomeOf(e);
          throw e;
        }),
      (reads) => {
        const ms = Math.round(performance.now() - started);
        logger.info(`${name}: ${ms} ms, ${reads} reads`, { perf: true, call: name, ms, reads, outcome });
        record(name, ms, reads, outcome);
      },
    );
  } finally {
    await flushPerf(opts.flush === 'now');
  }
}

/** What `timedAnswer` needs of an HTTP function's response: ending it. */
interface Answer {
  end: (...args: never[]) => unknown;
}

/**
 * An HTTP function's call (webhooks, the website's endpoints), measured as `timed` measures it, with its answer held
 * until the figures are written: such a handler sends its answer before it returns, and Cloud Run gives an instance
 * next to no CPU once it has answered and may stop it, so figures written after the answer could be lost. The answer
 * waits only when a write is due (an instance's first call, then every FLUSH_MS); it is sent however the call ends.
 */
export async function timedAnswer(name: string, res: Answer, fn: () => Promise<unknown>): Promise<void> {
  const end = res.end;
  let held: never[] | undefined;
  res.end = (...args: never[]) => {
    held = args;
    return res;
  };
  try {
    await timed(name, fn);
  } finally {
    res.end = end;
    if (held) end.apply(res, held);
  }
}

// ---------------------------------------------------------------- the report

export interface CallSpeed {
  name: string;
  calls: number;
  avgMs: number;
  maxMs: number;
  avgReads: number;
  maxReads: number;
  /** Documents read by all its calls together: what Firestore bills. */
  reads: number;
  slow: number;
  refused: number;
  failed: number;
}

export interface SpeedReport {
  days: number;
  from: string;
  to: string;
  slowMs: number;
  /** Every call measured, the most time spent (average × calls) first. */
  calls: CallSpeed[];
}

/** The figures of the last `days` India dates (today included), added up per call. */
export async function speedReport(days: number, now = new Date()): Promise<SpeedReport> {
  const dates = Array.from({ length: days }, (_, i) => dateKeyIST(new Date(now.getTime() - i * 86_400_000)));
  const docs = await db.getAll(...dates.map(perfRef));
  const sums = new Map<string, Tally>();
  for (const d of docs) {
    for (const t of Object.values((d.get('calls') as Record<string, Partial<Tally>> | undefined) ?? {})) {
      if (!t || typeof t.name !== 'string' || !t.name) continue;
      sums.set(t.name, joined(sums.get(t.name), t));
    }
  }
  const calls = [...sums.values()]
    .filter((t) => t.n > 0)
    .map((t) => ({
      name: t.name,
      calls: t.n,
      avgMs: Math.round(t.ms / t.n),
      maxMs: t.maxMs,
      avgReads: Math.round((t.reads / t.n) * 10) / 10,
      maxReads: t.maxReads,
      reads: t.reads,
      slow: t.slow,
      refused: t.refused,
      failed: t.failed,
    }))
    .sort((a, b) => b.avgMs * b.calls - a.avgMs * a.calls || a.name.localeCompare(b.name));
  return { days, from: dates[dates.length - 1], to: dates[0], slowMs: SLOW_MS, calls };
}
