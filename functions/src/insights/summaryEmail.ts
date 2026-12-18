// The daily summaries still unread at 11 am, by email (docs/INSIGHTS.md §6, docs/EMAIL.md §6): the registry's
// `daily_summary` email, to the person whose summary it is, with what waits for them and what happened yesterday, and
// a button to the console's Dashboard, where today's summary stays.
//
// The job (`summaryEmails`, 11:00 India time; functions/src/index.ts) goes through every active organization: each
// summary still unread and not emailed is claimed with `markSummaryEmailed`, which queues its email in the same
// transaction, and the email outbox's sender (`email-send`) sends it after that commits (D24). So a second run, a
// retry or two runs at once queue nothing more, and nothing is marked emailed without its email. Nothing is claimed
// for someone no longer on the staff, or whose roles or branches changed since the summary was written (checked in
// the claim), nor where email can't go out: email not set up and switched on (Master control → Email), or no branch of
// the person's (for someone with every branch, the organization or any branch) where the Email and Daily summary
// modules are On and the email is chosen (Master control → Notifications).
//
// The insights module calls the email channel here, never the other way round (docs/MODULES.md).
import { logger } from 'firebase-functions';

import { queueEvent } from '../core/channels.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { notifyEvent } from '../core/notifyRegistry.js';
import { primeNotifySettings, readNotifySettings } from '../core/notifySettings.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { inChunks } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { emailSettingsRef, emailSetUp } from '../messaging/email.js';
import { RENEWAL_DUE_DAYS } from './figures.js';
import { emailTime, type HappenedKey, markSummaryEmailed, type UnreadSummary, unreadSummaries, type WaitingKey } from './summary.js';

export const SUMMARY_EVENT = 'daily_summary';
/** The console's page with today's summary: the Dashboard (its window opens on any page until "Got it"). */
export const SUMMARY_LINK = '/admin';

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
/** Paise as the console shows them: ₹4,200 or ₹4,200.50. */
const money = (minor: number) => inr.format(minor / 100).replace(/\.00$/, '');

/** Each line in plain words, as the console words it (apps/web/src/strings/insights.ts). */
const WAITING = {
  deposits: (c) => n(c, 'deposit change to approve', 'deposit changes to approve'),
  leave: (c) => n(c, 'leave request to decide', 'leave requests to decide'),
  corrections: (c) => n(c, 'attendance correction to decide', 'attendance corrections to decide'),
  payroll: (c) => n(c, 'payroll run to approve', 'payroll runs to approve'),
  documents: (c) => n(c, 'staff document to check', 'staff documents to check'),
  holds: (c) => n(c, 'book held for a member to collect', 'books held for members to collect'),
  dispatch: (c) => n(c, 'delivery to send out', 'deliveries to send out'),
  receive: (c) => n(c, 'delivery bag to receive back', 'delivery bags to receive back'),
  renewals: (c) => `${n(c, 'member', 'members')} to renew in the next ${RENEWAL_DUE_DAYS} days`,
} satisfies Record<WaitingKey, (count: number) => string>;

const HAPPENED = {
  issued: (c) => n(c, 'book issued', 'books issued'),
  returned: (c) => n(c, 'book returned', 'books returned'),
  joined: (c) => n(c, 'new member', 'new members'),
  renewed: (c) => n(c, 'renewal paid', 'renewals paid'),
  received: (c, amountMinor) => `${n(c, 'payment', 'payments')} received, ${money(amountMinor ?? 0)}`,
  delivered: (c) => n(c, 'delivery completed', 'deliveries completed'),
} satisfies Record<HappenedKey, (count: number, amountMinor?: number) => string>;

/** A part of the summary: its heading and a line each, or what it says when there is nothing. */
function part<K extends string>(title: string, lines: { key: K; count: number; amountMinor?: number }[], words: Record<K, (c: number, a?: number) => string>, none: string) {
  // A line a newer server wrote that this one can't word is left out, as the console does.
  const known = lines.filter((l) => Object.hasOwn(words, l.key));
  return known.length ? [`${title}:`, ...known.map((l) => `- ${words[l.key](l.count, l.amountMinor)}`)].join('\n') : none;
}

/** The summary's figures in plain words: what waits for the person, then yesterday. */
export function summaryText(s: Pick<UnreadSummary, 'waiting' | 'happened'>): string {
  return [
    part('Waiting for you', s.waiting, WAITING, 'Nothing is waiting for you.'),
    part('Yesterday', s.happened, HAPPENED, 'Nothing to report from yesterday.'),
  ].join('\n\n');
}

const dayFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
/** A day (YYYY-MM-DD) as people read it: 18 Dec 2026. */
export const dayText = (day: string) => dayFmt.format(new Date(`${day}T12:00:00+05:30`));

/**
 * The branch a summary's email is about, whose switches and choice the sender checks again: the first where `wanted`
 * says the Daily summary and Email modules are On and the email is chosen. Someone with every branch: the organization
 * first (an email about no one branch), then each of `everyBranch`; anyone else: each of their branches. So a module
 * tried at one branch reaches those who work there, as the console shows them the summary. Undefined: nowhere, so no
 * email.
 */
