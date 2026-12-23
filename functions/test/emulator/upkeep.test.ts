import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { remindOverdue } from '../../src/upkeep/reminders.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Upkeep tasks (docs/BRANCH_OPS.md §1): reported by anyone at a branch with a photo, given by its managers to a member
 * of staff or an outside handyman with a due date, marked done with a photo, signed off or reopened by the person who
 * reported it or a manager (never by the person who did the work), what it cost, and the overdue reminder. Who may,
 * who may not, another branch, refusals in plain words, replays, wrong states, the audit entries and two people at
 * once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const TOMORROW = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const YESTERDAY = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const photo = { fileName: 'leak.png', content: PNG };
const PDF = Buffer.from('%PDF-1.4\n% not a photo\n').toString('base64');

interface Reported {
  taskId: string;
  number: string;
  status: string;
}
const report = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Reported>('upkeep-report', { branchId: cen, title: 'Leaking tap in the washroom', where: 'Staff washroom', urgency: 'HIGH', photo, ...over }, by, requestId);
const assign = (taskId: string, to: Record<string, unknown>, by: TestUser = seniorC, over: Record<string, unknown> = {}) => api('upkeep-assign', { taskId, to, dueOn: TOMORROW, ...over }, by);
const toWorker = () => ({ kind: 'STAFF', uid: worker.uid });
const done = (taskId: string, by: TestUser, over: Record<string, unknown> = {}) => api('upkeep-markDone', { taskId, note: 'Washer replaced', photo, ...over }, by);
const task = async (id: string) => (await db.doc(`orgs/${org}/upkeepTasks/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, worker, stranger] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'worker', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
});

describe('reporting a problem', () => {
  it('is for anyone at the branch, numbered per branch, with the photo kept privately; its managers are told', async () => {
    const requestId = randomUUID();
    const first = await report(librarian, {}, requestId);
    expect(await report(librarian, {}, requestId)).toEqual(first);
    expect(first).toMatchObject({ number: 'UP-CEN-00001', status: 'REPORTED' });
    expect((await db.collection(`orgs/${org}/upkeepTasks`).get()).size).toBe(1);
    const t = await task(first.taskId);
    expect(t).toMatchObject({ branchId: cen, urgency: 'HIGH', reportedBy: { uid: librarian.uid }, assignee: null, photoCount: 1 });
    const photos = await db.collection(`orgs/${org}/upkeepTasks/${first.taskId}/photos`).get();
    expect(photos.size).toBe(1);
    const p = photos.docs[0];
    expect(p.get('path')).toBe(`upkeep/${org}/${first.taskId}/${p.id}.png`);
    expect(
      (
        await bucket()
          .file(p.get('path') as string)
          .exists()
      )[0],
    ).toBe(true);
    expect(await ask('upkeep-photo', { taskId: first.taskId, photoId: p.id }, seniorC)).toEqual({ fileName: 'leak.png', contentType: 'image/png', content: PNG });
    // Those who run the branch's upkeep hear of it; another branch's don't.
    expect(await notices(seniorC, 'upkeep.reported')).toHaveLength(1);
    expect(await notices(owner, 'upkeep.reported')).toHaveLength(1);
    expect(await notices(seniorN, 'upkeep.reported')).toHaveLength(0);
    expect(await notices(librarian, 'upkeep.reported')).toHaveLength(0);
    // Numbers go on per branch.
    expect((await report(seniorN, { branchId: nth, photo: null })).number).toBe('UP-NTH-00001');
    expect((await report(worker, { photo: null })).number).toBe('UP-CEN-00002');

    const entries = await expectDetailsApart(org, 'upkeep.report', 'upkeep.manage');
    expect(entries.find((e) => e.entityId === first.taskId)).toMatchObject({ entityType: 'upkeepTask', after: { title: 'Leaking tap in the washroom', photo: true } });
  });

  it('is refused to people of another branch and to strangers, and a PDF is not a photo', async () => {
    expect(await failure(report(seniorN))).toBe('FORBIDDEN');
    expect(await failure(report(stranger))).toBe('FORBIDDEN');
    const pdf = await refusal(report(librarian, { photo: { fileName: 'leak.pdf', content: PDF } }));
    expect(pdf).toEqual({ reason: 'INVALID_INPUT', message: 'Upload a photo (JPEG or PNG).' });
    expect((await db.collection(`orgs/${org}/upkeepTasks`).get()).size).toBe(0);
    expect((await bucket().getFiles({ prefix: `upkeep/${org}/` }))[0]).toHaveLength(0);
  });
});

describe('giving a task to someone and getting it done', () => {
  it('goes to a member of staff with a due date, who marks it done with a photo; the reporter signs it off', async () => {
    const { taskId } = await report(librarian, { photo: null });
    // Only the branch's managers give tasks out, and only to someone who works there.
    expect(await failure(assign(taskId, toWorker(), librarian))).toBe('FORBIDDEN');
    expect(await failure(assign(taskId, toWorker(), seniorN))).toBe('FORBIDDEN');
    expect(await refusal(assign(taskId, { kind: 'STAFF', uid: seniorN.uid }))).toEqual({ reason: 'INVALID_INPUT', message: 'Choose someone who works at this branch.' });
    expect(await refusal(assign(taskId, toWorker(), seniorC, { dueOn: YESTERDAY }))).toEqual({ reason: 'INVALID_INPUT', message: "The due date can't be in the past." });
    const staffList = await ask<{ staff: { uid: string }[] }>('upkeep-staff', { branchId: cen }, seniorC);
    expect(staffList.staff.map((s) => s.uid)).toEqual(expect.arrayContaining([worker.uid, librarian.uid, seniorC.uid, owner.uid]));
    expect(staffList.staff.map((s) => s.uid)).not.toContain(seniorN.uid);
    expect(await failure(ask('upkeep-staff', { branchId: cen }, librarian))).toBe('FORBIDDEN');

    await assign(taskId, toWorker());
    expect(await task(taskId)).toMatchObject({ status: 'ASSIGNED', assigneeUid: worker.uid, dueOn: TOMORROW, assignedBy: { uid: seniorC.uid } });
    expect(await notices(worker, 'upkeep.assigned')).toHaveLength(1);

    // The person given it marks it done, and only with a photo of the work.
    const noPhoto = await refusal(done(taskId, worker, { photo: null }));
    expect(noPhoto).toEqual({ reason: 'PHOTO_NEEDED', message: 'Add a photo of the finished work before marking it done.' });
    expect(await refusal(done(taskId, librarian))).toEqual({ reason: 'NOT_ASSIGNEE', message: 'This task was given to someone else. Only they, or a manager of the branch, can mark it done.' });
    expect(await failure(done(taskId, worker, { costMinor: 50000 }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const first = await api('upkeep-markDone', { taskId, note: 'Washer replaced', photo }, worker, requestId);
    expect(await api('upkeep-markDone', { taskId, note: 'Washer replaced', photo }, worker, requestId)).toEqual(first);
    expect(await task(taskId)).toMatchObject({ status: 'DONE', done: { by: { uid: worker.uid }, note: 'Washer replaced' }, photoCount: 1 });
    expect(await notices(librarian, 'upkeep.done')).toHaveLength(1);
    expect(await notices(seniorC, 'upkeep.done')).toHaveLength(1);
    expect(await notices(worker, 'upkeep.done')).toHaveLength(0);
    // Once done it is not done again.
    expect(await failure(done(taskId, worker))).toBe('NOT_OPEN');

    // The person who did it doesn't sign it off; the person who reported it does.
    expect(await failure(api('upkeep-signOff', { taskId }, worker))).toBe('FORBIDDEN');
    await api('upkeep-signOff', { taskId, note: 'Checked, no more drip' }, librarian);
    expect(await task(taskId)).toMatchObject({ status: 'CLOSED', signedOff: { by: { uid: librarian.uid } } });
    expect(await failure(api('upkeep-signOff', { taskId }, librarian))).toBe('NOT_PENDING');
    expect(await failure(api('upkeep-reopen', { taskId, reason: 'Dripping again' }, librarian))).toBe('NOT_PENDING');

    await expectDetailsApart(org, 'upkeep.assign', 'upkeep.manage');
    const [doneEntry] = await expectDetailsApart(org, 'upkeep.done', 'upkeep.manage');
    expect(doneEntry).toMatchObject({ before: { status: 'ASSIGNED' }, after: { status: 'DONE', note: 'Washer replaced' } });
    await expectDetailsApart(org, 'upkeep.signOff', 'upkeep.manage');
  });

  it('is reopened with a reason back to the person given it; a manager never signs off their own work', async () => {
    const { taskId } = await report(librarian, { photo: null });
    await assign(taskId, toWorker());
    await done(taskId, worker);
    expect(await failure(api('upkeep-reopen', { taskId, reason: 'x' }, librarian))).toBe('INVALID_INPUT');
    await api('upkeep-reopen', { taskId, reason: 'Still dripping at night' }, librarian);
    expect(await task(taskId)).toMatchObject({ status: 'ASSIGNED', done: null, reopened: 1 });
    expect(await notices(worker, 'upkeep.reopened')).toHaveLength(1);
    const [entry] = await expectDetailsApart(org, 'upkeep.reopen', 'upkeep.manage');
    expect(entry).toMatchObject({ reason: 'Still dripping at night', after: { status: 'ASSIGNED' } });

    // A manager who took a task on themself marks it done, and someone else signs it off.
    const own = await report(seniorC, { photo: null });
    await assign(own.taskId, { kind: 'STAFF', uid: seniorC.uid });
    await done(own.taskId, seniorC);
    expect(await refusal(api('upkeep-signOff', { taskId: own.taskId }, seniorC))).toEqual({
      reason: 'OWN_WORK',
      message: 'You marked this work done yourself, so someone else signs it off: the person who reported it or a manager.',
    });
    await api('upkeep-signOff', { taskId: own.taskId }, owner);
    expect((await task(own.taskId)).status).toBe('CLOSED');

    // Review 2026-12-20: a manager who marks a member of staff's task done for them doesn't sign it off alone either.
    const forWorker = await report(seniorC, { photo: null });
    await assign(forWorker.taskId, toWorker());
    await done(forWorker.taskId, seniorC);
    expect((await ask<{ can: { signOff: boolean; reopen: boolean } }>('upkeep-get', { taskId: forWorker.taskId }, seniorC)).can).toMatchObject({ signOff: false, reopen: true });
    expect(await failure(api('upkeep-signOff', { taskId: forWorker.taskId }, seniorC))).toBe('OWN_WORK');
    expect((await ask<{ can: { signOff: boolean } }>('upkeep-get', { taskId: forWorker.taskId }, owner)).can.signOff).toBe(true);
    await api('upkeep-signOff', { taskId: forWorker.taskId }, owner);
    expect((await task(forWorker.taskId)).status).toBe('CLOSED');
  });

  // Review 2026-12-20: the photo of the work done always has room, however many photos of the problem were added.
  it('is marked done with its photo even when the photos of the problem reached the most a task keeps', async () => {
    const { taskId } = await report(librarian);
    await assign(taskId, toWorker());
    for (let n = 1; n < 12; n++) await api('upkeep-addPhoto', { taskId, photo }, librarian);
    expect((await task(taskId)).photoCount).toBe(12);
    expect(await refusal(api('upkeep-addPhoto', { taskId, photo }, worker))).toEqual({ reason: 'INVALID_INPUT', message: 'A task keeps at most 12 photos.' });
    await done(taskId, worker);
    expect(await task(taskId)).toMatchObject({ status: 'DONE', photoCount: 13 });
    const photos = await db.collection(`orgs/${org}/upkeepTasks/${taskId}/photos`).where('stage', '==', 'DONE').get();
    expect(photos.size).toBe(1);
  });

  // Review 2026-12-20: a task goes only to someone who could open it and mark it done.
  it('is given only to staff who can work on upkeep tasks at the branch', async () => {
    const editor = await createUser('editor@stories.test');
    await give(editor, ['WEBSITE_EDITOR'], ['*']);
    const { taskId } = await report(librarian, { photo: null });
    expect(await refusal(assign(taskId, { kind: 'STAFF', uid: editor.uid }))).toEqual({
      reason: 'INVALID_INPUT',
      message: "That person can't see upkeep tasks. Choose someone who reports problems at this branch.",
    });
    expect(await notices(editor, 'upkeep.assigned')).toHaveLength(0);
    const staffList = await ask<{ staff: { uid: string }[] }>('upkeep-staff', { branchId: cen }, seniorC);
    expect(staffList.staff.map((s) => s.uid)).not.toContain(editor.uid);
    expect(staffList.staff.map((s) => s.uid)).toContain(worker.uid);
  });

  it('goes to an outside handyman; a manager marks it done and records what it cost (an amount in paise)', async () => {
    const { taskId } = await report(worker, { photo: null });
    await assign(taskId, { kind: 'HANDYMAN', name: 'Ravi Plumbing', phone: '+91 98450 11111' });
    expect(await task(taskId)).toMatchObject({ status: 'ASSIGNED', assignee: { kind: 'HANDYMAN', name: 'Ravi Plumbing' }, assigneeUid: null });
    // Nobody on the staff has it, so only a manager marks it done.
    expect(await failure(done(taskId, worker))).toBe('NOT_ASSIGNEE');
    await done(taskId, seniorC, { costMinor: 85000, costNote: 'Paid in cash' });
    expect((await task(taskId)).cost).toMatchObject({ amountMinor: 85000, note: 'Paid in cash', by: { uid: seniorC.uid } });
    expect(await failure(api('upkeep-setCost', { taskId, amountMinor: 90000 }, worker))).toBe('FORBIDDEN');
    expect(await failure(api('upkeep-setCost', { taskId, amountMinor: 90.5 }, seniorC))).toBe('INVALID_INPUT');
    await api('upkeep-setCost', { taskId, amountMinor: 90000, note: 'With the part' }, seniorC);
    expect((await task(taskId)).cost).toMatchObject({ amountMinor: 90000 });
    const [entry] = await expectDetailsApart(org, 'upkeep.setCost', 'upkeep.manage');
    expect(entry).toMatchObject({ before: { costMinor: 85000 }, after: { costMinor: 90000 } });
    // The person who reported it signs it off.
    await api('upkeep-signOff', { taskId }, worker);
    expect((await task(taskId)).status).toBe('CLOSED');
  });

  it('is cancelled by the person who reported it while nobody has it, and by a manager after', async () => {
    const a = await report(worker, { photo: null });
    await api('upkeep-cancel', { taskId: a.taskId, reason: 'Fixed itself' }, worker);
    expect((await task(a.taskId)).status).toBe('CANCELLED');
    expect(await failure(assign(a.taskId, toWorker()))).toBe('NOT_OPEN');
    const b = await report(worker, { photo: null });
    await assign(b.taskId, toWorker());
    expect(await refusal(api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, worker))).toEqual({
      reason: 'NOT_PENDING',
      message: 'This task was already given to someone. Ask a manager of the branch to cancel it.',
    });
    expect(await failure(api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, seniorN))).toBe('FORBIDDEN');
    await api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, seniorC);
    expect((await task(b.taskId)).status).toBe('CANCELLED');
    await expectDetailsApart(org, 'upkeep.cancel', 'upkeep.manage');
  });

  it('signed off and reopened at once: one of them happens', async () => {
    const { taskId } = await report(librarian, { photo: null });
    await assign(taskId, toWorker());
    await done(taskId, worker);
    const results = await Promise.allSettled([api('upkeep-signOff', { taskId }, librarian), api('upkeep-reopen', { taskId, reason: 'Not fixed properly' }, seniorC)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('NOT_PENDING');
    const t = await task(taskId);
    expect(['CLOSED', 'ASSIGNED']).toContain(t.status);
  });
});

describe('the lists and the overdue reminder', () => {
  it('shows managers every task, and everyone else only those they reported or were given', async () => {
    const mine = await report(worker, { photo: null });
    const theirs = await report(librarian, { photo: null });
    await assign(theirs.taskId, toWorker());
    const other = await report(librarian, { photo: null, title: 'Fan making a noise' });
    const managerView = await ask<{ manager: boolean; tasks: { taskId: string }[] }>('upkeep-list', { branchId: cen, view: 'OPEN' }, seniorC);
    expect(managerView.manager).toBe(true);
    expect(managerView.tasks.map((t) => t.taskId).sort()).toEqual([mine.taskId, theirs.taskId, other.taskId].sort());
    const workerView = await ask<{ tasks: { taskId: string }[] }>('upkeep-list', { branchId: cen, view: 'OPEN' }, worker);
    expect(workerView.tasks.map((t) => t.taskId).sort()).toEqual([mine.taskId, theirs.taskId].sort());
    expect(await failure(ask('upkeep-get', { taskId: other.taskId }, worker))).toBe('FORBIDDEN');
    expect(await failure(ask('upkeep-list', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    const got = await ask<{ can: Record<string, boolean> }>('upkeep-get', { taskId: theirs.taskId }, worker);
    expect(got.can).toMatchObject({ markDone: true, assign: false, signOff: false });
    expect(await ask('upkeep-counts', { branchId: cen }, seniorC)).toEqual({ manager: true, toAssign: 2, overdue: 0, toSignOff: 0, mine: 0 });
    expect(await ask('upkeep-counts', { branchId: cen }, worker)).toEqual({ manager: false, toAssign: 0, overdue: 0, toSignOff: 0, mine: 1 });
  });

  it('tells each morning of tasks past their due date: the person given them and the managers, once a day', async () => {
    const { taskId } = await report(librarian, { photo: null });
    await assign(taskId, toWorker());
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ dueOn: YESTERDAY });
    const gate = jobGate('upkeep');
    expect(await remindOverdue(org, gate)).toBeGreaterThan(0);
    expect(await remindOverdue(org, gate)).toBe(0);
    expect(await notices(worker, 'upkeep.overdue')).toHaveLength(1);
    expect(await notices(seniorC, 'upkeep.overdue')).toHaveLength(1);
    expect(await notices(seniorN, 'upkeep.overdue')).toHaveLength(0);
    const overdue = await ask<{ tasks: { taskId: string; overdue: boolean }[] }>('upkeep-list', { branchId: cen, view: 'OVERDUE' }, seniorC);
    expect(overdue.tasks).toEqual([expect.objectContaining({ taskId, overdue: true })]);
  });
});
