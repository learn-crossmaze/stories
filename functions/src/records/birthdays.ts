// Birthday wishes (docs/LIBRARY.md §Members, docs/HRMS.md §5, docs/DECISIONS.md D46): once a day, each active member
// and each working employee whose birthday it is (in India) gets the registry's birthday wishes, on the channels the
// organization (and branch) switched on under Master control → Notifications. Every channel is off until chosen, so
// nothing goes out until someone asks for it. A run that stops part way runs again: each wish has a fixed id for the
// person and the year, so nobody hears twice. Before any wish, the records of every place where the module is on are
// filled in (records/details.ts `fillInOlderRecords`), so a member registered before the module existed is wished too.
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { queueEventsNow } from '../core/channels.js';
import { jobGate } from '../core/modules.js';
import { notifyNew } from '../core/notify.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { WORKING_STATUSES } from '../hr/model.js';
import { fillInOlderRecords } from './details.js';

const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The birthdays (month and day) to wish on an IST day: 29 February's on the 28th in a year without one. */
export function birthdaysOn(day: string): string[] {
  const md = day.slice(5);
  return md === '02-28' && !leap(Number(day.slice(0, 4))) ? ['02-28', '02-29'] : [md];
}

/** Fills in older records, then queues today's birthday wishes; resolves to how many people had something queued. */
export async function sendBirthdayWishes(now = new Date()): Promise<number> {
  // A failure here holds back nobody whose record already has its birthday; the next morning tries again.
  await fillInOlderRecords().catch((e: unknown) => logger.error('birthday wishes: older records not filled in', { job: 'birthdayWishes', error: e instanceof Error ? e.message : String(e) }));
  const day = dateKeyIST(now);
  const year = day.slice(0, 4);
  const on = jobGate('birthdays');
  let sent = 0;
  for (const md of birthdaysOn(day)) {
    const members = db.collectionGroup('members').where('status', '==', 'ACTIVE').where('birthMD', '==', md);
    const toMembers = await sweep(`birthdayWishes.members.${md}`, members, async (m) => {
      const orgId = m.ref.parent.parent!.id;
      const branchId = (m.get('homeBranchId') as string | undefined) ?? null;
      if (!(await on(orgId, branchId))) return false;
      return (await queueEventsNow([{ id: `birthday_${m.id}_${year}`, orgId, branchId, event: 'birthday_member', memberId: m.id, ref: { memberId: m.id } }])) > 0;
    });
    sent += toMembers.changed;

    const employees = db.collectionGroup('employees').where('birthMD', '==', md).where('status', 'in', WORKING_STATUSES);
    const toStaff = await sweep(`birthdayWishes.staff.${md}`, employees, async (e) => {
      const orgId = e.ref.parent.parent!.id;
      const branchId = (e.get('branchId') as string | null | undefined) ?? null;
      const uid = e.get('uid') as string | null | undefined;
      if (!uid || !(await on(orgId, branchId))) return false;
      const first =
        String(e.get('fullName') ?? '')
          .trim()
          .split(/\s+/)[0] ?? '';
      const notice = {
        orgId,
        branchId,
        kind: 'birthday.staff' as const,
        title: first ? `Happy birthday, ${first}!` : 'Happy birthday!',
        body: 'Wishing you a wonderful year ahead, from all of us.',
        link: '/me',
        key: `birthday_${year}`,
      };
      return (await notifyNew([{ uid, notice }])) > 0;
    });
    sent += toStaff.changed;
  }
  return sent;
}
