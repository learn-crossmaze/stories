import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type DocumentReference, type Transaction, type WriteBatch } from 'firebase-admin/firestore';

import type { Permission } from '../generated/rbac.js';
import { channelQueue } from './channels.js';
import { db } from './firebase.js';
import { eventOfKind, type NoticeKind } from './notifyRegistry.js';
import { cachedNotifySettings, channelWanted, primeNotifySettings } from './notifySettings.js';
import { ALL_BRANCHES, coversBranch, holds, type Membership } from './rbac.js';

/**
 * In-app notifications (docs/HRMS.md §11): users/{uid}/notifications/{id},
 * written by functions when someone else acts on something of yours. The
 * owner reads them and may only mark them read. `expireAt` lets a Firestore
 * TTL policy clear old ones.
 *
 * Each kind belongs to an event of the notification registry (core/notifyRegistry.ts), which says the channels it
 * goes out on: in the app, as a WhatsApp staff notification, by email. An organization (and a branch) may switch
 * each on or off under Master control → Notifications (core/notifySettings.ts).
 */
export interface Notice {
  orgId: string;
  /** What happened, e.g. 'leave.approved' (its event in the registry decides the channels). */
  kind: NoticeKind;
  title: string;
  body?: string;
  /** A path in the web app to open. */
  link?: string;
  /**
   * What makes this the same notice again: the requestId of the command that sends it, or what a job reports on
   * (an enquiry's id, a branch and a day). With the recipient and the kind it fixes the notification's id (and its
   * WhatsApp and email copies'), so work that runs again writes the same notice instead of a second one.
   */
  key: string;
  /** The branch it is about, when known: that branch's own notification switches apply (else the organization's). */
  branchId?: string | null;
  /** Also sent as a WhatsApp staff alert where the event, and the branch, send those (default true). */
  whatsapp?: boolean;
}

const KEEP_DAYS = 90;

/** The notification's id: the same key, recipient and kind always give the same id. */
export const noticeId = (key: string, uid: string, kind: string) => createHash('sha256').update(`${key}\n${uid}\n${kind}`).digest('hex').slice(0, 32);

const noticeRef = (uid: string, id: string) => db.doc(`users/${uid}/notifications/${id}`);

/** One write a notice makes: the notification in the app, or its copy queued on WhatsApp or by email. */
interface Part {
  ref: DocumentReference;
  /** Writes it in the writer; false when nothing was written (the channel has it off). */
  write(writer: Transaction | WriteBatch): boolean;
}

/**
 * What a notice writes for `uid`, by its event's channels as the organization (and branch) have them. The notice in
 * the app follows the settings the caller read first; a copy on WhatsApp or by email is queued unless they say it is
 * off, and its sender checks them again (core/notifySettings.ts `channelWanted`).
 */
function partsOf(uid: string, notice: Notice): Part[] {
  const id = noticeId(notice.key, uid, notice.kind);
  const event = eventOfKind(notice.kind);
  const branchId = notice.branchId ?? null;
  const parts: Part[] = [];
  if (cachedNotifySettings(notice.orgId).channel(event, 'inApp', branchId).value) {
    const ref = noticeRef(uid, id);
    parts.push({
      ref,
      write: (writer) => {
        (writer as Transaction).set(ref, {
          orgId: notice.orgId,
          kind: notice.kind,
          title: notice.title,
          body: notice.body ?? null,
          link: notice.link ?? null,
          read: false,
          at: FieldValue.serverTimestamp(),
          expireAt: Timestamp.fromMillis(Date.now() + KEEP_DAYS * 86_400_000),
        });
        return true;
      },
    });
  }
  // The same notice on WhatsApp, when the employee's branch sends staff notifications (the sender finds the branch).
  // It goes out as the one staff template, so it carries its notice's event and branch for the sender to check again.
  const whatsapp = notice.whatsapp !== false && channelWanted(notice.orgId, branchId, event.key, 'whatsapp') ? channelQueue('whatsapp') : undefined;
  if (whatsapp) {
    const copy = `staff_${id}`;
    parts.push({
      ref: whatsapp.ref(notice.orgId, copy),
      write: (writer) =>
        whatsapp.queue(writer, {
          id: copy,
          orgId: notice.orgId,
          branchId: null,
          event: 'staff_alert',
          uid,
          vars: { title: notice.title, details: notice.body ?? '' },
          ref: { kind: notice.kind },
          notice: { event: event.key, branchId },
        }),
    });
  }
  // And by email, for the events that have one, where the organization (and branch) switched it on.
  const email = channelWanted(notice.orgId, branchId, event.key, 'email') ? channelQueue('email') : undefined;
  if (email) {
    const copy = `staff_${id}`;
    parts.push({
      ref: email.ref(notice.orgId, copy),
      write: (writer) =>
        email.queue(writer, {
          id: copy,
          orgId: notice.orgId,
          branchId,
          event: event.key,
          uid,
          vars: { title: notice.title, details: notice.body ?? '', link: notice.link ?? '' },
          ref: { kind: notice.kind },
        }),
    });
  }
  return parts;
}

