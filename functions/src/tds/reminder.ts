// The monthly reminder to deposit TDS (docs/TDS.md §4): TDS deducted in a month is due by the 7th of the next (March's
// by 30 April). In the days before that day, each morning, those who record challans are told what is still to deposit
// at the branches they cover (head office's payroll: those who cover every branch), once a month: the notice is keyed
// by the organisation and the month, so a later run that morning, or the next, writes nothing new.
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { wholeRupees } from '../core/money.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { holds, type Membership } from '../core/rbac.js';
import { dateKeyIST } from '../core/time.js';
import { branchNames, coversPlace, deductionsOfYear } from './deductions.js';
import { depositDueDate, fyOf } from './rules.js';

/** Days before the due day the reminder starts (the 2nd for the 7th; 25 April for 30 April). */
export const REMIND_DAYS_BEFORE = 5;

const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const lastMonthOf = (day: string) => {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};
const inr = (paise: number) => `₹${wholeRupees(paise).toLocaleString('en-IN')}`;

/** The month whose TDS is due soon (YYYY-MM), and its due day, when `today` is in its reminder days; else null. */
export function reminderMonth(today: string): { month: string; dueOn: string } | null {
  const month = lastMonthOf(today);
  const dueOn = depositDueDate(`${month}-01`);
  return today >= shift(dueOn, -REMIND_DAYS_BEFORE) && today <= dueOn ? { month, dueOn } : null;
}

/** Reminds an organisation's people who record challans of the TDS still to deposit. Resolves to how many were told. */
export async function remindTdsDue(orgId: string, now = new Date()): Promise<number> {
  const today = dateKeyIST(now);
  const due = reminderMonth(today);
  if (!due) return 0;
  const names = await branchNames(orgId);
  // That month's and any earlier month's of the year still not deposited (March's year is the one before April's).
  const pending = (await deductionsOfYear(orgId, fyOf(due.month), names)).filter((d) => !d.challan && d.month <= due.month);
  if (!pending.length) return 0;
  const members = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  const list = [];
  for (const doc of members.docs) {
    const m = doc.data() as Membership;
    if (!holds(m, 'tds.manage')) continue;
    const mine = pending.filter((d) => coversPlace(m.branchIds ?? [], d.branchId));
    if (!mine.length) continue;
    const total = mine.reduce((s, d) => s + d.tdsMinor, 0);
    const late = mine.filter((d) => d.dueOn < today).length;
    list.push({
      uid: m.uid,
      notice: {
        orgId,
        kind: 'tds.due' as const,
        title: `TDS to deposit by ${due.dueOn.slice(8, 10)}/${due.dueOn.slice(5, 7)}: ${inr(total)}`,
        body: `${mine.length} deduction${mine.length === 1 ? '' : 's'} not deposited yet${late ? ` (${late} already late: interest runs at 1.5% a month)` : ''}. Deposit it and record the challan under TDS.`,
        link: `${LINKS.tds}?tab=deducted`,
        // The organisation too: one person may record challans for two (head office and a franchise).
        key: `tdsDue:${orgId}:${due.month}`,
        branchId: null,
      },
    });
  }
  return notifyNew(list);
}

/** The morning job: every active organisation where TDS is on, each on its own (one failing leaves the others). */
export async function runTdsDueJob(now = new Date()) {
  if (!reminderMonth(dateKeyIST(now))) return;
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('tds');
  for (const org of orgs.docs) {
    if (!(await gate(org.id))) continue;
    await remindTdsDue(org.id, now).catch((e: unknown) => logger.error('tds reminder failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
