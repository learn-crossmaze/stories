import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type Transaction, type WriteBatch } from 'firebase-admin/firestore';

import type { Permission } from '../generated/rbac.js';
import { queueWhatsApp } from '../messaging/whatsapp.js';
import { db } from './firebase.js';
import { coversBranch, holds, type Membership } from './rbac.js';

/**
 * In-app notifications (docs/HRMS.md §11): users/{uid}/notifications/{id},
 * written by functions when someone else acts on something of yours. The
 * owner reads them and may only mark them read. `expireAt` lets a Firestore
 * TTL policy clear old ones.
 */
export interface Notice {
  orgId: string;
  /** What happened, e.g. 'leave.approved'. */
  kind: string;
  title: string;
  body?: string;
  /** A path in the web app to open. */
  link?: string;
  /**
   * What makes this the same notice again: the requestId of the command that sends it, or what a job reports on
   * (an enquiry's id, a branch and a day). With the recipient and the kind it fixes the notification's id (and its
   * WhatsApp copy's), so work that runs again writes the same notice instead of a second one.
   */
  key: string;
  /** Also sent as a WhatsApp staff alert where the branch sends those (default true). */
  whatsapp?: boolean;
}

const KEEP_DAYS = 90;

/** The notification's id: the same key, recipient and kind always give the same id. */
export const noticeId = (key: string, uid: string, kind: string) => createHash('sha256').update(`${key}\n${uid}\n${kind}`).digest('hex').slice(0, 32);

const noticeRef = (uid: string, id: string) => db.doc(`users/${uid}/notifications/${id}`);

/**
 * Writes a notification for `uid` in the caller's transaction or batch (skipped when there is no account, or it is
 * the person acting), and queues the same notice on WhatsApp. Its id comes from `notice.key`, so a transaction that
 * runs again overwrites it. The WhatsApp copy is created, never overwritten (a message already sent must not go
 * again), so a batch that may be replayed must leave out notices already written: use `notifyNew` there.
 */
export function notify(writer: Transaction | WriteBatch, uid: string | null | undefined, notice: Notice, actorUid?: string) {
  if (!uid || uid === actorUid) return;
  const id = noticeId(notice.key, uid, notice.kind);
  (writer as Transaction).set(noticeRef(uid, id), {
    orgId: notice.orgId,
    kind: notice.kind,
    title: notice.title,
    body: notice.body ?? null,
    link: notice.link ?? null,
    read: false,
    at: FieldValue.serverTimestamp(),
    expireAt: Timestamp.fromMillis(Date.now() + KEEP_DAYS * 86_400_000),
  });
  // The same notice on WhatsApp, when the employee's branch sends staff notifications.
  if (notice.whatsapp !== false) {
    queueWhatsApp(writer, { id: `staff_${id}`, orgId: notice.orgId, branchId: null, event: 'staff_alert', uid, vars: { title: notice.title, details: notice.body ?? '' }, ref: { kind: notice.kind } });
  }
}

/** Notices written per batch by `notifyNew` (each is up to two writes). */
const NOTIFY_PAGE = 200;

/**
 * Writes the notices that are not there yet, a page at a time, outside any transaction: for steps after a commit and
 * for scheduled jobs, which may run again after failing part way. A notice already written (same key, recipient and
 * kind) is skipped with its WhatsApp copy, so nobody hears twice. Resolves to how many were written. Two runs at
 * once can't both write one: the second's batch fails on the WhatsApp copy, and it reads afresh and tries once more.
 */
export async function notifyNew(list: { uid: string | null | undefined; notice: Notice }[], actorUid?: string): Promise<number> {
  // By notification path: the same notice listed twice is written once.
  const due = new Map<string, { uid: string; notice: Notice }>();
  for (const { uid, notice } of list) {
    if (uid && uid !== actorUid) due.set(noticeRef(uid, noticeId(notice.key, uid, notice.kind)).path, { uid, notice });
  }
  const all = [...due.entries()];
  let written = 0;
  for (let i = 0; i < all.length; i += NOTIFY_PAGE) {
    const page = all.slice(i, i + NOTIFY_PAGE);
    for (let attempt = 1; ; attempt++) {
      const there = await db.getAll(...page.map(([path]) => db.doc(path)));
      const missing = page.filter((_, n) => !there[n].exists);
      if (!missing.length) break;
      const batch = db.batch();
      for (const [, { uid, notice }] of missing) notify(batch, uid, notice);
      try {
        await batch.commit();
        written += missing.length;
        break;
      } catch (e) {
        // ALREADY_EXISTS: another run wrote some of them meanwhile; read again and write the rest.
        if ((e as { code?: unknown }).code !== 6 || attempt >= 2) throw e;
      }
    }
  }
  return written;
}

/**
 * The people who hold `perm` at a branch of an organization (active memberships, roles of the organization's own
 * included). Super Admins are not listed: they are not members of every organization.
 */
export async function holdersAt(orgId: string, branchId: string, perm: Permission): Promise<string[]> {
  const members = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return members.docs
    .map((d) => d.data() as Membership)
    .filter((m) => holds(m, perm) && coversBranch(m.branchIds ?? [], branchId))
    .map((m) => m.uid);
}

/** Web paths notifications point to. */
export const LINKS = {
  me: '/me',
  myLeave: '/me/leave',
  myAttendance: '/me/attendance',
  myPayslips: '/me/payslips',
  payroll: '/admin/payroll',
  whatsappLog: '/admin/settings/whatsapp',
  payments: '/ops/payments',
  /** A member's page is this, then `/` and their id. */
  members: '/ops/members',
};
