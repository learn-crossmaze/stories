// The daily summary (docs/INSIGHTS.md): each staff member's "what is waiting for you, and what happened yesterday",
// built once a day and shown in the console from 10 am India time. It can be put off twice, half an hour each time;
// "Got it" is recorded (and audited), and those who see their branches' staff see who has read today's.
//
// One document per person and day, `orgs/{o}/dailySummaries/{day}__{uid}`, written once by the morning job (or, for
// someone the job missed, when they first ask for it after 10 am) and changed only by its owner's "Got it" and "Remind
// me later". Someone with nothing waiting and nothing to hear about gets an empty one (`empty: true`), never shown,
// so asking again during the day costs one read, not the counting. Clients have no access to it (firestore.rules
// denies what it doesn't name): it is read through the queries below. Old ones are removed by a TTL policy on
// `expireAt` (firebase/firestore.indexes.json).
//
// It is part of the Daily summary module (Master control → Modules): a person gets one only where it is On at one of
// their branches, and each line only where the module of the page it stands for is On.
//
// The summaries still unread at 11 am go out by email (`daily_summary`, docs/EMAIL.md §6): `summaryEmail.ts` finds them
// through `unreadSummaries` and claims each with `markSummaryEmailed` below, which queues its email in the same
// transaction, and only while the person still has the roles and branches the summary was written for (`access`).
import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, type ModuleConfig, type ModuleKey, onSomewhere, readModules, stateAt } from '../core/modules.js';
import { type Actor, ALL_BRANCHES, type Membership, permissionsOf } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { inChunks } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import type { Permission } from '../generated/rbac.js';
import { addDays, daySpan, deliveries, deliveryQueue, joined, lending, received, renewalsDue, renewalsPaid, reservations } from './figures.js';

/** The hour (India time) the summary shows from. The morning job builds it a quarter of an hour before. */
export const SUMMARY_HOUR = 10;
/** When the summaries still unread go out by email (`unreadSummaries`, summaryEmail.ts). */
export const EMAIL_HOUR = 11;
/** "Remind me later": twice a day at most, half an hour each time. */
export const MOST_SNOOZES = 2;
export const SNOOZE_MINUTES = 30;
/** How long a summary is kept (the TTL policy deletes it after). */
const KEEP_DAYS = 60;
/** Approvals read once per organization for the whole morning's summaries: far more than ever wait at once. */
const QUEUE_LIMIT = 500;

