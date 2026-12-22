// Cash held too long, or too much (docs/CASHBOOK.md §5): a branch whose drawer has held cash longer than the days set
// under Master control → Cash at branch (counted from the day the oldest cash still in it came in: a handover takes the
// oldest cash first, and cash taken back or sent back keeps the day it first came), or more than the amount set, is "To hand over". Each morning the branches over a limit are reminded, those
// who keep the branch's cash and those who receive it for the organization, again every few days while it lasts.
import { logger } from 'firebase-functions';

import { jobGate } from '../core/modules.js';
import { db } from '../core/firebase.js';
import { holdersAt, holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { type CashSettings, cashSettingsOf, cashSettingsRef } from './settings.js';
import { type BookState, bookStateOf, cashBooksCol, rupees, todayIST } from './model.js';

/** Whole days from one day (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface Held {
  /** Over a limit: the branch should hand its cash over. */
  toHandOver: boolean;
  /** Days the drawer has held cash (null: it holds none). */
  days: number | null;
  overDays: boolean;
  overAmount: boolean;
}

/** Whether a branch's drawer is over the organization's limits today (a limit of 0 is off). */
export function heldOf(book: Pick<BookState, 'drawerMinor' | 'heldSince' | 'lastDay'>, settings: Pick<CashSettings, 'holdDays' | 'holdLimitMinor'>, today: string): Held {
  if (book.drawerMinor <= 0) return { toHandOver: false, days: null, overDays: false, overAmount: false };
  // A book from before the count began has no start: its last day with entries is the latest it can have begun.
  const since = book.heldSince ?? book.lastDay;
  const days = since ? Math.max(0, daysBetween(since, today)) : null;
  const overDays = settings.holdDays > 0 && days !== null && days > settings.holdDays;
  const overAmount = settings.holdLimitMinor > 0 && book.drawerMinor > settings.holdLimitMinor;
  return { toHandOver: overDays || overAmount, days, overDays, overAmount };
}

/** A day's figures as the count of days held reads them: its day, and the cash that came into the drawer that day. */
export interface DayIn {
  day: string;
  /** Cash that came into the drawer, less handovers that came back (that cash is as old as when it first came). */
  freshInMinor: number;
}

/** What a day's figures (cashDays) say came into the drawer fresh that day. */
export function dayInOf(d: FirebaseFirestore.DocumentSnapshot): DayIn {
  const kinds = (d.get('kinds') as Record<string, { inMinor?: number }> | undefined) ?? {};
  return { day: d.get('day') as string, freshInMinor: ((d.get('drawerInMinor') as number | undefined) ?? 0) - (kinds.HANDOVER_BACK?.inMinor ?? 0) };
}

/**
 * The day the oldest cash left in the drawer came in, once `leftMinor` stays there after a handover (null: nothing is
 * left). Cash leaves oldest first, as LITMUS counts it, so what stays is the newest that came in: the days are walked
 * back from the latest until they add up to what is left. Never earlier than `since`, the start the drawer already
 * had; `since` when the days don't add up to it. A small handover never makes old cash new again.
 */
export function oldestLeftSince(days: readonly DayIn[], leftMinor: number, since: string | null): string | null {
  if (leftMinor <= 0) return null;
  let sum = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    sum += Math.max(0, days[i].freshInMinor);
    if (sum >= leftMinor) return since && since > days[i].day ? since : days[i].day;
  }
  return since ?? days[0]?.day ?? null;
}

/** Whether a reminder is due: never sent, or sent `every` days ago or more. */
export const reminderDue = (remindedOn: string | null, today: string, every: number) => !remindedOn || daysBetween(remindedOn, today) >= every;

/**
 * Reminds an organization's branches that hold their cash too long or hold too much, where the module is On there.
 * Resolves to how many branches were reminded.
 */
export async function remindCashHeld(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [settingsSnap, books] = await Promise.all([cashSettingsRef(orgId).get(), cashBooksCol(orgId).where('drawerMinor', '>', 0).get()]);
  const settings = cashSettingsOf(settingsSnap);
  if (!settings.holdDays && !settings.holdLimitMinor) return 0;
  let receivers: string[] | null = null;
  let told = 0;
  for (const doc of books.docs) {
    const branchId = doc.id;
    const held = heldOf(bookStateOf(doc), settings, today);
    if (!held.toHandOver) continue;
    if (!reminderDue((doc.get('remindedOn') as string | undefined) ?? null, today, settings.remindEveryDays)) continue;
    if (!(await gate(orgId, branchId))) continue;
    const branch = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
    if (!branch.exists || branch.get('status') !== 'ACTIVE') continue;
    receivers ??= await holdersInOrg(orgId, 'cash.manage');
    const uids = [...new Set([...(await holdersAt(orgId, branchId, 'cash.manage')), ...receivers])];
    const drawerMinor = doc.get('drawerMinor') as number;
    const why = [held.overDays ? `held for ${held.days} days` : null, held.overAmount ? `more than ${rupees(settings.holdLimitMinor)}` : null].filter(Boolean).join(' and ');
    await notifyNew(
      uids.map((uid) => ({
        uid,
        notice: {
          orgId,
          kind: 'cash.held' as const,
          title: `Cash to hand over at ${(branch.get('name') as string | undefined) ?? 'a branch'}: ${rupees(drawerMinor)}`,
          body: `The cash in hand has been ${why}. Hand it over to the accountant.`,
          link: `${LINKS.cash}?tab=handovers&branch=${encodeURIComponent(branchId)}`,
          key: `cashHeld:${branchId}:${today}`,
          branchId,
        },
      })),
    );
    // Remembered once sent, so the next reminder waits its days (a rerun the same morning writes the same notices).
    await doc.ref.update({ remindedOn: today });
    told += 1;
  }
  return told;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runCashHeldJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('cashbook');
  for (const org of orgs.docs) {
    await remindCashHeld(org.id, gate, now).catch((e: unknown) => logger.error('cash held job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
