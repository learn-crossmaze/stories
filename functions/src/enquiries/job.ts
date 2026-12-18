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
/** Follow-ups reminded per organization per run (the rest wait for the next hour). */
const PER_RUN = 1000;

/** Reminds the owners of follow-ups due today or overdue at the branches where the module is On. Resolves to how many were reminded. */
export async function remindFollowUps(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = dateKeyIST(now);
  const due = await followUpsCol(orgId).where('status', '==', 'OPEN').where('dueOn', '<=', today).orderBy('dueOn').limit(PER_RUN).get();
  const list: { uid: string; notice: Notice }[] = [];
  const reminded: FirebaseFirestore.DocumentReference[] = [];
  const holders = new Map<string, Promise<string[]>>();
  for (const f of due.docs) {
    if (f.get('remindedOn') === today) continue;
    const branchId = f.get('branchId') as string;
    if (!(await gate(orgId, branchId))) continue;
    const owner = (f.get('owner') as Owner | null) ?? null;
    if (!owner && !holders.has(branchId)) holders.set(branchId, holdersAt(orgId, branchId, 'enquiries.manage'));
    const uids = owner ? [owner.uid] : await holders.get(branchId)!;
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
          // Once a day for each follow-up, however often the job runs.
          key: `${f.id}:${today}`,
          branchId,
        },
      });
    }
    reminded.push(f.ref);
  }
  await notifyNew(list);
  for (let i = 0; i < reminded.length; i += 400) {
    const batch = db.batch();
    for (const ref of reminded.slice(i, i + 400)) batch.update(ref, { remindedOn: today, remindedAt: FieldValue.serverTimestamp() });
    await batch.commit();
  }
  return reminded.length;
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