const atHour = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+05:30`);
export const summaryTime = (day: string) => atHour(day, SUMMARY_HOUR);
/** When a day's summaries still unread go out by email. */
export const emailTime = (day: string) => atHour(day, EMAIL_HOUR);
const summariesCol = (orgId: string) => db.collection(`orgs/${orgId}/dailySummaries`);
export const summaryRef = (orgId: string, day: string, uid: string) => summariesCol(orgId).doc(`${day}__${uid}`);

/** What waits, by the page that deals with it (the web words each and links to its page). */
export type WaitingKey = 'deposits' | 'leave' | 'corrections' | 'payroll' | 'documents' | 'holds' | 'dispatch' | 'receive' | 'renewals';
/** What happened yesterday. */
export type HappenedKey = 'issued' | 'returned' | 'joined' | 'renewed' | 'received' | 'delivered';

export interface Line<K extends string> {
  key: K;
  count: number;
  /** Money lines: the amount, in paise. */
  amountMinor?: number;
}

export interface SummaryContent {
  waiting: Line<WaitingKey>[];
  happened: Line<HappenedKey>[];
}

interface Queued {
  /** Where it is (null: head office). */
  branchId: string | null;
  /** Whose request or work it is: nobody decides their own. */
  owners: string[];
}

const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/**
 * One organization's morning: the counts every summary draws on, each read once however many people's summaries
 * use it (a branch's counts, the approvals waiting across the organization).
 */
export class OrgDay {
  private readonly memo = new Map<string, Promise<unknown>>();
  readonly yesterday: string;

  constructor(
    readonly orgId: string,
    readonly day: string,
    readonly now: Date,
    /** The organization's module switches: read afresh by the morning job, as the router has them for one person. */
    readonly switches: Promise<ModuleConfig>,
  ) {
    this.yesterday = addDays(day, -1);
  }

  /** Whether `key` is On at a branch (null: head office, which follows the organization). */
  async on(key: ModuleKey, branchId: string | null): Promise<boolean> {
    return stateAt(await this.switches, key, branchId) === 'ON';
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.memo.has(key)) this.memo.set(key, load());
    return this.memo.get(key) as Promise<T>;
  }

  activeBranches(): Promise<string[]> {
    return this.once('branches', async () => (await db.collection(`orgs/${this.orgId}/branches`).where('status', '==', 'ACTIVE').select().get()).docs.map((d) => d.id));
  }

  /** A queue of approvals across the organization: who it belongs to and where. */
  private queue(name: string, read: () => Promise<FirebaseFirestore.QuerySnapshot>, owners: (d: FirebaseFirestore.QueryDocumentSnapshot) => unknown[]): Promise<Queued[]> {
    return this.once(`queue:${name}`, async () =>
      (await read()).docs.map((d) => ({ branchId: (d.get('branchId') as string | null | undefined) ?? null, owners: owners(d).filter((o): o is string => typeof o === 'string') })),
    );
  }

  queues() {
    const o = (name: string) => db.collection(`orgs/${this.orgId}/${name}`);
    return {
      deposits: () =>
        this.queue(
          'deposits',
          () => o('depositAdjustments').where('status', '==', 'PENDING').limit(QUEUE_LIMIT).get(),
          (d) => [d.get('proposedBy')],
        ),
      leave: () =>
        this.queue(
          'leave',
          () => o('leaveRequests').where('status', '==', 'PENDING').limit(QUEUE_LIMIT).get(),
          (d) => [d.get('employeeUid')],
        ),
      corrections: () =>
        this.queue(
          'corrections',
          () => o('attendanceCorrections').where('status', '==', 'PENDING').limit(QUEUE_LIMIT).get(),
          (d) => [d.get('employeeUid')],
        ),
      payroll: () =>
        this.queue(
          'payroll',
          () => o('payrollRuns').where('status', '==', 'SUBMITTED').limit(QUEUE_LIMIT).get(),
          (d) => [d.get('preparedBy'), d.get('submittedBy')],
        ),
      documents: () =>
        this.queue(
          'documents',
          () => db.collectionGroup('documents').where('orgId', '==', this.orgId).where('status', '==', 'PENDING').orderBy('uploadedAt').limit(QUEUE_LIMIT).get(),
          (d) => [d.get('uploadedBy'), d.get('employeeUid')],
        ),
    };
  }

  /** A branch's counts for the summary (what waits there now, and its yesterday). */
  branch(b: string) {
    const y = daySpan(this.yesterday);
    return {
      holds: () => this.once(`holds:${b}`, async () => (await reservations(this.orgId, b)).holds),
      deliveries: () => this.once(`deliveries:${b}`, () => deliveryQueue(this.orgId, b)),
      renewals: () => this.once(`renewals:${b}`, () => renewalsDue(this.orgId, b, this.now)),
      lent: () => this.once(`lent:${b}`, () => lending(this.orgId, b, y)),
      joined: () => this.once(`joined:${b}`, () => joined(this.orgId, b, y)),
      renewed: () => this.once(`renewed:${b}`, () => renewalsPaid(this.orgId, b, y)),
      received: () => this.once(`received:${b}`, () => received(this.orgId, b, y)),
      delivered: () => this.once(`delivered:${b}`, async () => (await deliveries(this.orgId, b, y)).completed),
    };
  }
}

type Person = Pick<Membership, 'uid' | 'roles' | 'customPerms' | 'branchIds' | 'status' | 'orgType'>;

const sum = async (branches: string[], one: (b: string) => Promise<number>) => (await Promise.all(branches.map(one))).reduce((n, v) => n + v, 0);

/**
 * What a summary was written for, in short: the person's permissions and branches. Its email goes only while they
 * still have exactly these (`markSummaryEmailed`), so a role taken away or a branch less since the morning never sends
 * lines they may no longer see.
 */
export const accessOf = (person: Person): string =>
  createHash('sha256')
    .update(JSON.stringify([[...permissionsOf(person)].sort(), [...person.branchIds].sort()]))
    .digest('base64url')
    .slice(0, 22);

/** Whether the daily summary is On for someone: at one of their branches (with every branch: anywhere). */
export function summaryOnFor(switches: ModuleConfig, branchIds: readonly string[]): boolean {
  if (branchIds.includes(ALL_BRANCHES)) return onSomewhere(switches, 'dailySummary');
  return branchIds.some((b) => stateAt(switches, 'dailySummary', b) === 'ON');
}

/**
 * One person's summary: what waits for them, as the console's menu counts it (approvals at their branches that are
 * not their own; books held for members to collect, deliveries to send and to take back, renewals due, at the
 * branches where they may see them), and what happened at those branches yesterday. Each line needs the permission
 * of the page it stands for, and counts only where that page's module is On.
 */
export async function summaryOf(ctx: OrgDay, person: Person): Promise<SummaryContent> {
  const perms = permissionsOf(person);
  const all = person.branchIds.includes(ALL_BRANCHES);
  const active = await ctx.activeBranches();
  const branches = all ? active : active.filter((b) => person.branchIds.includes(b));
  const onAt = await Promise.all(
    (['desk', 'reservations', 'deliveries'] as const).map(async (key) => [key, (await Promise.all(branches.map((b) => ctx.on(key, b)))).map((ok, i) => (ok ? branches[i] : null))] as const),
  );
  const where = (perm: Permission, key?: (typeof onAt)[number][0]) => {
    if (!perms.has(perm)) return [];
    if (!key) return branches;
    return onAt.find(([k]) => k === key)![1].filter((b): b is string => b !== null);
  };
  const mine = (q: Queued) => (all || (q.branchId !== null && person.branchIds.includes(q.branchId))) && !q.owners.includes(person.uid);
  const waitingFor = async (perm: Permission, key: ModuleKey | null, read: () => Promise<Queued[]>) => {
    if (!perms.has(perm)) return 0;
    const queued = (await read()).filter(mine);
    if (!key) return queued.length;
    return (await Promise.all(queued.map((x) => ctx.on(key, x.branchId)))).filter(Boolean).length;
  };
  const q = ctx.queues();
  const members = where('members.view');
  const desk = where('members.view', 'desk');
  const shelf = where('members.view', 'reservations');
  const runs = where('delivery.manage', 'deliveries');
  const tills = where('payments.view');

  const [deposits, leave, corrections, payroll, documents, holds, dispatch, receive, renewals] = await Promise.all([
    waitingFor('deposits.approve', null, q.deposits),
    waitingFor('leave.approve', 'leave', q.leave),
    waitingFor('corrections.approve', 'attendance', q.corrections),
    waitingFor('payroll.approve', 'payroll', q.payroll),
    waitingFor('documents.verify', 'hrDocuments', q.documents),
    sum(shelf, (b) => ctx.branch(b).holds()),
    sum(runs, async (b) => (await ctx.branch(b).deliveries()).requested),
    sum(runs, async (b) => (await ctx.branch(b).deliveries()).returning),
    sum(members, (b) => ctx.branch(b).renewals()),
  ]);
  const [issued, returned, newMembers, renewed, money, delivered] = await Promise.all([
    sum(desk, async (b) => (await ctx.branch(b).lent()).issued),
    sum(desk, async (b) => (await ctx.branch(b).lent()).returned),
    sum(members, (b) => ctx.branch(b).joined()),
    sum(members, (b) => ctx.branch(b).renewed()),
    Promise.all(tills.map((b) => ctx.branch(b).received())),
    sum(runs, (b) => ctx.branch(b).delivered()),
  ]);
  const waiting: Line<WaitingKey>[] = [
    { key: 'deposits' as const, count: deposits },
    { key: 'leave' as const, count: leave },
    { key: 'corrections' as const, count: corrections },
    { key: 'payroll' as const, count: payroll },
    { key: 'documents' as const, count: documents },
    { key: 'holds' as const, count: holds },
    { key: 'dispatch' as const, count: dispatch },
    { key: 'receive' as const, count: receive },
    { key: 'renewals' as const, count: renewals },
  ].filter((l) => l.count > 0);
  const payments = money.reduce((n, m) => n + m.payments, 0);
  const happened: Line<HappenedKey>[] = [
    { key: 'issued' as const, count: issued },
    { key: 'returned' as const, count: returned },
    { key: 'joined' as const, count: newMembers },
    { key: 'renewed' as const, count: renewed },
    { key: 'received' as const, count: payments, amountMinor: money.reduce((n, m) => n + m.amountMinor, 0) },
    { key: 'delivered' as const, count: delivered },
  ].filter((l) => l.count > 0);
  return { waiting, happened };
}

/** What writing one person's summary did: written (with something in it), written empty, or nothing (there already, or off). */
export type Written = 'written' | 'empty' | 'none';

/**
 * Writes one person's summary for the day, unless it is there already or the daily summary is not On at any of their
 * branches. Someone with nothing waiting and nothing that happened at their branches gets an empty one, never shown.
 * Created, never overwritten, so a second run, or the person asking while the job runs, leaves the first one (and
 * whether it was read) as it is.
 */
export async function writeSummary(ctx: OrgDay, m: Person & Pick<Membership, 'displayName' | 'email'>): Promise<Written> {
  if (!summaryOnFor(await ctx.switches, m.branchIds)) return 'none';
  const ref = summaryRef(ctx.orgId, ctx.day, m.uid);
  if ((await ref.get()).exists) return 'none';
  const content = await summaryOf(ctx, m);
  const empty = !content.waiting.length && !content.happened.length;
  try {
    await ref.create({
      uid: m.uid,
      name: m.displayName || m.email || '',
      email: m.email ?? null,
      day: ctx.day,
      branchIds: m.branchIds,
      access: accessOf(m),
      ...content,
      empty,
      waitingCount: content.waiting.reduce((n, l) => n + l.count, 0),
      builtAt: FieldValue.serverTimestamp(),
      readAt: null,
      snoozes: 0,
      snoozedUntil: null,
      emailedAt: null,
      expireAt: Timestamp.fromMillis(ctx.now.getTime() + KEEP_DAYS * 86_400_000),
    });
    return empty ? 'empty' : 'written';
  } catch (e) {
    // ALREADY_EXISTS: written meanwhile by the other path (the job, or the person's own first look).
    if ((e as { code?: unknown }).code === 6) return 'none';
    throw e;
  }
}

/**
 * Every active staff member's summary in one organization (`written` counts those with something in them); one
 * person failing never stops the rest. An organization where the daily summary is On nowhere is left alone.
 */
export async function buildOrgSummaries(orgId: string, now = new Date()): Promise<{ written: number; failed: number }> {
  const switches = readModules(orgId);
  if (!onSomewhere(await switches, 'dailySummary')) return { written: 0, failed: 0 };
  const ctx = new OrgDay(orgId, dateKeyIST(now), now, switches);
  const people = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  let written = 0;
  let failed = 0;
  await inChunks(people.docs, 8, async (d) => {
    try {
      if ((await writeSummary(ctx, d.data() as Membership)) === 'written') written++;
    } catch (e) {
      failed++;
      logger.error('daily summary: one person failed', { job: 'daily-summary', orgId, uid: d.get('uid'), error: e instanceof Error ? e.message : String(e) });
    }
  });
  return { written, failed };
}

/** Every active organization's summaries for today: the morning job, at 09:45 India time (functions/src/index.ts). */
export async function buildDailySummaries(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  let written = 0;
  let failed = 0;
  for (const o of orgs.docs) {
    try {
      const r = await buildOrgSummaries(o.id, now);
      written += r.written;
      failed += r.failed;
    } catch (e) {
      failed++;
      logger.error('daily summary: an organization failed', { job: 'daily-summary', orgId: o.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  (failed ? logger.warn : logger.info)(`daily summary: ${written} written, ${failed} failed`, { job: 'daily-summary', written, failed });
  return { written, failed };
}

// ---------------------------------------------------------------- the console

/** A summary as the console shows it (null for none, or an empty one). */
const view = (snap: FirebaseFirestore.DocumentSnapshot) => ({
  day: String(snap.get('day')),
  waiting: (snap.get('waiting') as Line<WaitingKey>[] | undefined) ?? [],
  happened: (snap.get('happened') as Line<HappenedKey>[] | undefined) ?? [],
  waitingCount: Number(snap.get('waitingCount') ?? 0),
  builtAt: iso(snap.get('builtAt')),
  readAt: iso(snap.get('readAt')),
});

/**
 * Where the caller's summary for today stands: `ready` (it has something in it), `empty` (written with nothing waiting
 * and nothing to report: never shown), `later` (not written yet: before 10 am) or `none` (none today: no membership
 * here, or the daily summary is not On at their branches).
 */
export type SummaryState = 'ready' | 'empty' | 'later' | 'none';

/**
 * The caller's summary for today, and whether to show it now: from 10 am, until they press "Got it", except while
 * they have put it off. Someone the morning job missed (given a role since, or the job had not run) gets theirs
 * built now.
 */
export const today = query('summary-today', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.requireMember(input.orgId);
  const now = new Date();
  const day = dateKeyIST(now);
  const ref = summaryRef(input.orgId, day, actor.uid);
  const switches = cachedModules(input.orgId);
  // A Super Admin with no membership here has no summary of their own.
  const [m, stored] = await Promise.all([actor.membership(input.orgId), ref.get()]);
  // Switched off at their branches since it was written: no longer shown.
  const on = !!m && summaryOnFor(await switches, m.branchIds);
  let snap = stored;
  if (on && !snap.exists && now >= summaryTime(day)) {
    // This query writes (the caller's own summary): only once it is known they belong to the organization.
    actor.assertDecided();
    await writeSummary(new OrgDay(input.orgId, day, now, switches), m);
    snap = await ref.get();
  }
  const snoozes = Number(snap.get('snoozes') ?? 0);
  const until = snap.get('snoozedUntil') instanceof Timestamp ? (snap.get('snoozedUntil') as Timestamp).toDate() : null;
  const summary = on && snap.exists && !snap.get('empty') ? view(snap) : null;
  const state: SummaryState = !on ? 'none' : summary ? 'ready' : snap.exists ? 'empty' : now < summaryTime(day) ? 'later' : 'none';
  return {
    day,
    state,
    summary,
    show: !!summary && !summary.readAt && now >= summaryTime(day) && !(until && until > now),
    snoozesLeft: Math.max(0, MOST_SNOOZES - snoozes),
    snoozedUntil: until?.toISOString() ?? null,
  };
});

const dayInput = z.strictObject({ orgId: id, day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)') });

/** The caller's own summary of a day, read in the command's transaction (its id holds their uid: never someone else's). */
async function own(actor: Actor, tx: Transaction, orgId: string, day: string) {
  await actor.requireMember(orgId, tx);
  const ref = summaryRef(orgId, day, actor.uid);
  const snap = await tx.get(ref);
  // An empty one was never shown: there is nothing to read or put off.
  if (!snap.exists || snap.get('empty')) throw errors.notFound('That summary');
  return { ref, snap };
}

/** "Got it": recorded with the time, once, and in the audit log. */
export const read = command('summary-read', dayInput, async ({ actor, input, requestId }, tx) => {
  const { ref, snap } = await own(actor, tx, input.orgId, input.day);
  const was = iso(snap.get('readAt'));
  if (was) return { readAt: was };
  const at = Timestamp.now();
  tx.update(ref, { readAt: at, snoozedUntil: null });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'summary.read',
    entityType: 'dailySummary',
    entityId: ref.id,
    // Someone's summary covers all their branches: the line goes to those who audit every branch.
    branchId: null,
    after: { day: input.day, waitingCount: Number(snap.get('waitingCount') ?? 0), snoozes: Number(snap.get('snoozes') ?? 0) },
  });
  return { readAt: at.toDate().toISOString() };
});

/** "Remind me later": half an hour, twice a day at most. */
export const snooze = command('summary-snooze', dayInput, async ({ actor, input }, tx) => {
  const { ref, snap } = await own(actor, tx, input.orgId, input.day);
  if (snap.get('readAt')) throw errors.conflict('ALREADY_READ');
  const snoozes = Number(snap.get('snoozes') ?? 0);
  if (snoozes >= MOST_SNOOZES) throw errors.conflict('NO_MORE_SNOOZES', `You have put it off ${MOST_SNOOZES} times today. Please read it now.`);
  const until = new Date(Date.now() + SNOOZE_MINUTES * 60_000);
  tx.update(ref, { snoozes: snoozes + 1, snoozedUntil: Timestamp.fromDate(until) });
  return { snoozedUntil: until.toISOString(), snoozesLeft: MOST_SNOOZES - snoozes - 1 };
});

/**
 * Who has read today's summary, for those who see their branches' staff (`staff.view`): everyone with a summary
 * today at the caller's branches (someone with every branch is listed only for those who see every branch), the
 * unread first.
 */
export const reads = query('summary-reads', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('staff.view')) throw errors.forbidden('Only those who see their branch staff can see who has read the daily summary.');
  const day = dateKeyIST(new Date());
  const snaps = await summariesCol(input.orgId).where('day', '==', day).limit(1000).get();
  const all = branchIds.includes(ALL_BRANCHES);
  const people = snaps.docs
    .filter((d) => d.get('uid') !== actor.uid && !d.get('empty'))
    .filter((d) => all || ((d.get('branchIds') as string[] | undefined) ?? []).some((b) => b !== ALL_BRANCHES && branchIds.includes(b)))
    .map((d) => ({
      uid: String(d.get('uid')),
      name: String(d.get('name') ?? ''),
      readAt: iso(d.get('readAt')),
      snoozes: Number(d.get('snoozes') ?? 0),
      waitingCount: Number(d.get('waitingCount') ?? 0),
    }))
    .sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || a.name.localeCompare(b.name));
  return { day, people, read: people.filter((p) => p.readAt).length, total: people.length };
});

// ---------------------------------------------------------------- the summaries still unread, for their email

/** A summary nobody has read yet, as its email needs it. */
export interface UnreadSummary extends SummaryContent {
  id: string;
  uid: string;
  name: string;
  email: string;
  day: string;
  /** The person's branches when it was written (`*`: every branch); `markSummaryEmailed` claims it only while they still have these. */
  branchIds: string[];
  waitingCount: number;
}

/**
 * At EMAIL_HOUR (summaryEmail.ts): the day's summaries still unread in the console and not emailed yet, with an
 * address to send them to. Each is claimed with `markSummaryEmailed` and goes out only if that says true (it says
 * false for one read or claimed meanwhile).
 */
export async function unreadSummaries(orgId: string, day: string): Promise<UnreadSummary[]> {
  const snaps = await summariesCol(orgId).where('day', '==', day).where('readAt', '==', null).limit(1000).get();
  return snaps.docs
    .filter((d) => !d.get('empty') && !d.get('emailedAt') && typeof d.get('email') === 'string' && d.get('email'))
    .map((d) => ({
      id: d.id,
      uid: String(d.get('uid')),
      name: String(d.get('name') ?? ''),
      email: String(d.get('email')),
      branchIds: ((d.get('branchIds') as string[] | undefined) ?? []).filter((b) => typeof b === 'string'),
      ...view(d),
      day,
    }));
}

/**
 * Marks a summary emailed, so it goes out once: true only for one still unread and not marked before, whose person is
 * still on the staff, with their account switched on and the permissions and branches it was written for (`access`:
 * written before a change, it may show what they no longer see). Otherwise it changes nothing and says false: a
 * second call, one after the person read it in the console, or one for someone removed, switched off or changed since.
 * `queue` writes its email in the same transaction (writes only), so a summary is never marked without its email nor
 * emailed twice; when it says nothing was queued (the email is switched off), the summary is left unmarked and this
 * says false.
 */
export async function markSummaryEmailed(orgId: string, summaryId: string, queue?: (tx: Transaction) => boolean): Promise<boolean> {
  const ref = summariesCol(orgId).doc(summaryId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('empty') || snap.get('readAt') || snap.get('emailedAt')) return false;
    // Read in the transaction: a role taken away while it is claimed makes it try again, and then say false.
    const uid = String(snap.get('uid'));
    const [profile, membership] = await tx.getAll(db.doc(`users/${uid}`), db.doc(`users/${uid}/memberships/${orgId}`));
    if (profile.exists && profile.get('status') !== 'ACTIVE') return false;
    const m = membership.exists ? (membership.data() as Membership) : null;
    // One written before `access` was kept can't be compared: it waits in the console.
    if (m?.status !== 'ACTIVE' || snap.get('access') !== accessOf(m)) return false;
    if (queue && !queue(tx)) return false;
    tx.update(ref, { emailedAt: FieldValue.serverTimestamp() });
    return true;
  });
}
