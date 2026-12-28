import { createHmac, randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { isSealed } from '../../src/core/secrets.js';
import { addMonths, dateKeyIST } from '../../src/core/time.js';
import { DUE_OVERDUE_MAX } from '../../src/enquiries/enquiries.js';
import { dayAfter, REMIND_PAGE, remindFollowUps } from '../../src/enquiries/job.js';
import { handleMetaLeadsWebhook, MAX_TRIES, retryDueLeads } from '../../src/enquiries/meta.js';
import { handleReferPublic, REFER_LIMITS } from '../../src/enquiries/referrals.js';
import { takeInSubmission } from '../../src/enquiries/website.js';
import * as fns from '../../src/index.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, awayFromTheHour, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Enquiries (docs/ENQUIRIES.md): people who may join, per branch; follow-ups and reminders; making them members; the
 * figures per source and per member of staff; the website's membership enquiries; refer-a-friend and its reward; and
 * Facebook and Instagram lead ads through Meta's webhook. Who may, who may not, another branch, refusals in plain
 * words, replays, wrong states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, finance: TestUser, stranger: TestUser, reader: TestUser;
let org: string, cen: string, nth: string, planId: string;
const TODAY = dateKeyIST(new Date());

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, { orgId: org, ...data }, by, null);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}

const add = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<{ enquiryId: string }>('enquiries-create', { orgId: org, branchId: cen, source: 'WALK_IN', name: 'Meera Pillai', phone: '98765 11111', ...over }, by, requestId);
const enquiry = async (id: string) => (await db.doc(`orgs/${org}/enquiries/${id}`).get()).data()!;
const followUps = async (enquiryId: string) => (await db.collection(`orgs/${org}/enquiryFollowUps`).where('enquiryId', '==', enquiryId).get()).docs;
const person = { fullName: 'Meera Pillai', dob: '1988-04-12', phone: '98765 11111', email: 'meera@example.test' };

/** A stand-in for the HTTP response, keeping what the handler answered. */
const reply = () => {
  const r = { code: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    status(n: number) {
      r.code = n;
      return res;
    },
    set(k: string, v: string) {
      r.headers[k] = v;
      return res;
    },
    json(b: unknown) {
      r.body = b;
    },
    send(b?: unknown) {
      r.body = b;
    },
  };
  return { r, res };
};

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, finance, stranger, reader] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'fin', 'stranger', 'reader'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['ADULTS'],
    })
  ).planId;
});
afterEach(() => vi.restoreAllMocks());