export async function emailBranchOf(
  branchIds: readonly string[],
  everyBranch: readonly string[],
  wanted: (branchId: string | null) => Promise<boolean>,
): Promise<string | null | undefined> {
  const tried: readonly (string | null)[] = branchIds.includes(ALL_BRANCHES) ? [null, ...everyBranch] : branchIds;
  for (const b of tried) if (await wanted(b)) return b;
  return undefined;
}

/** The person's branches, named: "Central", "Central and North", "Central, North and 2 more branches", "All branches". */
export function branchesText(branchIds: readonly string[], names: ReadonlyMap<string, string>): string {
  if (branchIds.includes(ALL_BRANCHES)) return 'All branches';
  const named = branchIds.map((b) => names.get(b)).filter((x): x is string => !!x);
  if (!named.length) return 'Your branches';
  if (named.length > 3) return `${named.slice(0, 2).join(', ')} and ${named.length - 2} more branches`;
  return named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
}

export interface Emailed {
  /** Summaries claimed with their email queued. */
  emailed: number;
  /** Summaries (or organizations) that failed (logged): left unclaimed, so a run started again picks them up. */
  failed: number;
}

/**
 * One organization's summaries still unread at `now`: each one whose email may go out is claimed and its email queued
 * together. One failing never stops the rest.
 */
export async function emailOrgSummaries(orgId: string, now = new Date()): Promise<Emailed> {
  const unread = await unreadSummaries(orgId, dateKeyIST(now));
  if (!unread.length) return { emailed: 0, failed: 0 };
  const summaryOn = jobGate('dailySummary');
  const emailOn = jobGate('email');
  const event = notifyEvent(SUMMARY_EVENT)!;
  // Read afresh to decide; the queue checks its own copy again (read first, as anything that queues outside a command).
  const [settings, branches] = await Promise.all([
    readNotifySettings(orgId),
    db.collection(`orgs/${orgId}/branches`).select('name', 'status').get(),
    primeNotifySettings(orgId),
  ]);
  const names = new Map(branches.docs.map((b) => [b.id, String(b.get('name') ?? '')]));
  const everyBranch = branches.docs
    .filter((b) => b.get('status') === 'ACTIVE')
    .map((b) => b.id)
    .sort((a, b) => names.get(a)!.localeCompare(names.get(b)!));
  const wanted = async (branchId: string | null) => (await summaryOn(orgId, branchId)) && (await emailOn(orgId, branchId)) && settings.channel(event, 'email', branchId).value;
  let emailed = 0;
  let failed = 0;
  await inChunks(unread, 8, async (s) => {
    try {
      // The branches it was written for: the claim goes ahead only while the person still has them.
      const branchId = await emailBranchOf(s.branchIds, everyBranch, wanted);
      if (branchId === undefined) return;
      const claimed = await markSummaryEmailed(
        orgId,
        s.id,
        (tx) =>
          queueEvent(tx, {
            // One email per summary: its id is the summary's, so it can never be queued twice.
            id: `summary_${s.id}`,
            orgId,
            branchId,
            event: SUMMARY_EVENT,
            uid: s.uid,
            vars: { date: dayText(s.day), branch_name: branchesText(s.branchIds, names), summary: summaryText(s), link: SUMMARY_LINK },
            ref: { summaryId: s.id },
          }).email,
      );
      if (claimed) emailed++;
    } catch (e) {
      failed++;
      logger.error('daily summary email: one summary failed', { job: 'summary-emails', orgId, summaryId: s.id, error: e instanceof Error ? e.message : String(e) });
    }
  });
  return { emailed, failed };
}

/**
 * The job at EMAIL_HOUR (11:00 India time; functions/src/index.ts): every active organization's summaries still unread
 * today. Nothing before EMAIL_HOUR (a run started early by hand), and nothing at all while email is not set up and
 * switched on: the summaries stay unclaimed.
 */
export async function emailDailySummaries(now = new Date()): Promise<Emailed> {
  if (now < emailTime(dateKeyIST(now))) return { emailed: 0, failed: 0 };
  if (!emailSetUp(await emailSettingsRef().get())) {
    logger.info('daily summary email: email is not set up and switched on, so none is sent', { job: 'summary-emails' });
    return { emailed: 0, failed: 0 };
  }
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  let emailed = 0;
  let failed = 0;
  for (const o of orgs.docs) {
    try {
      const r = await emailOrgSummaries(o.id, now);
      emailed += r.emailed;
      failed += r.failed;
    } catch (e) {
      failed++;
      logger.error('daily summary email: an organization failed', { job: 'summary-emails', orgId: o.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  (failed ? logger.warn : logger.info)(`daily summary email: ${emailed} queued, ${failed} failed`, { job: 'summary-emails', emailed, failed });
  return { emailed, failed };
}