/**
 * Writes a notification for `uid` in the caller's transaction or batch (skipped when there is no account, or it is
 * the person acting), and queues its WhatsApp and email copies, each on the channels its event has on. Its id comes
 * from `notice.key`, so a transaction that runs again overwrites it. The copies are created, never overwritten (a
 * message already sent must not go again), so a batch that may be replayed must leave out what is already written:
 * use `notifyNew` there. In a transaction the settings come from the cache (core/notifySettings.ts): the command
 * pipeline fills it for a command whose input names its organization; any other caller calls `primeNotifySettings`
 * before its transaction.
 */
export function notify(writer: Transaction | WriteBatch, uid: string | null | undefined, notice: Notice, actorUid?: string) {
  if (!uid || uid === actorUid) return;
  for (const part of partsOf(uid, notice)) part.write(writer);
}

/** Writes per batch by `notifyNew` (each notice is up to three). */
const NOTIFY_PAGE = 150;

/**
 * Writes the notices that are not there yet, a page at a time, outside any transaction: for steps after a commit and
 * for scheduled jobs, which may run again after failing part way. Each part of a notice (in the app, its WhatsApp
 * copy, its email) already written (same key, recipient and kind) is left alone, so nobody hears twice. Resolves to
 * how many notices had something written. Two runs at once can't both write one: the second's batch fails on a copy,
 * and it reads afresh and tries once more.
 */