describe('an enquiry', () => {
  it('is added by those who follow up the branch’s enquiries; others, and another branch, are refused', async () => {
    const { enquiryId } = await add(librarian, { ownerUid: seniorC.uid, interests: { children: true, adult: false, planId }, followUpOn: TODAY, followUpNote: 'Call back' });
    expect(await enquiry(enquiryId)).toMatchObject({
      branchId: cen,
      source: 'WALK_IN',
      name: 'Meera Pillai',
      phone: '+919876511111',
      status: 'NEW',
      owner: { uid: seniorC.uid },
      interests: { children: true, adult: false, planId, planName: 'Monthly Two' },
      nextFollowUp: { dueOn: TODAY },
      version: 1,
    });
    expect((await followUps(enquiryId)).map((f) => f.get('status'))).toEqual(['OPEN']);
    // The owner is told (someone else gave it to them).
    const told = await db.collection(`users/${seniorC.uid}/notifications`).where('kind', '==', 'enquiry.assigned').get();
    expect(told.size).toBe(1);
    expect(await failure(add(finance, { phone: '98765 22222' }))).toBe('FORBIDDEN');
    expect(await failure(add(stranger, { phone: '98765 22222' }))).toBe('FORBIDDEN');
    expect(await failure(add(seniorN, { phone: '98765 22222' }))).toBe('FORBIDDEN');
    // Another branch's enquiry reads as not found, and isn't in its list.
    expect(await failure(ask('enquiries-get', { enquiryId }, seniorN))).toBe('NOT_FOUND');
    expect(await failure(ask('enquiries-list', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect((await ask<{ items: { id: string }[] }>('enquiries-list', { branchId: cen }, librarian)).items.map((i) => i.id)).toEqual([enquiryId]);
    // An owner who doesn't follow up enquiries there can't be given one.
    expect(await refusal(add(librarian, { phone: '98765 33333', ownerUid: seniorN.uid }))).toMatchObject({
      reason: 'INVALID_INPUT',
      message: expect.stringContaining('Choose someone who follows up enquiries at this branch.'),
    });
  });

  it('refuses a second open enquiry with the same mobile number in plain words, unless added anyway', async () => {
    const { enquiryId } = await add(librarian);
    expect(await refusal(add(seniorC, { name: 'M. Pillai' }))).toEqual({
      reason: 'DUPLICATE_ENQUIRY',
      message: 'Meera Pillai already asked with this mobile number, and that enquiry is still open. Open it instead, or add this one anyway.',
    });
    const again = await add(seniorC, { name: 'M. Pillai', allowDuplicate: true });
    const got = await ask<{ samePhone: { id: string }[] }>('enquiries-get', { enquiryId }, librarian);
    expect(got.samePhone.map((s) => s.id)).toEqual([again.enquiryId]);
    // A member with that number is a duplicate too.
    await call(members.register, librarian, { orgId: org, homeBranchId: cen, ...person, phone: '98765 44444' });
    expect(await failure(add(librarian, { phone: '98765 44444' }))).toBe('DUPLICATE_ENQUIRY');
    expect(await failure(add(librarian, { phone: '12' }))).toBe('INVALID_INPUT');
  });

  it('names the person on another enquiry, or the member with the number, only to someone who may see them there', async () => {
    await add(seniorN, { branchId: nth, name: 'Kiran Shah', phone: '98765 70000' });
    // Central's librarian may not see North's enquiries: refused all the same, without the name.
    expect(await refusal(add(librarian, { phone: '98765 70000' }))).toEqual({
      reason: 'DUPLICATE_ENQUIRY',
      message: 'Someone with this mobile number already has an open enquiry at another branch. Ask that branch, or add this one anyway.',
    });
    expect(await refusal(add(owner, { phone: '98765 70000' }))).toMatchObject({ reason: 'DUPLICATE_ENQUIRY', message: expect.stringContaining('Kiran Shah already asked') });

    // A North member with the number: an enquiry at Central names them only to those who may see North's members.
    await call(members.register, seniorN, { orgId: org, homeBranchId: nth, ...person, fullName: 'Ravi Kumar', phone: '98765 71111', email: 'ravi@example.test' });
    const { enquiryId } = await add(librarian, { name: 'Ravi K.', phone: '98765 71111', allowDuplicate: true });
    type Got = { memberWithPhone: { name: string } | null };
    expect((await ask<Got>('enquiries-get', { enquiryId }, librarian)).memberWithPhone).toBeNull();
    expect((await ask<Got>('enquiries-get', { enquiryId }, owner)).memberWithPhone).toMatchObject({ name: 'Ravi Kumar' });
    // Central's own member is named to Central's librarian.
    await call(members.register, librarian, { orgId: org, homeBranchId: cen, ...person, fullName: 'Lata Iyer', phone: '98765 72222', email: 'lata@example.test' });
    const local = await add(librarian, { name: 'Lata', phone: '98765 72222', allowDuplicate: true });
    expect((await ask<Got>('enquiries-get', { enquiryId: local.enquiryId }, librarian)).memberWithPhone).toMatchObject({ name: 'Lata Iyer' });
  });

  it('a replay adds it once, and its audit entry keeps what changed apart', async () => {
    const requestId = randomUUID();
    const first = await add(librarian, {}, requestId);
    expect(await add(librarian, {}, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(1);
    const [entry] = await expectDetailsApart(org, 'enquiry.create', 'enquiries.view');
    expect(entry).toMatchObject({ entityId: first.enquiryId, branchId: cen, after: { source: 'WALK_IN', phone: '+919876511111' } });
  });

  it('moves along: contacted, visit booked (a follow-up that day), lost with a reason; a wrong move is refused', async () => {
    const { enquiryId } = await add(librarian);
    await api('enquiries-setStatus', { orgId: org, enquiryId, status: 'VISIT_BOOKED', visitOn: TODAY }, librarian);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'VISIT_BOOKED', nextFollowUp: { dueOn: TODAY } });
    expect(await failure(api('enquiries-setStatus', { orgId: org, enquiryId, status: 'VISIT_BOOKED' }, librarian))).toBe('INVALID_TRANSITION');
    expect(await failure(api('enquiries-setStatus', { orgId: org, enquiryId, status: 'LOST' }, librarian))).toBe('INVALID_INPUT');
    await api('enquiries-setStatus', { orgId: org, enquiryId, status: 'LOST', lostReason: 'PRICE', note: 'Too dear for now' }, librarian);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'LOST', lostReason: 'PRICE', lostNote: 'Too dear for now', nextFollowUp: null });
    // Its follow-ups left the day's list.
    expect((await followUps(enquiryId)).map((f) => f.get('status'))).toEqual(['CANCELLED']);
    expect(await refusal(api('enquiries-addFollowUp', { orgId: org, enquiryId, dueOn: TODAY }, librarian))).toEqual({
      reason: 'ENQUIRY_CLOSED',
      message: 'This enquiry is closed (they joined, or were lost). Open it again to follow it up.',
    });
    expect(await failure(api('enquiries-setStatus', { orgId: org, enquiryId, status: 'LOST', lostReason: 'PRICE' }, librarian))).toBe('INVALID_TRANSITION');
    await api('enquiries-setStatus', { orgId: org, enquiryId, status: 'CONTACTED' }, librarian);
    expect((await enquiry(enquiryId)).status).toBe('CONTACTED');
    expect(await failure(api('enquiries-setStatus', { orgId: org, enquiryId, status: 'CONTACTED' }, seniorN))).toBe('FORBIDDEN');
    expect((await auditEntries(org, 'enquiry.status')).length).toBe(3);
  });

  it('refuses an edit made over someone else’s change', async () => {
    const { enquiryId } = await add(librarian);
    const edit = (version: number) => api('enquiries-update', { orgId: org, enquiryId, version, source: 'CALL', name: 'Meera P.', phone: '98765 11111', ownerUid: librarian.uid }, seniorC);
    await edit(1);
    expect(await enquiry(enquiryId)).toMatchObject({ source: 'CALL', name: 'Meera P.', version: 2, owner: { uid: librarian.uid } });
    expect(await failure(edit(1))).toBe('CHANGED_MEANWHILE');
  });
});

describe('follow-ups', () => {
  it('done once with what came of it (a new enquiry is then contacted), with the next one; done twice at once is refused once', async () => {
    const { enquiryId } = await add(librarian, { ownerUid: librarian.uid, followUpOn: TODAY });
    const [f] = await followUps(enquiryId);
    const done = (by: TestUser, next: unknown = null) => api('enquiries-doneFollowUp', { orgId: org, followUpId: f.id, outcome: 'Coming on Saturday', next }, by);
    expect(await failure(done(seniorN))).toBe('FORBIDDEN');
    const both = await Promise.allSettled([done(librarian, { dueOn: TODAY, note: 'Remind about the visit' }), done(seniorC)]);
    expect(both.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(((both.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason as { details: { reason: string } }).details.reason).toBe('FOLLOW_UP_DONE');
    expect((await enquiry(enquiryId)).status).toBe('CONTACTED');
    expect(await refusal(done(librarian))).toEqual({ reason: 'FOLLOW_UP_DONE', message: 'This follow-up is already done.' });
  });

  it("shows the day's list, and reminds each owner once a day where the module is On", async () => {
    const mine = await add(librarian, { ownerUid: librarian.uid, followUpOn: TODAY, followUpNote: 'Ask about the family plan' });
    await add(seniorC, { phone: '98765 22222', name: 'Arjun Rao', followUpOn: TODAY });
    const due = await ask<{ items: { enquiryId: string; overdue: boolean }[] }>('enquiries-due', { branchId: cen, mine: true }, librarian);
    expect(due.items.map((i) => i.enquiryId)).toEqual([mine.enquiryId]);
    expect((await ask<{ items: unknown[] }>('enquiries-due', { branchId: cen }, librarian)).items).toHaveLength(2);
    expect(await failure(ask('enquiries-due', { branchId: cen }, finance))).toBe('FORBIDDEN');

    const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'enquiry.followUp').get()).size;
    expect(await remindFollowUps(org, jobGate('enquiries'))).toBe(2);
    // The owner, and for the one with no owner those who follow up the branch's enquiries.
    expect([await notices(librarian), await notices(seniorC), await notices(owner)]).toEqual([2, 1, 1]);
    expect(await remindFollowUps(org, jobGate('enquiries'))).toBe(0);
    expect(await notices(librarian)).toBe(2);
    // Off at the branch: nobody is reminded.
    await db
      .collection(`orgs/${org}/enquiryFollowUps`)
      .get()
      .then((s) => Promise.all(s.docs.map((d) => d.ref.update({ remindedOn: null, remindOn: TODAY }))));
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { enquiries: 'OFF' } });
    expect(await remindFollowUps(org, jobGate('enquiries'))).toBe(0);
    expect(await failure(ask('enquiries-due', { branchId: cen }, librarian))).toBe('MODULE_OFF');
  });
});

