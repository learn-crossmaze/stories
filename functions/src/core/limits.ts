import { createHash } from 'node:crypto';

import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import type { Request } from 'firebase-functions/v2/https';

import { db } from './firebase.js';
import type { Actor } from './rbac.js';

/**
 * Hourly limits on how often something may happen: one counter document per key and clock hour (UTC),
 * `rateLimits/{key}@{hour}`, holding how many tries that hour has counted. A new hour starts a new document, so
 * nothing ever has to be reset; old ones are deleted by the TTL policy on `expireAt` (firebase/firestore.indexes.json).
 * Clients can't read or write them (firestore.rules denies every collection it doesn't name).
 *
 * A limit is checked and counted in one transaction, so a burst of calls made at the same moment cannot all slip past
 * a counter that each of them read before any had written. A full limit writes nothing.
 *
 * Used by the action pipeline (`limit` on `command` and `query`, core/callable.ts), by the website's public forms
 * and taps (site/inbox.ts) and by the browser apps' error reports (site/clientErrors.ts).
 */

const COLLECTION = 'rateLimits';
const HOUR_MS = 3_600_000;
/** A counter stays an hour past its own, then the TTL policy deletes it (within a day or so). */
const KEEP_MS = 2 * HOUR_MS;
/** What may go into a document id as it is; anything else is hashed. */
const SAFE_KEY = /^[\w.:-]{1,300}$/;

export interface Limit {
  /** What is counted, e.g. `me-join:uid:<uid>` or `site-tap:all`. */
  key: string;
  /** How many tries a clock hour allows. */
  max: number;
}

/**
 * Who is calling a public endpoint (the website's forms and taps, browser error reports), for a per-visitor limit:
 * their address, hashed with `scope` and the day so nothing that identifies them is kept.
 */
export function visitorKey(req: Pick<Request, 'headers' | 'ip'>, scope: string) {
  // Behind Hosting the left-most X-Forwarded-For entry is the visitor; which later hop is trustworthy isn't
  // documented, and guessing wrong would put every visitor under one limit. A caller who forges this entry to
  // dodge the limit is stopped by the endpoint's cap on everyone together instead (each endpoint has one).
  const ip = String(req.headers['x-forwarded-for'] ?? req.ip ?? 'unknown')
    .split(',')[0]
    .trim();
  return createHash('sha256')
    .update(`${scope}|${ip}|${new Date().toISOString().slice(0, 10)}`)
    .digest('hex')
    .slice(0, 40);
}

/** The counter of `key` for the clock hour holding `at`. */
export function counterRef(key: string, at = Date.now()) {
  const safe = SAFE_KEY.test(key) ? key : createHash('sha256').update(key).digest('hex');
  return db.doc(`${COLLECTION}/${safe}@${new Date(at).toISOString().slice(0, 13)}`);
}

export interface Tally {
  /** The first of the limits already used up this hour, or null when every one has room. */
  full: Limit | null;
  /**
   * Counts this try against every limit (only when none is full). It writes, so call it once the transaction has
   * done its reads (Firestore allows no read after a write). Returns the limits this try used up, for `noteFilled`
   * once the transaction has committed.
   */
  count(): Limit[];
}

/** Inside a transaction: reads the counters of `limits` (all in one read). Counting is up to the caller (`count`). */
export async function readLimits(tx: Transaction, limits: readonly Limit[], at = Date.now()): Promise<Tally> {
  const refs = limits.map((l) => counterRef(l.key, at));
  const snaps = refs.length ? await tx.getAll(...refs) : [];
  const counts = snaps.map((s) => (s.get('count') as number | undefined) ?? 0);
  const full = limits.find((l, i) => counts[i] >= l.max) ?? null;
  return {
    full,
    count() {
      if (full) throw new Error(`The hourly limit ${full.key} is used up: this try must be refused, not counted.`);
      const expireAt = Timestamp.fromMillis(Math.floor(at / HOUR_MS) * HOUR_MS + KEEP_MS);
      refs.forEach((ref, i) => tx.set(ref, { count: counts[i] + 1, expireAt }));
      return limits.filter((l, i) => counts[i] + 1 === l.max);
    },
  };
}

/** One log line when a counter fills up (not one per refusal, which a flood would multiply), for "who hit which limit". */
export function noteFilled(filled: readonly Limit[]): void {
  for (const l of filled) logger.warn(`hourly limit reached: ${l.key}`, { limit: l.key, max: l.max });
}

/**
 * In a transaction of its own: counts one try against every limit, unless one of them is already used up this hour,
 * in which case nothing is written and that limit is returned. null means the try was counted.
 */
export async function take(limits: readonly Limit[]): Promise<Limit | null> {
  if (!limits.length) return null;
  // One hour for every attempt of the transaction, so a retry can't count the try in two hours.
  const at = Date.now();
  const { full, filled } = await db.runTransaction(async (tx) => {
    const tally = await readLimits(tx, limits, at);
    return tally.full ? { full: tally.full, filled: [] } : { full: null, filled: tally.count() };
  });
  noteFilled(filled);
  return full;
}

/**
 * How often one action may be called per clock hour, declared on the action (`limit` on `command` and `query`).
 * Every try counts, refused ones too: a limit counted only with a change that commits would let the refused tries
 * through without end, and those are the ones that probe (whether a phone number is registered, say).
 */
export interface RouteLimit {
  /** Tries by one caller (their uid). */
  perUser: number;
  /**
   * Tries by everyone together within the organization the input names (`orgId`). Being shared, it is counted only
   * for a caller who got in (an active account, so the pipeline waits for their profile first) and whom `orgCounts`
   * counts: anyone else could use it up for the whole organization without learning anything from the action.
   */
  perOrg?: number;
  /**
   * Which callers' tries count toward `perOrg` (default: every caller who got in). Leave out those the action refuses
   * before it can tell them anything the cap is there to protect (e.g. sign-up refuses an unverified email first).
   */
  orgCounts?: (actor: Actor) => boolean;
}

/** The counters a call of `action` is counted in. */
export function routeLimits(action: string, limit: RouteLimit, uid: string, orgId: string | undefined): Limit[] {
  const limits: Limit[] = [{ key: `${action}:uid:${uid}`, max: limit.perUser }];
  if (limit.perOrg !== undefined) {
    // The pipeline only takes an organization-wide limit on an action whose input names one (core/callable.ts).
    if (!orgId) throw new Error(`${action}: an organization-wide limit needs the input's orgId.`);
    limits.push({ key: `${action}:org:${orgId}`, max: limit.perOrg });
  }
  return limits;
}