export async function notifyNew(list: { uid: string | null | undefined; notice: Notice }[], actorUid?: string): Promise<number> {
  // By notification path: the same notice listed twice is written once.
  const due = new Map<string, { uid: string; notice: Notice }>();
  for (const { uid, notice } of list) {
    if (uid && uid !== actorUid) due.set(noticeRef(uid, noticeId(notice.key, uid, notice.kind)).path, { uid, notice });
  }
  await Promise.all([...new Set([...due.values()].map((d) => d.notice.orgId))].map((o) => primeNotifySettings(o)));
  const all = [...due.values()];
  let written = 0;
  for (let i = 0; i < all.length; i += NOTIFY_PAGE) {
    const page = all.slice(i, i + NOTIFY_PAGE);
    for (let attempt = 1; ; attempt++) {
      const parts = page.flatMap((d, n) => partsOf(d.uid, d.notice).map((part) => ({ n, part })));
      if (!parts.length) break;
      const there = await db.getAll(...parts.map((p) => p.part.ref));
      const batch = db.batch();
      const wrote = new Set<number>();
      parts.forEach(({ n, part }, k) => {
        if (!there[k].exists && part.write(batch)) wrote.add(n);
      });
      if (!wrote.size) break;
      try {
        await batch.commit();
        written += wrote.size;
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

/** The people who hold `perm` for the whole organization (an organization-wide permission, such as `config.manage`). */
export async function holdersInOrg(orgId: string, perm: Permission): Promise<string[]> {
  const members = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return members.docs
    .map((d) => d.data() as Membership)
    .filter((m) => holds(m, perm) && coversBranch(m.branchIds ?? [], ALL_BRANCHES))
    .map((m) => m.uid);
}

/** Web paths notifications point to. */
export const LINKS = {
  me: '/me',
  myLeave: '/me/leave',
  myAttendance: '/me/attendance',
  /** Devices: a branch's attendance kiosks (and its scanners), the branch chosen at the top (docs/HRMS.md §8). */
  devices: '/admin/devices',
  /** Attendance: the Day tab first (docs/HRMS.md §8). */
  attendance: '/admin/attendance',
  /** A branch's holiday calendar and the changes asked for it (docs/HRMS.md §8). */
  calendar: '/admin/holiday-calendar',
  myPayslips: '/me/payslips',
  payroll: '/admin/payroll',
  whatsappLog: '/admin/settings/whatsapp',
  notifications: '/admin/settings/notifications',
  payments: '/ops/payments',
  /** A member's page is this, then `/` and their id. */
  members: '/ops/members',
  /** An enquiry's page is this, then `/` and its id. */
  enquiries: '/ops/enquiries',
  /** Cash at branch (renamed from the cash book; `/ops/cash` still leads here); `?tab=handovers` opens the handovers. */
  cash: '/ops/cash-at-branch',
  /** Staff petty cash: the person's own, the branch's staff and requests (docs/STAFF_CASH.md). */
  staffCash: '/ops/staff-cash',
  /** TDS: deducted, challans and returns in tabs (`?tab=challans`, docs/TDS.md). */
  tds: '/ops/tds',
  /** An expense's page is this, then `/` and its id. */
  expenses: '/ops/expenses',
  /** A purchase order's page is this, then `/` and its id. */
  purchaseOrders: '/ops/purchase-orders',
  /** Purchases & payments: orders, bills, payments and vendors in tabs (`?tab=bills`, docs/EXPENSES.md). */
  finance: '/ops/finance',
  /** Plans sold with a discount above the limit, waiting for a second person (docs/INVOICES.md §6). */
  discountApprovals: '/ops/discount-approvals',
  /** An employee's profile is this, then `/` and its id (Employees → People). */
  employee: '/admin/people',
  /** Resignations: HR's list, and a manager's people's (docs/HRMS.md §16). */
  resignations: '/admin/resignations',
  /** The person's own resignation. */
  myResignation: '/me/resignation',
  /** The interviews someone was chosen for, with their feedback (docs/HIRING.md §3). */
  myInterviews: '/me/interviews',
  /** A facility task's page is this, then `/` and its id (docs/FACILITY.md; until 2026-12-24 /ops/upkeep, which still opens it). */
  upkeep: '/ops/facility/tasks',
  /** Facility → Tasks (the board), with `?view=` for a list. */
  facility: '/ops/facility',
  /** Facility → Reported problems, waiting for a manager. */
  facilityReports: '/ops/facility/reports',
  /** Report a problem: the form and the person's own reports. */
  reportProblem: '/ops/report-problem',
  /** Facility → Compliance: late and missed checklists, tasks closed without attestation. */
  facilityCompliance: '/ops/facility/compliance',
  /** Facility → Checklists: the branch's checklists for the day, and their history (`?tab=history`). */
  checklists: '/ops/facility/checklists',
  /** The person's own circulars, to read and acknowledge. */
  myCirculars: '/me/circulars',
  /** An asset's page is this, then `/` and its id. */
  assets: '/ops/assets',
  /** The assets the person holds. */
  myAssets: '/me/assets',
  /** A partner's page is this, then `/` and its id. */
  partners: '/ops/partners',
  /** The branch's stock of items (docs/STOCK.md). */
  stock: '/ops/stock',
  /** An incident's page is this, then `/` and its id (docs/INCIDENTS.md). */
  incidents: '/ops/incidents',
  /** Head office's print and brand kit (docs/PRINT_KIT.md). */
  printKit: '/ops/brand-kit',
};