describe('every branch at once ("All branches", D181)', () => {
  it('lists the enquiries and follow-ups of every branch for someone with every branch, each with its branch', async () => {
    const c = await add(seniorC, { followUpOn: TODAY });
    const n = await add(seniorN, { branchId: nth, phone: '98765 33333', name: 'Kavya Iyer', followUpOn: TODAY });
    const list = await ask<{ items: { id: string; branchId: string }[] }>('enquiries-list', { branchId: null }, owner);
    expect(list.items.map((e) => [e.id, e.branchId]).sort()).toEqual(
      [
        [c.enquiryId, cen],
        [n.enquiryId, nth],
      ].sort(),
    );
    expect((await ask<{ items: unknown[] }>('enquiries-list', { branchId: null, view: 'ALL' }, owner)).items).toHaveLength(2);
    const due = await ask<{ items: { enquiryId: string; branchId: string }[] }>('enquiries-due', { branchId: null }, owner);
    expect(due.items.map((i) => i.branchId).sort()).toEqual([cen, nth].sort());
    expect((await ask<{ items: unknown[] }>('enquiries-due', { branchId: null, mine: true }, owner)).items).toHaveLength(0);
  });

  it('is refused, in plain words, to someone limited to some branches', async () => {
    await add(seniorN, { branchId: nth, phone: '98765 33333', name: 'Kavya Iyer' });
    for (const action of ['enquiries-list', 'enquiries-due']) {
      const r = await refusal(ask(action, { branchId: null }, seniorC));
      expect(r.reason).toBe('FORBIDDEN');
      expect(r.message).not.toBe('');
    }
    // Their own branch still lists, without North's.
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-list', { branchId: cen }, seniorC)).items.every((e) => e.branchId === cen)).toBe(true);
  });

  it('leaves out the branches where Enquiries is off', async () => {
    await add(seniorC, { followUpOn: TODAY });
    await add(seniorN, { branchId: nth, phone: '98765 33333', name: 'Kavya Iyer', followUpOn: TODAY });
    await call(modules.set, sa, { orgId: org, branchId: nth, states: { enquiries: 'OFF' } });
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-list', { branchId: null }, owner)).items.map((e) => e.branchId)).toEqual([cen]);
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-due', { branchId: null }, owner)).items.map((e) => e.branchId)).toEqual([cen]);
  });

  it('shows a Super Admin the enquiries of a branch where Enquiries is Upcoming, as one branch shows them (D94)', async () => {
    await add(seniorC, { followUpOn: TODAY });
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { enquiries: 'UPCOMING' } });
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-list', { branchId: cen }, sa)).items.map((e) => e.branchId)).toEqual([cen]);
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-list', { branchId: null }, sa)).items.map((e) => e.branchId)).toEqual([cen]);
    expect((await ask<{ items: { branchId: string }[] }>('enquiries-due', { branchId: null }, sa)).items.map((e) => e.branchId)).toEqual([cen]);
    // Upcoming is Off to everyone else.
    expect((await ask<{ items: unknown[] }>('enquiries-list', { branchId: null }, owner)).items).toHaveLength(0);
  });
});

describe('a long backlog of follow-ups', () => {
  /** Overdue follow-ups written straight in, as many months of them would be: each due a day earlier than the last. */
  async function backlog(n: number, branchId: string, ownerUid: string) {
    const first = Date.parse('2025-01-01T00:00:00Z');
    for (let i = 0; i < n; i += 400) {
      const batch = db.batch();
      for (let k = i; k < Math.min(n, i + 400); k++) {
        const dueOn = new Date(first + k * 86_400_000).toISOString().slice(0, 10);
        batch.set(db.collection(`orgs/${org}/enquiryFollowUps`).doc(), {
          enquiryId: `old_${k}`,
          branchId,
          name: `Old ${k}`,
          phone: null,
          owner: { uid: ownerUid, name: 'Staff' },
          dueOn,
          note: '',
          status: 'OPEN',
          outcome: '',
          remindOn: dueOn,
          remindedOn: null,
          createdBy: ownerUid,
          doneAt: null,
          doneBy: null,
        });
      }
      await batch.commit();
    }
  }

  it('reminds everything due, page after page, once a day, never reading a branch where the module is off', async () => {
    await backlog(REMIND_PAGE + 1, cen, librarian.uid);
    await backlog(3, nth, seniorN.uid);
    await call(modules.set, sa, { orgId: org, branchId: nth, states: { enquiries: 'OFF' } });
    const today = await add(librarian, { ownerUid: seniorC.uid, followUpOn: TODAY });
    const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'enquiry.followUp').get()).size;

    expect(await remindFollowUps(org, jobGate('enquiries'))).toBe(REMIND_PAGE + 2);
    expect([await notices(librarian), await notices(seniorC), await notices(seniorN)]).toEqual([REMIND_PAGE + 1, 1, 0]);
    // Each now waits for tomorrow.
    expect(await remindFollowUps(org, jobGate('enquiries'))).toBe(0);
    expect((await followUps(today.enquiryId))[0].data()).toMatchObject({ remindedOn: TODAY, remindOn: dayAfter(TODAY) });
    // The next morning, everything still open is reminded again.
    const tomorrow = new Date(Date.parse(`${dayAfter(TODAY)}T04:30:00Z`));
    expect(await remindFollowUps(org, jobGate('enquiries'), tomorrow)).toBe(REMIND_PAGE + 2);
  }, 120_000);

  it("keeps today's follow-ups on the day's list, with the latest overdue ones, however many wait", async () => {
    await backlog(DUE_OVERDUE_MAX + 1, cen, librarian.uid);
    const today = await add(librarian, { ownerUid: seniorC.uid, followUpOn: TODAY });
    type Due = { items: { enquiryId: string; dueOn: string; overdue: boolean }[]; moreOverdue: boolean };
    const all = await ask<Due>('enquiries-due', { branchId: cen }, librarian);
    expect(all.items).toHaveLength(DUE_OVERDUE_MAX + 1);
    expect(all.moreOverdue).toBe(true);
    // Earliest first: the oldest overdue one is the one left off; today's comes last.
    expect(all.items[0].dueOn).toBe('2025-01-02');
    expect(all.items.at(-1)).toMatchObject({ enquiryId: today.enquiryId, overdue: false });
    // "Only mine" is asked of the server, so someone else's backlog doesn't push theirs off either.
    const mine = await ask<Due>('enquiries-due', { branchId: cen, mine: true }, seniorC);
    expect(mine).toMatchObject({ items: [{ enquiryId: today.enquiryId }], moreOverdue: false });
  });
});

