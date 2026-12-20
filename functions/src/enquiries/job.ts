// The hourly enquiries job (functions/src/index.ts `jobs.enquiries`): from 9 am India time, reminds each owner of
// their follow-ups due that day or overdue, once a day each; and tries again the Facebook and Instagram leads whose
// details could not be fetched yet. Skips every branch where the Enquiries module is not On.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { jobGate } from '../core/modules.js';
import { dateKeyIST } from '../core/time.js';
import { followUpsCol, type Owner } from './model.js';
import { metaConfigRef, retryDueLeads } from './meta.js';

/** The hour of the day in India (reminders wait for the morning). */
const hourIST = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(d)) % 24;
export const REMIND_FROM_HOUR = 9;
/** Follow-ups read at a time; each page is marked before the next is read, so it doesn't come back. */
export const REMIND_PAGE = 400;
/** Pages one run reads at a branch at most (10,000 follow-ups); the rest are reminded in the next hour's run. */
const MAX_PAGES = 25;

/** The day after a day (YYYY-MM-DD). */
export const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Reminds the owners of follow-ups due today or overdue, once a day each, at the branches where the module is On.
 * Each follow-up keeps the day it is next to be reminded (`remindOn`: its due day, then the day after each reminder),
 * so a run reads only those not yet reminded today, however many overdue ones wait, and a branch where the module is
 * Off is never read. Resolves to how many were reminded.
 */
export async function remindFollowUps(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = dateKeyIST(now);
  const branches = await db.collection(`orgs/${orgId}/branches`).select().get();
  let reminded = 0;
  for (const branch of branches.docs) {
    if (!(await gate(orgId, branch.id))) continue;
    let holders: Promise<string[]> | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const due = await followUpsCol(orgId).where('branchId', '==', branch.id).where('status', '==', 'OPEN').where('remindOn', '<=', today).orderBy('remindOn').limit(REMIND_PAGE).get();
      if (due.empty) break;
      const list: { uid: string; notice: Notice }[] = [];
      for (const f of due.docs) {
        const owner = (f.get('owner') as Owner | null) ?? null;
        // Nobody's: those who follow up the branch's enquiries.
        const uids = owner ? [owner.uid] : await (holders ??= holdersAt(orgId, branch.id, 'enquiries.manage'));
        const dueOn = f.get('dueOn') as string;
        const name = String(f.get('name') ?? '');
        const note = String(f.get('note') ?? '');
        for (const uid of uids) {
          list.push({
            uid,
            notice: {
              orgId,
              kind: 'enquiry.followUp',
              title: dueOn < today ? `Follow-up overdue (since ${dueOn}): ${name}` : `Follow up today: ${name}`,
              body: note || 'An enquiry to follow up.',
              link: `${LINKS.enquiries}/${f.get('enquiryId') as string}`,
              // Once a day for each follow-up, however often the job runs (or a run stopped before marking it).
              key: `${f.id}:${today}`,
              branchId: branch.id,
            },
          });
        }
      }
      await notifyNew(list);
      const batch = db.batch();
      for (const f of due.docs) batch.update(f.ref, { remindedOn: today, remindOn: dayAfter(today), remindedAt: FieldValue.serverTimestamp() });
      await batch.commit();
      reminded += due.size;
      if (due.size < REMIND_PAGE) break;
    }
  }
  return reminded;
}

/** The job: every active organization, each step on its own (one failing leaves the others). */
export async function runEnquiriesJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('enquiries');
  for (const org of orgs.docs) {
    if (hourIST(now) >= REMIND_FROM_HOUR) {
      await remindFollowUps(org.id, gate, now).catch((e: unknown) => logger.error('enquiries job: reminders failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
    }
    const meta = await metaConfigRef(org.id).get();
    if (meta.get('enabled') === true) {
      await retryDueLeads(org.id).catch((e: unknown) => logger.error('enquiries job: lead retries failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
    }
  }
}
