// The morning reminder of circulars (docs/BRANCH_OPS.md §3): from two days before a circular's acknowledge-by date to a
// week after it, those who haven't acknowledged its version are reminded, once a day.
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { acksCol, type Circular, circularsCol, inAudience, staffOf } from './model.js';

const BEFORE_DAYS = 2;
const AFTER_DAYS = 7;
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Reminds the readers of an organization's circulars near or past their date. Resolves to how many notices. */
export async function remindCirculars(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  // Circulars are the organization's: the organization's own switch decides.
  if (!(await gate(orgId, null))) return 0;
  const today = todayIST(now);
  const due = await circularsCol(orgId).where('status', '==', 'PUBLISHED').where('ackBy', '>=', shift(today, -AFTER_DAYS)).where('ackBy', '<=', shift(today, BEFORE_DAYS)).get();
  if (due.empty) return 0;
  const staff = await staffOf(orgId);
  let written = 0;
  for (const d of due.docs) {
    const c = d.data() as Circular;
    const acks = await acksCol(orgId).where('circularId', '==', d.id).where('version', '==', c.version).select('uid').get();
    const done = new Set(acks.docs.map((a) => a.get('uid') as string));
    const late = c.ackBy! < today;
    written += await notifyNew(
      staff
        .filter((s) => inAudience(s.m, s.departmentId, c.audience) && !done.has(s.reader.uid))
        .map((s) => ({
          uid: s.reader.uid,
          notice: {
            orgId,
            kind: 'circular.reminder' as const,
            title: `Please acknowledge: ${c.title}`,
            body: late ? `It was to be acknowledged by ${c.ackBy}.` : `Acknowledge it by ${c.ackBy}.`,
            link: `${LINKS.myCirculars}?open=${d.id}`,
            key: `circular:${d.id}:v${c.version}:${today}`,
          },
        })),
    );
  }
  return written;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runCircularsJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('circulars');
  for (const org of orgs.docs) {
    await remindCirculars(org.id, gate, now).catch((e: unknown) => logger.error('circulars job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