describe('making an enquiry a member', () => {
  it('registers them from the enquiry, links the member, closes its follow-ups and moves the figures', async () => {
    const { enquiryId } = await add(librarian, { ownerUid: librarian.uid, followUpOn: TODAY });
    const convert = (by: TestUser, requestId?: string) => api<{ memberId: string; code: string }>('enquiries-convert', { orgId: org, enquiryId, homeBranchId: cen, ...person }, by, requestId);
    expect(await failure(convert(finance))).toBe('FORBIDDEN');
    expect(await failure(convert(seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const made = await convert(librarian, requestId);
    expect(await convert(librarian, requestId)).toEqual(made);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'JOINED', member: { id: made.memberId, code: made.code, name: 'Meera Pillai' }, nextFollowUp: null });
    expect((await db.doc(`orgs/${org}/members/${made.memberId}`).get()).data()).toMatchObject({ enquiryId, fullName: 'Meera Pillai', homeBranchId: cen });
    expect((await followUps(enquiryId)).map((f) => f.get('status'))).toEqual(['CANCELLED']);
    expect(await refusal(convert(seniorC))).toMatchObject({ reason: 'MEMBER_LINKED' });
    const [entry] = await expectDetailsApart(org, 'enquiry.convert', 'enquiries.view');
    expect(entry).toMatchObject({ memberId: made.memberId, after: { status: 'JOINED' } });

    // A member made from an enquiry is unlinked there before they can be deleted.
    const del = await refusal(api('members-delete', { orgId: org, memberId: made.memberId, confirm: made.code, reason: 'Added by mistake' }, sa));
    expect(del.reason).toBe('RECORD_IN_USE');
    await api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'CONTACTED', member: null });
    expect((await db.doc(`orgs/${org}/members/${made.memberId}`).get()).get('enquiryId')).toBeUndefined();
    // Linked again (someone who joined another way).
    await api('enquiries-linkMember', { orgId: org, enquiryId, memberId: made.memberId }, librarian);
    expect((await enquiry(enquiryId)).status).toBe('JOINED');
  });

  it('two people converting it at once make one member', async () => {
    const { enquiryId } = await add(librarian);
    const both = await Promise.allSettled([librarian, seniorC].map((by) => api('enquiries-convert', { orgId: org, enquiryId, homeBranchId: cen, ...person }, by)));
    expect(both.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(1);
  });

  it('links a member who joined another way only with both rights, at both branches, and once', async () => {
    const { enquiryId } = await add(librarian);
    const link = (memberId: string, by: TestUser, requestId?: string) => api<{ enquiryId: string; memberId: string }>('enquiries-linkMember', { orgId: org, enquiryId, memberId }, by, requestId);
    const central = (await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, ...person })).memberId;
    const north = (await call<{ memberId: string }>(members.register, seniorN, { orgId: org, homeBranchId: nth, ...person, fullName: 'Nitin Bose', phone: '98765 60000', email: 'nitin@example.test' }))
      .memberId;
    // Another branch's enquiry; a member whose home branch the caller may not manage.
    expect(await failure(link(central, seniorN))).toBe('FORBIDDEN');
    expect(await failure(link(north, librarian))).toBe('FORBIDDEN');
    expect(await failure(link(central, finance))).toBe('FORBIDDEN');
    // A closed membership can't be linked.
    await db.doc(`orgs/${org}/members/${north}`).update({ status: 'CLOSED' });
    expect(await refusal(link(north, owner))).toEqual({ reason: 'ENQUIRY_CLOSED', message: "This membership is closed, so it can't be linked." });

    const requestId = randomUUID();
    const done = await link(central, librarian, requestId);
    expect(await link(central, librarian, requestId)).toEqual(done);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'JOINED', member: { id: central, name: 'Meera Pillai' } });
    expect((await db.doc(`orgs/${org}/members/${central}`).get()).get('enquiryId')).toBe(enquiryId);
    const [entry] = await expectDetailsApart(org, 'enquiry.linkMember', 'enquiries.view');
    expect(entry).toMatchObject({ entityId: enquiryId, memberId: central, before: { status: 'NEW' }, after: { status: 'JOINED', memberId: central } });
    expect(await auditEntries(org, 'enquiry.linkMember')).toHaveLength(1);
    // Linked already: this enquiry, or the member to another.
    expect(await refusal(link(central, librarian))).toMatchObject({ reason: 'MEMBER_LINKED' });
    const other = await add(librarian, { name: 'Meera again', allowDuplicate: true });
    expect(await refusal(api('enquiries-linkMember', { orgId: org, enquiryId: other.enquiryId, memberId: central }, librarian))).toEqual({
      reason: 'MEMBER_LINKED',
      message: 'Meera Pillai is already linked to another enquiry.',
    });

    // Unlinked once, however often it is sent; refused at another branch.
    expect(await failure(api('enquiries-unlinkMember', { orgId: org, enquiryId }, seniorN))).toBe('FORBIDDEN');
    const again = randomUUID();
    const off = await api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian, again);
    expect(await api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian, again)).toEqual(off);
    expect(await enquiry(enquiryId)).toMatchObject({ status: 'CONTACTED', member: null });
    const [unlinked] = await expectDetailsApart(org, 'enquiry.unlinkMember', 'enquiries.view');
    expect(unlinked).toMatchObject({ entityId: enquiryId, memberId: central, before: { status: 'JOINED', memberId: central }, after: { status: 'CONTACTED' } });
    expect(await auditEntries(org, 'enquiry.unlinkMember')).toHaveLength(1);
    expect(await refusal(api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian))).toEqual({ reason: 'ENQUIRY_CLOSED', message: 'No member is linked to this enquiry.' });
  });

  it('counts per source and per member of staff on the overview', async () => {
    const a = await add(librarian, { ownerUid: librarian.uid });
    await add(librarian, { phone: '98765 22222', name: 'Arjun Rao', ownerUid: librarian.uid });
    const c = await add(seniorC, { phone: '98765 33333', name: 'Zoya Khan', source: 'CALL' });
    await api('enquiries-convert', { orgId: org, enquiryId: a.enquiryId, homeBranchId: cen, ...person }, librarian);
    await api('enquiries-setStatus', { orgId: org, enquiryId: c.enquiryId, status: 'LOST', lostReason: 'DISTANCE' }, seniorC);
    // Given to someone else later: the figures follow the owner.
    await api('enquiries-update', { orgId: org, enquiryId: c.enquiryId, version: 2, source: 'CALL', name: 'Zoya Khan', phone: '98765 33333', ownerUid: seniorC.uid }, seniorC);
    type Overview = {
      total: { created: number; joined: number; lost: number; open: number };
      bySource: { source: string; created: number; joined: number; lost: number; rate: number | null }[];
      byOwner: { uid: string; assigned: number; joined: number; lost: number }[];
    };
    const o = await ask<Overview>('enquiries-overview', { branchId: cen, months: 1 }, seniorC);
    expect(o.total).toEqual({ created: 3, joined: 1, lost: 1, open: 1, rate: 33.3 });
    expect(o.bySource.find((s) => s.source === 'WALK_IN')).toMatchObject({ created: 2, joined: 1, lost: 0, rate: 50 });
    expect(o.bySource.find((s) => s.source === 'CALL')).toMatchObject({ created: 1, joined: 0, lost: 1 });
    expect(o.byOwner).toEqual([expect.objectContaining({ uid: librarian.uid, assigned: 2, joined: 1, lost: 0 }), expect.objectContaining({ uid: seniorC.uid, assigned: 1, joined: 0, lost: 1 })]);
    // Every branch (no branch named) needs access to all of them.
    expect(await failure(ask('enquiries-overview', {}, seniorC))).toBe('FORBIDDEN');
    expect((await ask<Overview>('enquiries-overview', {}, owner)).total.created).toBe(3);
  });

  it('every branch together counts the branches where the module is On, while it is tried at one', async () => {
    await add(librarian);
    await add(seniorN, { branchId: nth, phone: '98765 22222', name: 'Arjun Rao' });
    // Off for the organization (as on the live project), On at Central only.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { enquiries: 'OFF' } });
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { enquiries: 'ON' } });
    type Overview = { total: { created: number } };
    expect((await ask<Overview>('enquiries-overview', {}, owner)).total.created).toBe(1);
    expect((await ask<Overview>('enquiries-overview', { branchId: cen }, owner)).total.created).toBe(1);
    expect(await failure(ask('enquiries-overview', { branchId: nth }, owner))).toBe('MODULE_OFF');
  });
});

describe("the website's membership enquiries", () => {
  const submission = (id: string, over: Record<string, unknown> = {}) =>
    db.doc(`siteSubmissions/${id}`).set({
      form: 'MEMBERSHIP',
      name: 'Kavya Menon',
      phone: '98765 55555',
      email: 'kavya@example.test',
      message: 'For my two children',
      readers: 'Family',
      branchId: cen,
      branchName: 'Central',
      orgId: org,
      handled: false,
      createdAt: Timestamp.now(),
      ...over,
    });

  it('become enquiries from Submissions, once each; someone asking again gets a note on their open enquiry', async () => {
    await submission('web_1');
    expect(await failure(api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_1' }, seniorN))).toBe('FORBIDDEN');
    const made = await api<{ enquiryId: string; merged: boolean; already: boolean }>('enquiries-fromWebsite', { orgId: org, submissionId: 'web_1' }, librarian);
    expect(made).toMatchObject({ merged: false, already: false });
    expect(await enquiry(made.enquiryId)).toMatchObject({
      source: 'WEBSITE',
      interests: { children: true, adult: true },
      origin: { kind: 'WEBSITE', submissionId: 'web_1' },
      notes: 'For my two children',
    });
    expect((await db.doc('siteSubmissions/web_1').get()).data()).toMatchObject({ handled: true, enquiryId: made.enquiryId });
    expect(await api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_1' }, seniorC)).toEqual({ enquiryId: made.enquiryId, branchId: cen, merged: false, already: true, tell: null });
    await submission('web_2', { message: 'Any weekend hours?' });
    expect(await api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_2' }, librarian)).toMatchObject({ enquiryId: made.enquiryId, merged: true });
    expect((await enquiry(made.enquiryId)).notes).toContain('asked again (Website): Any weekend hours?');
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(1);
    // Only membership enquiries, and only this organization's.
    await submission('web_3', { form: 'JOB' });
    expect(await failure(api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_3' }, librarian))).toBe('NOT_FOUND');
  });

  it("join another branch's open enquiry with that number, and that branch is told", async () => {
    const north = await add(seniorN, { branchId: nth, name: 'Kavya Menon', phone: '98765 55555' });
    await submission('web_1');
    const made = await api<{ enquiryId: string; branchId: string; merged: boolean }>('enquiries-fromWebsite', { orgId: org, submissionId: 'web_1' }, librarian);
    expect(made).toMatchObject({ enquiryId: north.enquiryId, branchId: nth, merged: true });
    expect((await db.doc('siteSubmissions/web_1').get()).data()).toMatchObject({ handled: true, enquiryId: north.enquiryId, enquiryBranchId: nth });
    const told = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'enquiry.new').get()).docs.map((d) => d.get('title') as string);
    expect(await told(seniorN)).toEqual(['Kavya Menon asked again']);
    expect(await told(seniorC)).toEqual([]);

    // Coming in by itself: the same.
    await api('enquiries-saveBranchSettings', { orgId: org, branchId: cen, websiteAuto: true, reward: null }, owner);
    await submission('web_2', { name: 'Kavya M.', message: 'Weekend hours?' });
    await takeInSubmission('web_2');
    expect((await told(seniorN)).sort()).toEqual(['Kavya M. asked again', 'Kavya Menon asked again']);
    expect(await told(seniorC)).toEqual([]);
  });

  it("are made only where the module is On at the submission's own branch", async () => {
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { enquiries: 'OFF' } });
    await submission('web_1');
    expect(await refusal(api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_1' }, owner))).toMatchObject({
      reason: 'MODULE_OFF',
      message: expect.stringContaining('switched off at this branch'),
    });
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(0);
    expect((await db.doc('siteSubmissions/web_1').get()).get('handled')).toBe(false);
    // North's still can.
    await submission('web_2', { branchId: nth, phone: '98765 77777' });
    expect(await api('enquiries-fromWebsite', { orgId: org, submissionId: 'web_2' }, owner)).toMatchObject({ branchId: nth, merged: false });
  });

  it('come in by themselves where the branch says so, once, telling those who follow them up', async () => {
    await submission('web_1');
    await takeInSubmission('web_1');
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(0);
    expect(await failure(api('enquiries-saveBranchSettings', { orgId: org, branchId: cen, websiteAuto: true, reward: null }, seniorC))).toBe('FORBIDDEN');
    await api('enquiries-saveBranchSettings', { orgId: org, branchId: cen, websiteAuto: true, reward: null }, owner);
    await submission('web_2', { phone: '98765 66666' });
    await Promise.all([takeInSubmission('web_2'), takeInSubmission('web_2')]);
    const all = await db.collection(`orgs/${org}/enquiries`).get();
    expect(all.docs.map((d) => d.get('origin'))).toEqual([{ kind: 'WEBSITE', submissionId: 'web_2' }]);
    expect((await db.collection(`users/${librarian.uid}/notifications`).where('kind', '==', 'enquiry.new').get()).size).toBe(1);
    // North keeps the organization's setting (off).
    await submission('web_3', { phone: '98765 77777', branchId: nth });
    await takeInSubmission('web_3');
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(1);
  });
});

describe('refer a friend', () => {
  let referrerId: string;
  const IP = '198.51.100.7';
  const refer = async (method: 'GET' | 'POST', data: Record<string, unknown>, ip = IP) => {
    const { r, res } = reply();
    await handleReferPublic(
      { method, path: '/api/refer', url: '/api/refer', query: method === 'GET' ? data : {}, body: method === 'POST' ? data : undefined, headers: { 'x-forwarded-for': ip }, ip } as never,
      res as never,
    );
    return r;
  };

  beforeEach(async () => {
    await awayFromTheHour();
    referrerId = (
      await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 00001', email: 'asha@example.test' })
    ).memberId;
    await db.doc(`orgs/${org}/members/${referrerId}`).update({ accountHolderUid: reader.uid });
  });

  it("gives a member their link; a friend's details make an enquiry that records who referred them", async () => {
    const mine = () => ask<{ code: string; reward: unknown; friends: number }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    expect(await failure(ask('me-referral', { branchId: cen, memberId: referrerId }, stranger))).toBe('FORBIDDEN');
    expect(await failure(ask('me-referral', { branchId: nth, memberId: referrerId }, reader))).toBe('INVALID_INPUT');
    const first = await mine();
    expect(first.code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(await mine()).toMatchObject({ code: first.code, reward: null, friends: 0 });
    expect((await db.doc(`referralCodes/${first.code}`).get()).data()).toMatchObject({ orgId: org, memberId: referrerId });

    const page = await refer('GET', { c: first.code });
    expect(page.code).toBe(200);
    expect(page.body).toMatchObject({ ok: true, referrer: { firstName: 'Asha' }, branchId: cen, branches: [{ id: cen }, { id: nth }] });
    expect(JSON.stringify(page.body)).not.toContain('Rao');
    expect((await refer('GET', { c: 'NOPE2345' })).code).toBe(404);

    // A robot fills in the hidden field: thanked, nothing kept.
    expect((await refer('POST', { c: first.code, name: 'Robo', phone: '98765 99999', branchId: cen, website: 'spam' })).code).toBe(200);
    expect((await refer('POST', { c: first.code, name: 'Asha again', phone: '98765 00001', branchId: cen })).code).toBe(400);
    const sent = await refer('POST', { c: first.code, name: 'Rohan Das', phone: '98765 12345', email: 'rohan@example.test', branchId: nth, children: true });
    expect(sent).toMatchObject({ code: 200, body: { ok: true } });
    const all = await db.collection(`orgs/${org}/enquiries`).get();
    expect(all.docs.map((d) => d.data())).toEqual([
      expect.objectContaining({
        source: 'REFERRAL',
        branchId: nth,
        name: 'Rohan Das',
        referrer: { memberId: referrerId, name: 'Asha Rao', code: expect.any(String), branchId: cen },
        origin: { kind: 'REFERRAL_LINK', code: first.code },
      }),
    ]);
    expect((await db.collection(`users/${seniorN.uid}/notifications`).where('kind', '==', 'enquiry.new').get()).size).toBe(1);
    expect((await mine()).friends).toBe(1);
    // A member who referred a friend is kept.
    const code = (await db.doc(`orgs/${org}/members/${referrerId}`).get()).get('code') as string;
    expect(await refusal(api('members-delete', { orgId: org, memberId: referrerId, confirm: code, reason: 'Added by mistake' }, sa))).toMatchObject({
      reason: 'RECORD_IN_USE',
      message: expect.stringContaining('referred a friend'),
    });
  });

  it('is limited per visitor each hour', async () => {
    const { code } = await ask<{ code: string }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    for (let i = 0; i < REFER_LIMITS.perVisitor; i++) await refer('POST', { c: code, name: `Friend ${i}`, phone: `98765 2${String(i).padStart(4, '0')}`, branchId: cen }, '203.0.113.50');
    expect((await refer('POST', { c: code, name: 'One more', phone: '98765 39999', branchId: cen }, '203.0.113.50')).code).toBe(429);
  });

  it("rewards the referrer once, at the friend's first payment, on their next plan", async () => {
    await api('enquiries-saveSettings', { orgId: org, websiteAuto: false, reward: { kind: 'DISCOUNT', amountMinor: 5000 } }, owner);
    expect(await failure(api('enquiries-saveSettings', { orgId: org, websiteAuto: false, reward: { kind: 'NONE' } }, seniorC))).toBe('FORBIDDEN');
    const { code, reward } = await ask<{ code: string; reward: unknown }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    expect(reward).toEqual({ kind: 'DISCOUNT', amountMinor: 5000 });
    await refer('POST', { c: code, name: 'Rohan Das', phone: '98765 12345', branchId: cen });
    const enquiryId = (await db.collection(`orgs/${org}/enquiries`).get()).docs[0].id;
    const friend = await api<{ memberId: string }>('enquiries-convert', { orgId: org, enquiryId, homeBranchId: cen, fullName: 'Rohan Das', dob: '1992-02-02', phone: '98765 12345' }, librarian);
    expect((await db.doc(`orgs/${org}/members/${friend.memberId}`).get()).get('referral')).toMatchObject({
      referrerMemberId: referrerId,
      reward: { kind: 'DISCOUNT', amountMinor: 5000 },
      grantedAt: null,
    });

    // A term ending soon, so the next plan may be bought now (renewals open near the end).
    const endingSoon = async (memberId: string) => {
      const active = (await db.doc(`orgs/${org}/members/${memberId}`).get()).get('activeSubscriptionId') as string;
      await db.doc(`orgs/${org}/subscriptions/${active}`).update({ endAt: Timestamp.fromMillis(Date.now() + 5 * 86_400_000) });
    };
    const pay = async (memberId: string) => {
      const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId, planId });
      await call(subs.recordOfflinePayment, librarian, { orgId: org, subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: s.amountDue.totalMinor });
      return s;
    };
    await pay(friend.memberId);
    const rewards = () => db.collection(`orgs/${org}/referralRewards`).get();
    expect((await rewards()).docs.map((d) => d.data())).toEqual([
      expect.objectContaining({ referrerMemberId: referrerId, friendMemberId: friend.memberId, status: 'AVAILABLE', terms: { kind: 'DISCOUNT', amountMinor: 5000 } }),
    ]);
    // A second payment gives nothing more.
    await endingSoon(friend.memberId);
    await pay(friend.memberId);
    expect((await rewards()).size).toBe(1);

    const theirs = await pay(referrerId);
    // ₹300 plan less ₹50, and the deposit.
    expect(theirs.amountDue.totalMinor).toBe(25000 + 100000);
    expect((await rewards()).docs[0].data()).toMatchObject({ status: 'USED', subscriptionId: theirs.subscriptionId });
    expect((await db.doc(`orgs/${org}/subscriptions/${theirs.subscriptionId}`).get()).get('planSnapshot.referralDiscountMinor')).toBe(5000);
    // Used once: the plan after is full price.
    await endingSoon(referrerId);
    const next = await call<{ amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId: referrerId, planId });
    expect(next.amountDue.totalMinor).toBe(30000);
  });

  /** A reward waiting for the referrer, as billing makes it at a friend's first payment. */
  const seedReward = (friendId: string, terms: Record<string, unknown>) =>
    db.doc(`orgs/${org}/referralRewards/${friendId}`).set({
      referrerMemberId: referrerId,
      branchId: cen,
      friendMemberId: friendId,
      friendName: 'Rohan Das',
      friendCode: 'MEM-9',
      enquiryId: 'enq_x',
      terms,
      status: 'AVAILABLE',
      paymentId: 'pay_x',
      subscriptionId: null,
      grantedAt: Timestamp.now(),
      usedAt: null,
    });

  it('a plan sold and paid at the counter takes the reward off: the sale dialog is told how much, and only that total is taken', async () => {
    await seedReward('friend_a', { kind: 'DISCOUNT', amountMinor: 5000 });
    await seedReward('friend_b', { kind: 'DAYS', days: 10 });
    const rewards = (by: TestUser) => ask<{ count: number; discountMinor: number; bonusDays: number }>('subscriptions-rewards', { memberId: referrerId }, by);
    expect(await rewards(librarian)).toEqual({ count: 2, discountMinor: 5000, bonusDays: 10 });
    expect(await failure(rewards(seniorN))).toBe('FORBIDDEN');
    expect(await failure(rewards(stranger))).toBe('FORBIDDEN');
    expect(await failure(rewards(reader))).toBe('FORBIDDEN');

    const sale = (amountMinor: number) =>
      call<{ subscriptionId: string; startAt: string; endAt: string }>(subs.create, librarian, { orgId: org, memberId: referrerId, planId, payment: { method: 'OFFLINE_CASH', amountMinor } });
    // The plan's own price is refused in plain words: ₹300 less ₹50, and the ₹1,000 deposit.
    expect(await refusal(sale(30000 + 100000))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('The amount must be exactly ₹1250.00.') });
    expect((await db.collection(`orgs/${org}/subscriptions`).get()).size).toBe(0);
    const paid = await sale(25000 + 100000);
    const sub = (await db.doc(`orgs/${org}/subscriptions/${paid.subscriptionId}`).get()).data()!;
    expect(sub).toMatchObject({
      status: 'ACTIVE',
      amountDue: { subscriptionMinor: 25000, depositMinor: 100000, totalMinor: 125000 },
      planSnapshot: { priceMinor: 25000, referralDiscountMinor: 5000 },
    });
    // A month, and the ten extra days.
    expect(Date.parse(paid.endAt)).toBe(addMonths(new Date(paid.startAt), 1).getTime() + 10 * 86_400_000);
    const used = await db.collection(`orgs/${org}/referralRewards`).get();
    expect(used.docs.map((d) => d.data())).toEqual([
      expect.objectContaining({ status: 'USED', subscriptionId: paid.subscriptionId }),
      expect.objectContaining({ status: 'USED', subscriptionId: paid.subscriptionId }),
    ]);
    expect(await rewards(librarian)).toEqual({ count: 0, discountMinor: 0, bonusDays: 0 });
  });

  it("gives extra days at the end of the referrer's next term, and keeps the friend linked once it is given", async () => {
    await api('enquiries-saveSettings', { orgId: org, websiteAuto: false, reward: { kind: 'DAYS', days: 30 } }, owner);
    const { code } = await ask<{ code: string }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    await refer('POST', { c: code, name: 'Rohan Das', phone: '98765 12345', branchId: cen });
    const enquiryId = (await db.collection(`orgs/${org}/enquiries`).get()).docs[0].id;
    const friend = await api<{ memberId: string }>('enquiries-convert', { orgId: org, enquiryId, homeBranchId: cen, fullName: 'Rohan Das', dob: '1992-02-02', phone: '98765 12345' }, librarian);
    const pay = async (memberId: string) => {
      const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId, planId });
      return call<{ startAt: string; endAt: string }>(subs.recordOfflinePayment, librarian, {
        orgId: org,
        subscriptionId: s.subscriptionId,
        method: 'OFFLINE_CASH',
        amountMinor: s.amountDue.totalMinor,
      });
    };
    // Before the friend pays, a mistaken link can still be undone (and linked again).
    await api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian);
    expect((await db.doc(`orgs/${org}/members/${friend.memberId}`).get()).get('referral')).toBeUndefined();
    await api('enquiries-linkMember', { orgId: org, enquiryId, memberId: friend.memberId }, librarian);
    expect((await db.doc(`orgs/${org}/members/${friend.memberId}`).get()).get('referral')).toMatchObject({ referrerMemberId: referrerId, reward: { kind: 'DAYS', days: 30 } });
    await pay(friend.memberId);
    // Given: the link stays.
    expect(await refusal(api('enquiries-unlinkMember', { orgId: org, enquiryId }, librarian))).toEqual({
      reason: 'REWARD_GIVEN',
      message: "The referrer's reward was already given for this member's payment, so the link stays.",
    });
    expect((await enquiry(enquiryId)).status).toBe('JOINED');

    const theirs = await pay(referrerId);
    const end = addMonths(new Date(theirs.startAt), 1).getTime() + 30 * 86_400_000;
    expect(Date.parse(theirs.endAt)).toBe(end);
    const m = (await db.doc(`orgs/${org}/members/${referrerId}`).get()).data()!;
    expect([(m.subscriptionEndsAt as Timestamp).toMillis(), (m.renewalDueAt as Timestamp).toMillis()]).toEqual([end, end]);
  });

  it("promises the reward of the referrer's own branch, whichever branch the friend chooses", async () => {
    await api('enquiries-saveBranchSettings', { orgId: org, branchId: cen, websiteAuto: false, reward: { kind: 'DISCOUNT', amountMinor: 7000 } }, owner);
    await api('enquiries-saveBranchSettings', { orgId: org, branchId: nth, websiteAuto: false, reward: { kind: 'DAYS', days: 10 } }, owner);
    const { code, reward } = await ask<{ code: string; reward: unknown }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    expect(reward).toEqual({ kind: 'DISCOUNT', amountMinor: 7000 });
    await refer('POST', { c: code, name: 'Rohan Das', phone: '98765 12345', branchId: nth });
    const enquiryId = (await db.collection(`orgs/${org}/enquiries`).get()).docs[0].id;
    const friend = await api<{ memberId: string }>('enquiries-convert', { orgId: org, enquiryId, homeBranchId: nth, fullName: 'Rohan Das', dob: '1992-02-02', phone: '98765 12345' }, seniorN);
    expect((await db.doc(`orgs/${org}/members/${friend.memberId}`).get()).get('referral')).toMatchObject({ referrerBranchId: cen, reward: { kind: 'DISCOUNT', amountMinor: 7000 } });
  });

  it('links someone who had paid before to their referrer, with no reward', async () => {
    await api('enquiries-saveSettings', { orgId: org, websiteAuto: false, reward: { kind: 'DISCOUNT', amountMinor: 5000 } }, owner);
    const { code } = await ask<{ code: string }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    const earlier = (await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, fullName: 'Rohan Das', dob: '1992-02-02', phone: '98765 12345' })).memberId;
    const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId: earlier, planId });
    await call(subs.recordOfflinePayment, librarian, { orgId: org, subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: s.amountDue.totalMinor });
    // Already a member: the page makes nothing, so staff add the enquiry and link them.
    await refer('POST', { c: code, name: 'Rohan Das', phone: '98765 12345', branchId: cen });
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(0);
    const { enquiryId } = await add(librarian, {
      source: 'REFERRAL',
      name: 'Rohan Das',
      phone: '98765 12345',
      referrerCode: (await db.doc(`orgs/${org}/members/${referrerId}`).get()).get('code'),
      allowDuplicate: true,
    });
    await api('enquiries-linkMember', { orgId: org, enquiryId, memberId: earlier }, librarian);
    expect((await db.doc(`orgs/${org}/members/${earlier}`).get()).get('referral')).toMatchObject({ referrerMemberId: referrerId, enquiryId, reward: null });
    const [entry] = (await auditEntries(org, 'enquiry.linkMember')) as { after?: Record<string, unknown> }[];
    expect(entry.after).toMatchObject({ referrer: referrerId, reward: null });
  });

  it('joins a friend to their open enquiry at another branch, and tells that branch', async () => {
    const north = await add(seniorN, { branchId: nth, name: 'Rohan Das', phone: '98765 12345' });
    const { code } = await ask<{ code: string }>('me-referral', { branchId: cen, memberId: referrerId }, reader);
    expect((await refer('POST', { c: code, name: 'Rohan D.', phone: '98765 12345', branchId: cen })).code).toBe(200);
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(1);
    expect(await enquiry(north.enquiryId)).toMatchObject({ referrer: { memberId: referrerId } });
    const told = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'enquiry.new').get()).size;
    expect([await told(seniorN), await told(seniorC)]).toEqual([1, 0]);
  });

  it('is limited per visitor each hour when opened, before anything is read', async () => {
    const ip = '203.0.113.77';
    for (let i = 0; i < REFER_LIMITS.showPerVisitor; i++) expect((await refer('GET', { c: 'NOPE2345' }, ip)).code).toBe(404);
    expect(await refer('GET', { c: 'NOPE2345' }, ip)).toMatchObject({ code: 429, body: { ok: false } });
    // Someone else is not held up.
    expect((await refer('GET', { c: 'NOPE2345' }, '203.0.113.78')).code).toBe(404);
  }, 60_000);
});

describe('Facebook and Instagram lead ads', () => {
  const PAGE = '555000111';
  const FORM = '777000111';
  const SECRET = 'app-secret-123';
  const TOKEN = 'page-token-456';
  const LEAD = '12345678901234567';
  let graphCalls: string[];

  const connect = (by: TestUser, over: Record<string, unknown> = {}) =>
    api(
      'enquiries-metaSave',
      {
        orgId: org,
        enabled: true,
        pageId: PAGE,
        pageName: 'Stories',
        defaultBranchId: cen,
        forms: [{ formId: FORM, branchId: nth, name: 'North form' }],
        pageToken: TOKEN,
        appSecret: SECRET,
        verifyToken: 'verify-me',
        ...over,
      },
      by,
    );
  const hook = async (method: 'GET' | 'POST', body: string, query: Record<string, string> = {}, secret = SECRET) => {
    const { r, res } = reply();
    const raw = Buffer.from(body);
    const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
    await handleMetaLeadsWebhook({ method, query: { o: org, ...query }, headers: { 'x-hub-signature-256': signature }, rawBody: raw } as never, res as never);
    return r;
  };
  // Meta sends the ids as numbers, longer than JavaScript keeps exactly.
  const leadBody = (lead = LEAD, form = FORM) =>
    `{"object":"page","entry":[{"id":"${PAGE}","changes":[{"field":"leadgen","value":{"leadgen_id":${lead},"page_id":${PAGE},"form_id":${form},"created_time":1700000000}}]}]}`;
  const answers = (platform = 'ig') => ({
    created_time: '2026-12-18T10:00:00+0000',
    platform,
    field_data: [
      { name: 'full_name', values: ['Nisha Verma'] },
      { name: 'phone_number', values: ['+91 98765 88888'] },
      { name: 'email', values: ['nisha@example.test'] },
      { name: 'which_age_group', values: ['6-9 years'] },
    ],
  });
  const graphAnswers = (status = 200, body: unknown = answers()) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      graphCalls.push(url);
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    });
  };

  beforeEach(() => {
    graphCalls = [];
  });

  it('is connected by a Super Admin only, with its keys sealed and never shown again', async () => {
    expect(await failure(connect(owner))).toBe('FORBIDDEN');
    expect(await refusal(connect(sa, { pageToken: '' }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('page access token') });
    await connect(sa);
    const keys = await db.doc(`orgs/${org}/private/metaLeads`).get();
    expect([isSealed(keys.get('pageToken')), isSealed(keys.get('appSecret')), isSealed(keys.get('verifyToken'))]).toEqual([true, true, true]);
    const shown = await ask<Record<string, unknown>>('enquiries-metaSettings', {}, sa);
    expect(shown).toMatchObject({ enabled: true, pageId: PAGE, keys: { pageToken: { saved: true }, appSecret: { saved: true }, verifyToken: { saved: true } } });
    expect(JSON.stringify(shown)).not.toMatch(/page-token|app-secret|verify-me/);
    expect(JSON.stringify(await auditEntries(org, 'config.metaLeads'))).not.toMatch(/page-token|app-secret|verify-me/);
    // Blank keys keep the saved ones.
    await connect(sa, { pageToken: '', appSecret: '', verifyToken: '' });
    expect((await ask<{ keys: { pageToken: { saved: boolean } } }>('enquiries-metaSettings', {}, sa)).keys.pageToken.saved).toBe(true);
  });

  it("answers Meta's check of the URL only with the verify token", async () => {
    expect((await hook('GET', '', { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': 'abc' })).code).toBe(404);
    await connect(sa);
    expect(await hook('GET', '', { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'abc' })).toMatchObject({ code: 403 });
    expect(await hook('GET', '', { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': 'abc' })).toMatchObject({ code: 200, body: 'abc' });
  });

  it('refuses a call not signed with the app secret, and keeps nothing', async () => {
    await connect(sa);
    graphAnswers();
    expect((await hook('POST', leadBody(), {}, 'someone-else')).code).toBe(401);
    expect((await db.collection(`orgs/${org}/metaLeads`).get()).size).toBe(0);
    expect(graphCalls).toEqual([]);
  });

  it("makes an enquiry at the form's branch after the lead is noted; a second delivery does nothing", async () => {
    await connect(sa);
    graphAnswers();
    expect((await hook('POST', leadBody())).code).toBe(200);
    expect(graphCalls).toHaveLength(1);
    const url = new URL(graphCalls[0]);
    expect(url.pathname).toBe(`/v23.0/${LEAD}`);
    expect(url.searchParams.get('appsecret_proof')).toBe(createHmac('sha256', SECRET).update(TOKEN).digest('hex'));
    const lead = await db.doc(`orgs/${org}/metaLeads/${LEAD}`).get();
    expect(lead.data()).toMatchObject({ status: 'DONE', formId: FORM, branchId: nth });
    const e = await enquiry(lead.get('enquiryId') as string);
    expect(e).toMatchObject({
      source: 'INSTAGRAM',
      branchId: nth,
      name: 'Nisha Verma',
      phone: '+919876588888',
      email: 'nisha@example.test',
      origin: { kind: 'META', leadId: LEAD, formId: FORM, platform: 'ig' },
    });
    expect(e.notes).toContain('which age group: 6-9 years');
    expect((await db.collection(`users/${seniorN.uid}/notifications`).where('kind', '==', 'enquiry.new').get()).size).toBe(1);

    // Meta delivers it again, twice at once: nothing more.
    await Promise.all([hook('POST', leadBody()), hook('POST', leadBody())]);
    expect(graphCalls).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/enquiries`).get()).size).toBe(1);
    // A lead for another page is not this organization's; a form not mapped goes to the default branch.
    await hook('POST', leadBody('22222222222222222').replaceAll(PAGE, '999'));
    expect((await db.collection(`orgs/${org}/metaLeads`).get()).size).toBe(1);
    graphAnswers(200, answers('fb'));
    await hook('POST', leadBody('33333333333333333', '888'));
    expect((await db.doc(`orgs/${org}/metaLeads/33333333333333333`).get()).data()).toMatchObject({ status: 'DONE', branchId: cen });
  });

  it('tries a lead Facebook would not give again later, and after its tries waits for a Super Admin', async () => {
    await connect(sa);
    graphAnswers(500, { error: { message: 'Temporarily unavailable' } });
    expect((await hook('POST', leadBody())).code).toBe(200);
    const ref = db.doc(`orgs/${org}/metaLeads/${LEAD}`);
    expect((await ref.get()).data()).toMatchObject({ status: 'RECEIVED', tries: 1, error: 'Temporarily unavailable' });
    // Not due yet: the job leaves it.
    expect(await retryDueLeads(org)).toBe(0);
    for (let i = 1; i < MAX_TRIES; i++) {
      await ref.update({ nextTryAt: Timestamp.fromMillis(Date.now() - 1000) });
      await retryDueLeads(org);
    }
    expect((await ref.get()).data()).toMatchObject({ status: 'FAILED', tries: MAX_TRIES });
    expect(await failure(api('enquiries-metaRetry', { orgId: org, leadId: LEAD }, owner))).toBe('FORBIDDEN');
    graphAnswers();
    await api('enquiries-metaRetry', { orgId: org, leadId: LEAD }, sa);
    expect((await ref.get()).get('status')).toBe('DONE');
    expect(await failure(api('enquiries-metaRetry', { orgId: org, leadId: LEAD }, sa))).toBe('INVALID_TRANSITION');
    expect((await auditEntries(org, 'config.metaLeadRetry')).length).toBe(1);
  });
});
