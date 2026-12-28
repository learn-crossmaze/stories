import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { STANDARD_FACILITY_CATEGORIES } from '../../src/core/control.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as control from '../../src/organization/control.js';
import * as modules from '../../src/organization/modules.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { addDays, addOpenDays } from '../../src/upkeep/model.js';
import { remindOverdue } from '../../src/upkeep/reminders.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Facility tasks (docs/FACILITY.md; D162): a problem reported by anyone at a branch, made a task or set aside by its
 * managers; a task raised by a manager with a category, a due date by its priority, an asset and steps; given to a
 * member of staff or a handyman, or taken by whoever starts it; put on hold, marked done with a photo, attested by the
 * person who raised it or a manager (never by whoever did it) or sent back; closed as not attested by the morning job;
 * comments; what it cost; the tiles from the summary document; the overdue reminder and the escalation. Who may, who may
 * not, another branch, refusals in plain words, replays, wrong states, the audit entries and two people at once. The
 * handymen list is in handymen.test.ts. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser, fm: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);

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

interface Made {
  taskId: string;
  number: string;
  status: string;
}
const report = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Made>('upkeep-report', { branchId: cen, title: 'Leaking tap in the washroom', where: 'Staff washroom', urgency: 'HIGH', photo, ...over }, by, requestId);
const makeTask = (taskId: string, over: Record<string, unknown> = {}, by: TestUser = seniorC) => api<Made>('upkeep-makeTask', { taskId, category: 'PLUMBING', ...over }, by);
/** A reported problem made a task and given to the worker. */
async function givenToWorker(over: Record<string, unknown> = {}) {
  const { taskId } = await report(librarian, { photo: null });
  await makeTask(taskId, { to: { kind: 'STAFF', uid: worker.uid }, ...over });
  return taskId;
}
const done = (taskId: string, by: TestUser, over: Record<string, unknown> = {}) => api('upkeep-markDone', { taskId, note: 'Washer replaced', photo, ...over }, by);
const task = async (id: string) => (await db.doc(`orgs/${org}/upkeepTasks/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const setFacility = (values: Record<string, unknown>, branchId: string | null = null, expectedVersion = 0) =>
  call(control.set, sa, { orgId: org, branchId, section: 'facility', values, reset: [], expectedVersion });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, worker, fm, stranger] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'worker', 'fm', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
  await give(fm, ['FACILITY_MANAGER'], [cen]);
});

describe('reporting a problem', () => {
  it('is for anyone at the branch, numbered per branch, with the photo kept privately; its managers are told', async () => {
    const requestId = randomUUID();
    const first = await report(librarian, {}, requestId);
    expect(await report(librarian, {}, requestId)).toEqual(first);
    expect(first).toMatchObject({ number: 'UP-CEN-00001', status: 'REPORTED' });
    expect((await db.collection(`orgs/${org}/upkeepTasks`).get()).size).toBe(1);
    const t = await task(first.taskId);
    expect(t).toMatchObject({ branchId: cen, urgency: 'HIGH', reportedBy: { uid: librarian.uid }, assignee: null, photoCount: 1, fromReport: true, subtasks: [], commentCount: 0 });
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
    // Those who run the branch's facility tasks hear of it; another branch's don't.
    expect(await notices(seniorC, 'upkeep.reported')).toHaveLength(1);
    expect(await notices(fm, 'upkeep.reported')).toHaveLength(1);
    expect(await notices(owner, 'upkeep.reported')).toHaveLength(1);
    expect(await notices(seniorN, 'upkeep.reported')).toHaveLength(0);
    expect(await notices(librarian, 'upkeep.reported')).toHaveLength(0);
    // Numbers go on per branch.
    expect((await report(seniorN, { branchId: nth, photo: null })).number).toBe('UP-NTH-00001');
    expect((await report(worker, { photo: null })).number).toBe('UP-CEN-00002');
    // Every role on staff reports problems: an accountant and a website editor too (2026-12-24).
    const [accountant, editor] = await Promise.all([createUser('acc@stories.test'), createUser('editor@stories.test')]);
    await give(accountant, ['ACCOUNTANT'], [cen]);
    await give(editor, ['WEBSITE_EDITOR'], ['*']);
    expect((await report(accountant, { photo: null })).number).toBe('UP-CEN-00003');
    expect((await report(editor, { photo: null })).number).toBe('UP-CEN-00004');
    // The activity starts with the report.
    const got = await ask<{ activity: { event: string; by: string }[] }>('upkeep-get', { taskId: first.taskId }, librarian);
    expect(got.activity.map((a) => a.event)).toEqual(['REPORTED']);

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

describe('a reported problem, made a task or set aside', () => {
  it('is made a task by a manager with a category and the due date of its priority; the reporter and the person given it are told', async () => {
    const { taskId } = await report(librarian, { photo: null });
    expect(await failure(makeTask(taskId, {}, librarian))).toBe('FORBIDDEN');
    expect(await failure(makeTask(taskId, {}, seniorN))).toBe('FORBIDDEN');
    expect(await refusal(makeTask(taskId, { category: 'ROCKETS' }))).toEqual({ reason: 'INVALID_INPUT', message: 'Choose a category from the list.' });
    expect(await refusal(makeTask(taskId, { dueOn: YESTERDAY }))).toEqual({ reason: 'INVALID_INPUT', message: "The due date can't be in the past." });
    expect(await refusal(makeTask(taskId, { to: { kind: 'STAFF', uid: seniorN.uid } }))).toEqual({ reason: 'INVALID_INPUT', message: 'Choose someone who works at this branch.' });
    const requestId = randomUUID();
    const first = await api('upkeep-makeTask', { taskId, category: 'PLUMBING', to: { kind: 'STAFF', uid: worker.uid } }, fm, requestId);
    expect(await api('upkeep-makeTask', { taskId, category: 'PLUMBING', to: { kind: 'STAFF', uid: worker.uid } }, fm, requestId)).toEqual(first);
    // High priority: due 2 open days on (Monday to Saturday, as Master Control has them as standard).
    const t = await task(taskId);
    expect(t).toMatchObject({ status: 'OPEN', category: 'PLUMBING', dueOn: addOpenDays(TODAY, 2, [1, 2, 3, 4, 5, 6]), assigneeUid: worker.uid, assignedBy: { uid: fm.uid } });
    expect(t.openedAt).toBeTruthy();
    expect(await notices(librarian, 'upkeep.reportTaken')).toHaveLength(1);
    expect(await notices(worker, 'upkeep.assigned')).toHaveLength(1);
    // Answered once.
    expect(await refusal(makeTask(taskId))).toEqual({ reason: 'NOT_PENDING', message: 'This report was already answered.' });
    expect(await failure(api('upkeep-setAside', { taskId, reason: 'Not ours to fix' }, seniorC))).toBe('NOT_PENDING');
    const [entry] = await expectDetailsApart(org, 'upkeep.makeTask', 'upkeep.manage');
    expect(entry).toMatchObject({ before: { status: 'REPORTED' }, after: { status: 'OPEN', category: 'PLUMBING' } });
  });

  it('takes its due days from Master Control, the branch’s own open days and priorities', async () => {
    await setFacility({ dueDaysHigh: 5 });
    await setFacility({ openDays: [1, 2, 3, 4, 5] }, cen);
    const { taskId } = await report(librarian, { photo: null });
    await makeTask(taskId);
    expect((await task(taskId)).dueOn).toBe(addOpenDays(TODAY, 5, [1, 2, 3, 4, 5]));
    // A category switched off is not offered for new tasks.
    await setFacility({ categories: STANDARD_FACILITY_CATEGORIES.map((key) => ({ key, label: '', off: key === 'PLUMBING' })) }, null, 1);
    const other = await report(librarian, { photo: null });
    expect(await failure(makeTask(other.taskId))).toBe('INVALID_INPUT');
  });

  it('is set aside with a reason the reporter sees on their own reports', async () => {
    const { taskId } = await report(librarian, { photo: null });
    expect(await failure(api('upkeep-setAside', { taskId, reason: 'Not ours' }, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('upkeep-setAside', { taskId, reason: 'x' }, seniorC))).toBe('INVALID_INPUT');
    await api('upkeep-setAside', { taskId, reason: 'The landlord fixes the roof' }, seniorC);
    expect(await task(taskId)).toMatchObject({ status: 'SET_ASIDE', setAside: { by: { uid: seniorC.uid }, reason: 'The landlord fixes the roof' } });
    expect(await notices(librarian, 'upkeep.setAside')).toHaveLength(1);
    const mine = await ask<{ reports: { taskId: string; status: string; setAside: { reason: string } }[] }>('upkeep-reports', { branchId: cen, view: 'MINE' }, librarian);
    expect(mine.reports).toEqual([expect.objectContaining({ taskId, status: 'SET_ASIDE', setAside: expect.objectContaining({ reason: 'The landlord fixes the roof' }) })]);
    // Only managers see the branch's reports waiting or set aside.
    expect(await failure(ask('upkeep-reports', { branchId: cen, view: 'SET_ASIDE' }, librarian))).toBe('FORBIDDEN');
    expect((await ask<{ reports: unknown[] }>('upkeep-reports', { branchId: cen, view: 'SET_ASIDE' }, fm)).reports).toHaveLength(1);
    expect(await failure(makeTask(taskId))).toBe('NOT_PENDING');
    await expectDetailsApart(org, 'upkeep.setAside', 'upkeep.manage');
  });

  it('made a task and set aside at once: one of them happens', async () => {
    const { taskId } = await report(librarian, { photo: null });
    const results = await Promise.allSettled([makeTask(taskId, {}, fm), api('upkeep-setAside', { taskId, reason: 'Duplicate report' }, seniorC)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('NOT_PENDING');
    expect(['OPEN', 'SET_ASIDE']).toContain((await task(taskId)).status);
  });
});

describe('raising and working a task', () => {
  it('is raised by a manager with an asset, steps and a handyman; nobody else raises one', async () => {
    const asset = db.collection(`orgs/${org}/assets`).doc('asset1');
    await asset.set({ tag: 'AC-01', name: 'Reading room AC', branchId: cen, status: 'IN_STORE' });
    await db.doc(`orgs/${org}/assets/gone`).set({ tag: 'AC-00', name: 'Old AC', branchId: cen, status: 'DISPOSED' });
    const raise = (by: TestUser, over: Record<string, unknown> = {}) =>
      api<Made>(
        'upkeep-create',
        { branchId: cen, title: 'Service the AC', where: 'Reading room', urgency: 'LOW', category: 'AC', assetId: 'asset1', subtasks: ['Clean the filter', 'Check the gas'], ...over },
        by,
      );
    expect(await failure(raise(worker))).toBe('FORBIDDEN');
    expect(await failure(raise(seniorN))).toBe('FORBIDDEN');
    expect(await refusal(raise(fm, { assetId: 'gone' }))).toEqual({ reason: 'INVALID_INPUT', message: 'Choose an asset of this branch that is still in use.' });
    const assets = await ask<{ assets: { assetId: string }[] }>('upkeep-assets', { branchId: cen }, fm);
    expect(assets.assets.map((a) => a.assetId)).toEqual(['asset1']);
    const made = await raise(fm, { to: { kind: 'HANDYMAN', name: 'Cool Air Services', phone: '+91 98450 22222' } });
    expect(made).toMatchObject({ number: 'UP-CEN-00001', status: 'OPEN' });
    const t = await task(made.taskId);
    expect(t).toMatchObject({
      fromReport: false,
      category: 'AC',
      asset: { assetId: 'asset1', tag: 'AC-01', name: 'Reading room AC' },
      assignee: { kind: 'HANDYMAN', name: 'Cool Air Services', handymanId: null },
      dueOn: addOpenDays(TODAY, 7, [1, 2, 3, 4, 5, 6]),
      reportedBy: { uid: fm.uid },
    });
    expect((t.subtasks as { text: string; done: boolean }[]).map((s) => [s.text, s.done])).toEqual([
      ['Clean the filter', false],
      ['Check the gas', false],
    ]);
    // The asset's page lists it, for those who work on the branch's tasks.
    expect((await ask<{ tasks: { taskId: string }[] }>('upkeep-assetTasks', { assetId: 'asset1' }, seniorC)).tasks.map((x) => x.taskId)).toEqual([made.taskId]);
    expect(await failure(ask('upkeep-assetTasks', { assetId: 'asset1' }, worker))).toBe('FORBIDDEN');
    // A task a manager raised is not among what they reported.
    expect((await ask<{ reports: unknown[] }>('upkeep-reports', { branchId: cen, view: 'MINE' }, fm)).reports).toEqual([]);
    // Moved to another branch, the asset's earlier tasks stay with their branch: the new one's people don't see them.
    await asset.update({ branchId: nth });
    expect((await ask<{ tasks: unknown[] }>('upkeep-assetTasks', { assetId: 'asset1' }, seniorN)).tasks).toEqual([]);
    expect(await failure(ask('upkeep-assetTasks', { assetId: 'asset1' }, seniorC))).toBe('FORBIDDEN');
    await expectDetailsApart(org, 'upkeep.create', 'upkeep.manage');
  });

  it('is started, put on hold with a reason, resumed and marked done with a photo by the person given it', async () => {
    const taskId = await givenToWorker();
    expect(await refusal(api('upkeep-start', { taskId }, librarian))).toEqual({
      reason: 'NOT_ASSIGNEE',
      message: 'This task was given to someone else. Only they, or a manager of the branch, can work on it.',
    });
    expect(await failure(api('upkeep-start', { taskId }, stranger))).toBe('FORBIDDEN');
    expect(await failure(api('upkeep-start', { taskId }, seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const started = await api('upkeep-start', { taskId }, worker, requestId);
    expect(await api('upkeep-start', { taskId }, worker, requestId)).toEqual(started);
    expect((await task(taskId)).status).toBe('IN_PROGRESS');
    expect(await refusal(api('upkeep-start', { taskId }, worker))).toEqual({ reason: 'NOT_PENDING', message: 'This task is already being worked on.' });

    await api('upkeep-hold', { taskId, reason: 'Waiting for the washer to arrive' }, worker);
    expect(await task(taskId)).toMatchObject({ status: 'ON_HOLD', hold: { reason: 'Waiting for the washer to arrive', by: { uid: worker.uid } } });
    expect(await notices(librarian, 'upkeep.held')).toHaveLength(1);
    expect(await notices(worker, 'upkeep.held')).toHaveLength(0);
    expect(await refusal(done(taskId, worker))).toEqual({ reason: 'NOT_OPEN', message: 'Resume this task first.' });
    await api('upkeep-start', { taskId }, worker);
    expect(await task(taskId)).toMatchObject({ status: 'IN_PROGRESS', hold: null });

    const noPhoto = await refusal(done(taskId, worker, { photo: null }));
    expect(noPhoto).toEqual({ reason: 'PHOTO_NEEDED', message: 'Add a photo of the finished work before marking it done.' });
    expect(await failure(done(taskId, worker, { costMinor: 50000 }))).toBe('FORBIDDEN');
    const doneId = randomUUID();
    const first = await api('upkeep-markDone', { taskId, note: 'Washer replaced', photo }, worker, doneId);
    expect(await api('upkeep-markDone', { taskId, note: 'Washer replaced', photo }, worker, doneId)).toEqual(first);
    expect(await task(taskId)).toMatchObject({ status: 'DONE', done: { by: { uid: worker.uid }, note: 'Washer replaced' }, doneOn: TODAY, attestBy: addDays(TODAY, 15), photoCount: 1 });
    expect(await notices(librarian, 'upkeep.done')).toHaveLength(1);
    expect(await notices(fm, 'upkeep.done')).toHaveLength(1);
    expect(await notices(worker, 'upkeep.done')).toHaveLength(0);
    expect(await failure(done(taskId, worker))).toBe('NOT_OPEN');

    const got = await ask<{ activity: { event: string }[] }>('upkeep-get', { taskId }, librarian);
    expect(got.activity.map((a) => a.event)).toEqual(['REPORTED', 'MADE_TASK', 'STARTED', 'HELD', 'STARTED', 'DONE']);
    await expectDetailsApart(org, 'upkeep.start', 'upkeep.manage');
    const [held] = await expectDetailsApart(org, 'upkeep.hold', 'upkeep.manage');
    expect(held).toMatchObject({ reason: 'Waiting for the washer to arrive', before: { status: 'IN_PROGRESS' }, after: { status: 'ON_HOLD' } });
    const [doneEntry] = await expectDetailsApart(org, 'upkeep.done', 'upkeep.manage');
    expect(doneEntry).toMatchObject({ before: { status: 'IN_PROGRESS' }, after: { status: 'DONE', note: 'Washer replaced' } });
  });

  it('nobody has is taken by whoever works on the branch’s tasks and starts it; plain reporters can’t', async () => {
    const { taskId } = await report(librarian, { photo: null });
    await makeTask(taskId);
    expect(await failure(api('upkeep-start', { taskId }, worker))).toBe('NOT_ASSIGNEE');
    await api('upkeep-start', { taskId }, fm);
    expect(await task(taskId)).toMatchObject({ status: 'IN_PROGRESS', assignee: { kind: 'STAFF', uid: fm.uid }, assigneeUid: fm.uid });
    // Those who work on tasks see every one at the branch on the board.
    const board = await ask<{ worker: boolean; tasks: { taskId: string }[] }>('upkeep-list', { branchId: cen }, fm);
    expect(board.worker).toBe(true);
    expect(board.tasks.map((x) => x.taskId)).toEqual([taskId]);
    // Taken by two at once: one takes it.
    const other = await report(librarian, { photo: null });
    await makeTask(other.taskId);
    const results = await Promise.allSettled([api('upkeep-start', { taskId: other.taskId }, fm), api('upkeep-start', { taskId: other.taskId }, seniorC)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toMatch(/NOT_PENDING|NOT_ASSIGNEE/);
  });

  it('has steps a manager writes and whoever works on it ticks; those done stay done', async () => {
    const taskId = await givenToWorker({ subtasks: ['Turn off the water', 'Replace the washer'] });
    const steps = (await task(taskId)).subtasks as { id: string; text: string }[];
    expect(await failure(api('upkeep-tick', { taskId, subtaskId: steps[0].id, done: true }, librarian))).toBe('NOT_ASSIGNEE');
    await api('upkeep-tick', { taskId, subtaskId: steps[0].id, done: true }, worker);
    expect(await failure(api('upkeep-subtasks', { taskId, subtasks: [] }, worker))).toBe('FORBIDDEN');
    await api(
      'upkeep-subtasks',
      { taskId, subtasks: [{ id: steps[1].id, text: 'Replace the washer and the tap' }, { id: steps[0].id, text: 'Turn off the water' }, { text: 'Mop the floor' }] },
      seniorC,
    );
    const now = (await task(taskId)).subtasks as { id: string; text: string; done: boolean; doneBy: { uid: string } | null }[];
    expect(now.map((s) => [s.text, s.done])).toEqual([
      ['Replace the washer and the tap', false],
      ['Turn off the water', true],
      ['Mop the floor', false],
    ]);
    expect(now[1].doneBy).toMatchObject({ uid: worker.uid });
    expect(await failure(api('upkeep-tick', { taskId, subtaskId: 'nothing', done: true }, worker))).toBe('NOT_FOUND');
    await expectDetailsApart(org, 'upkeep.subtasks', 'upkeep.manage');
    await expectDetailsApart(org, 'upkeep.tick', 'upkeep.manage');
  });

  it('is edited by a manager while being worked; comments go to the person who raised it and who has it', async () => {
    const taskId = await givenToWorker();
    expect(await failure(api('upkeep-update', { taskId, title: 'Tap', where: 'Washroom', details: '', urgency: 'URGENT', category: 'PLUMBING', dueOn: TOMORROW, assetId: null }, worker))).toBe(
      'FORBIDDEN',
    );
    const changed = await api<{ changed: string[] }>(
      'upkeep-update',
      { taskId, title: 'Leaking tap, now flooding', where: 'Staff washroom', details: 'Water on the floor', urgency: 'URGENT', category: 'PLUMBING', dueOn: TOMORROW, assetId: null },
      seniorC,
    );
    expect(changed.changed.sort()).toEqual(['details', 'dueOn', 'title', 'urgency']);
    expect(await task(taskId)).toMatchObject({ title: 'Leaking tap, now flooding', urgency: 'URGENT', dueOn: TOMORROW });
    const [edit] = await expectDetailsApart(org, 'upkeep.update', 'upkeep.manage');
    expect(edit).toMatchObject({ before: { urgency: 'HIGH' }, after: { urgency: 'URGENT' } });

    expect(await failure(api('upkeep-comment', { taskId, text: 'Any news?' }, seniorN))).toBe('FORBIDDEN');
    await api('upkeep-comment', { taskId, text: 'The plumber comes at 4' }, seniorC);
    expect(await notices(worker, 'upkeep.comment')).toHaveLength(1);
    expect(await notices(librarian, 'upkeep.comment')).toHaveLength(1);
    expect(await notices(seniorC, 'upkeep.comment')).toHaveLength(0);
    expect((await task(taskId)).commentCount).toBe(1);
    const got = await ask<{ activity: { event: string; text: string; by: string }[] }>('upkeep-get', { taskId }, worker);
    expect(got.activity.at(-1)).toMatchObject({ event: 'COMMENT', text: 'The plumber comes at 4' });
    await expectDetailsApart(org, 'upkeep.comment', 'upkeep.manage');
  });
});

describe('attesting the work', () => {
  it('is for the person who raised it or a manager, never whoever did it; it counts in the days to close', async () => {
    const taskId = await givenToWorker();
    await done(taskId, worker);
    expect(await failure(api('upkeep-signOff', { taskId }, worker))).toBe('FORBIDDEN');
    expect(await failure(api('upkeep-signOff', { taskId }, seniorN))).toBe('FORBIDDEN');
    await api('upkeep-signOff', { taskId, note: 'Checked, no more drip' }, librarian);
    expect(await task(taskId)).toMatchObject({ status: 'CLOSED', signedOff: { by: { uid: librarian.uid } }, closedOn: TODAY });
    expect(await failure(api('upkeep-signOff', { taskId }, librarian))).toBe('NOT_PENDING');
    expect(await failure(api('upkeep-reopen', { taskId, reason: 'Dripping again' }, librarian))).toBe('NOT_PENDING');
    const sum = (await db.doc(`orgs/${org}/upkeepSummary/${cen}`).get()).data()!;
    expect(sum.months[TODAY.slice(0, 7)]).toMatchObject({ closed: 1, days: 0 });
    const tiles = await ask('upkeep-summary', { branchId: cen }, fm);
    expect(tiles).toMatchObject({ open: 0, overdue: 0, urgent: 0, toAttest: 0, closedThisMonth: 1, averageDaysToClose: 0 });
    expect(await failure(ask('upkeep-summary', { branchId: cen }, worker))).toBe('FORBIDDEN');
    await expectDetailsApart(org, 'upkeep.signOff', 'upkeep.manage');

    // A member of staff who took a task on themselves leaves the attestation to someone else.
    const own = await givenToWorker({ to: { kind: 'STAFF', uid: seniorC.uid } });
    await done(own, seniorC);
    expect(await refusal(api('upkeep-signOff', { taskId: own }, seniorC))).toEqual({
      reason: 'OWN_WORK',
      message: 'You did this work or it is given to you, so someone else attests it: the person who raised it or a manager.',
    });
    expect((await ask<{ can: { signOff: boolean; reopen: boolean } }>('upkeep-get', { taskId: own }, seniorC)).can).toMatchObject({ signOff: false, reopen: true });
    await api('upkeep-signOff', { taskId: own }, fm);
    expect((await task(own)).status).toBe('CLOSED');
  });

  it('is sent back with what still needs doing, to the person given it', async () => {
    const taskId = await givenToWorker();
    await done(taskId, worker);
    expect(await failure(api('upkeep-reopen', { taskId, reason: 'x' }, librarian))).toBe('INVALID_INPUT');
    await api('upkeep-reopen', { taskId, reason: 'Still dripping at night' }, librarian);
    expect(await task(taskId)).toMatchObject({ status: 'IN_PROGRESS', done: null, attestBy: null, reopened: 1 });
    expect(await notices(worker, 'upkeep.reopened')).toHaveLength(1);
    const [entry] = await expectDetailsApart(org, 'upkeep.reopen', 'upkeep.manage');
    expect(entry).toMatchObject({ reason: 'Still dripping at night', after: { status: 'IN_PROGRESS' } });
  });

  it('attested and sent back at once: one of them happens', async () => {
    const taskId = await givenToWorker();
    await done(taskId, worker);
    const results = await Promise.allSettled([api('upkeep-signOff', { taskId }, librarian), api('upkeep-reopen', { taskId, reason: 'Not fixed properly' }, seniorC)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('NOT_PENDING');
    expect(['CLOSED', 'IN_PROGRESS']).toContain((await task(taskId)).status);
  });

  it('not done in time is closed by the morning job as not attested, counted against the branch', async () => {
    const taskId = await givenToWorker();
    await done(taskId, worker);
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ attestBy: YESTERDAY });
    const gate = jobGate('upkeep');
    await remindOverdue(org, gate);
    const t = await task(taskId);
    expect(t).toMatchObject({ status: 'CLOSED_UNATTESTED', closedOn: TODAY, unattested: { on: TODAY } });
    expect((t.unattested.countedAgainst as string[]).sort()).toEqual([owner.uid, seniorC.uid, fm.uid].sort());
    expect(await notices(seniorC, 'upkeep.unattested')).toHaveLength(1);
    expect(await notices(seniorN, 'upkeep.unattested')).toHaveLength(0);
    expect(await failure(api('upkeep-signOff', { taskId }, librarian))).toBe('NOT_PENDING');
    // Once.
    await remindOverdue(org, gate);
    const sum = (await db.doc(`orgs/${org}/upkeepSummary/${cen}`).get()).data()!;
    expect(sum.months[TODAY.slice(0, 7)]).toMatchObject({ closed: 1, unattested: 1 });
    const compliance = await ask<{ months: { month: string; unattested: number }[]; tasks: { taskId: string }[] }>('upkeep-compliance', { branchId: cen }, fm);
    expect(compliance.tasks.map((x) => x.taskId)).toEqual([taskId]);
    expect(compliance.months[0]).toMatchObject({ month: TODAY.slice(0, 7), closed: 1, averageDays: 0, unattested: 1 });
    expect(compliance.months[1]).toMatchObject({ closed: 0, averageDays: null });
    expect(await failure(ask('upkeep-compliance', { branchId: cen }, librarian))).toBe('FORBIDDEN');
    const [entry] = await expectDetailsApart(org, 'upkeep.unattested', 'upkeep.manage');
    expect(entry).toMatchObject({ actorUid: 'system', after: { status: 'CLOSED_UNATTESTED' } });
  });
});

describe('tasks from before 2026-12-24', () => {
  it('given out (ASSIGNED) are read as open, worked as open, and moved to OPEN by the morning job', async () => {
    const { taskId } = await report(librarian, { photo: null });
    // As upkeep-assign left a task given out before the change.
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ status: 'ASSIGNED', assignee: { kind: 'STAFF', uid: worker.uid, name: 'Worker' }, assigneeUid: worker.uid, dueOn: TOMORROW });
    const got = await ask<{ task: { status: string }; can: { start: boolean } }>('upkeep-get', { taskId }, worker);
    expect(got.task.status).toBe('OPEN');
    expect(got.can.start).toBe(true);
    const old = await report(librarian, { photo: null });
    await db.doc(`orgs/${org}/upkeepTasks/${old.taskId}`).update({ status: 'ASSIGNED', assignee: { kind: 'STAFF', uid: worker.uid, name: 'Worker' }, assigneeUid: worker.uid, dueOn: TOMORROW });
    await api('upkeep-start', { taskId }, worker);
    expect((await task(taskId)).status).toBe('IN_PROGRESS');
    await remindOverdue(org, jobGate('upkeep'));
    expect((await task(old.taskId)).status).toBe('OPEN');
    const [entry] = await expectDetailsApart(org, 'upkeep.migrate', 'upkeep.manage');
    expect(entry).toMatchObject({ entityId: old.taskId, before: { status: 'ASSIGNED' }, after: { status: 'OPEN' } });
  });

  it('done get a last day to attest from the first morning, not from when they were done, and whose own work they are', async () => {
    const taskId = await givenToWorker();
    await done(taskId, worker);
    const longAgo = new Date(Date.now() - 20 * 86_400_000);
    // As upkeep-markDone left a task done before the change: no day done, last day or own work.
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ attestBy: FieldValue.delete(), doneOn: FieldValue.delete(), ownWorkUids: FieldValue.delete(), 'done.at': longAgo });
    await remindOverdue(org, jobGate('upkeep'));
    expect(await task(taskId)).toMatchObject({ status: 'DONE', doneOn: dateKeyIST(longAgo), attestBy: addDays(TODAY, 15), ownWorkUids: [worker.uid] });
    const [entry] = await expectDetailsApart(org, 'upkeep.migrate', 'upkeep.manage');
    expect(entry).toMatchObject({ actorUid: 'system', entityId: taskId, after: { attestBy: addDays(TODAY, 15) } });
    // Once: the next morning leaves it as it is.
    await remindOverdue(org, jobGate('upkeep'));
    expect(await auditEntries(org, 'upkeep.migrate')).toHaveLength(1);
    // The person who did it may not attest it, and is not asked to.
    expect(await ask('upkeep-counts', { branchId: cen }, worker)).toMatchObject({ toSignOff: 0 });
    expect(await ask('upkeep-counts', { branchId: cen }, librarian)).toMatchObject({ toSignOff: 1, toSignOffSince: dateKeyIST(longAgo) });
  });

  it('done while the attest days were 0 are never closed as not attested, even once they are set again', async () => {
    await setFacility({ attestDays: 0 });
    const taskId = await givenToWorker();
    await done(taskId, worker);
    expect((await task(taskId)).attestBy).toBeNull();
    await setFacility({ attestDays: 15 }, null, 1);
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ 'done.at': new Date(Date.now() - 40 * 86_400_000) });
    await remindOverdue(org, jobGate('upkeep'));
    expect(await task(taskId)).toMatchObject({ status: 'DONE', attestBy: null });
  });
});

describe('handymen, cost and cancelling', () => {
  it('a task with a handyman is marked done by a manager, who records what it cost (an amount in paise)', async () => {
    const taskId = await givenToWorker({ to: { kind: 'HANDYMAN', name: 'Ravi Plumbing', phone: '+91 98450 11111' } });
    expect(await task(taskId)).toMatchObject({ status: 'OPEN', assignee: { kind: 'HANDYMAN', name: 'Ravi Plumbing' }, assigneeUid: null });
    // Nobody on the staff has it: a plain reporter can't mark it done; those who work on the branch's tasks can.
    expect(await failure(done(taskId, worker))).toBe('NOT_ASSIGNEE');
    await done(taskId, seniorC, { costMinor: 85000, costNote: 'Paid in cash' });
    expect((await task(taskId)).cost).toMatchObject({ amountMinor: 85000, note: 'Paid in cash', by: { uid: seniorC.uid } });
    expect(await failure(api('upkeep-setCost', { taskId, amountMinor: 90000 }, worker))).toBe('FORBIDDEN');
    expect(await failure(api('upkeep-setCost', { taskId, amountMinor: 90.5 }, seniorC))).toBe('INVALID_INPUT');
    await api('upkeep-setCost', { taskId, amountMinor: 90000, note: 'With the part' }, seniorC);
    const [entry] = await expectDetailsApart(org, 'upkeep.setCost', 'upkeep.manage');
    expect(entry).toMatchObject({ before: { costMinor: 85000 }, after: { costMinor: 90000 } });
    // A manager who passed on what the handyman did may attest it.
    await api('upkeep-signOff', { taskId }, seniorC);
    expect((await task(taskId)).status).toBe('CLOSED');
  });

  it('is given only to staff who can work on facility tasks at the branch, or to nobody', async () => {
    // 2026-12-24: every ready-made role reports problems now, so the person who can't holds a role of the
    // organisation's own without any facility right; and someone of another branch is refused for that.
    const custom = await createUser('custom@stories.test');
    await db.doc(`users/${custom.uid}/memberships/${org}`).set({
      orgId: org,
      orgName: 'Stories Corporate',
      orgType: 'CORPORATE',
      uid: custom.uid,
      email: custom.email,
      displayName: null,
      status: 'ACTIVE',
      roles: [],
      customRoles: ['cleaning'],
      customPerms: [],
      branchIds: [cen],
    });
    const taskId = await givenToWorker();
    expect(await refusal(api('upkeep-assign', { taskId, to: { kind: 'STAFF', uid: custom.uid } }, seniorC))).toEqual({
      reason: 'INVALID_INPUT',
      message: "That person can't see facility tasks. Choose someone who reports problems at this branch.",
    });
    expect(await refusal(api('upkeep-assign', { taskId, to: { kind: 'STAFF', uid: seniorN.uid } }, seniorC))).toEqual({
      reason: 'INVALID_INPUT',
      message: 'Choose someone who works at this branch.',
    });
    expect(await failure(api('upkeep-assign', { taskId, to: null }, worker))).toBe('FORBIDDEN');
    await api('upkeep-assign', { taskId, to: null }, seniorC);
    expect(await task(taskId)).toMatchObject({ status: 'OPEN', assignee: null, assigneeUid: null });
    const staffList = await ask<{ staff: { uid: string }[] }>('upkeep-staff', { branchId: cen }, seniorC);
    expect(staffList.staff.map((s) => s.uid)).toEqual(expect.arrayContaining([worker.uid, fm.uid]));
    expect(staffList.staff.map((s) => s.uid)).not.toContain(seniorN.uid);
    expect(staffList.staff.map((s) => s.uid)).not.toContain(custom.uid);
    await expectDetailsApart(org, 'upkeep.assign', 'upkeep.manage');
  });

  it('is cancelled by the person who reported it while it waits, and by a manager after', async () => {
    const a = await report(worker, { photo: null });
    await api('upkeep-cancel', { taskId: a.taskId, reason: 'Fixed itself' }, worker);
    expect((await task(a.taskId)).status).toBe('CANCELLED');
    expect(await failure(makeTask(a.taskId))).toBe('NOT_PENDING');
    const b = await report(worker, { photo: null });
    await makeTask(b.taskId);
    expect(await refusal(api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, worker))).toEqual({
      reason: 'NOT_PENDING',
      message: 'This report is already a task. Ask a manager of the branch to cancel it.',
    });
    expect(await failure(api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, seniorN))).toBe('FORBIDDEN');
    await api('upkeep-cancel', { taskId: b.taskId, reason: 'Not needed' }, seniorC);
    expect((await task(b.taskId)).status).toBe('CANCELLED');
    expect(await failure(api('upkeep-comment', { taskId: b.taskId, text: 'Hello' }, seniorC))).toBe('NOT_OPEN');
    await expectDetailsApart(org, 'upkeep.cancel', 'upkeep.manage');
  });
});

describe('every branch at once ("All branches", D181)', () => {
  const raise = (by: TestUser, branchId: string, title: string) => api<Made>('upkeep-create', { branchId, title, where: 'Reading room', urgency: 'LOW', category: 'AC', subtasks: [] }, by);
  type Board = { manager: boolean; tasks: { taskId: string; branchId: string }[]; next: string | null };

  it('shows every branch’s tasks, each with its branch, to someone who looks after every branch', async () => {
    const c = await raise(owner, cen, 'Service the AC');
    const n = await raise(owner, nth, 'Fix the door');
    const board = await ask<Board>('upkeep-list', { branchId: null }, owner);
    expect(board.manager).toBe(true);
    expect(board.tasks.map((x) => [x.taskId, x.branchId]).sort()).toEqual(
      [
        [c.taskId, cen],
        [n.taskId, nth],
      ].sort(),
    );
    await api('upkeep-cancel', { taskId: n.taskId, reason: 'Raised twice' }, owner);
    const closed = await ask<Board>('upkeep-list', { branchId: null, view: 'CLOSED' }, owner);
    expect(closed.tasks.map((x) => x.branchId)).toEqual([nth]);
  });

  it('is refused, in plain words, to someone limited to some branches, who still sees their own branch', async () => {
    await raise(owner, nth, 'Fix the door');
    for (const u of [fm, seniorC, worker]) {
      const r = await refusal(ask('upkeep-list', { branchId: null }, u));
      expect(r.reason).toBe('FORBIDDEN');
      expect(r.message).toMatch(/Choose a branch in the top bar/);
    }
    expect((await ask<Board>('upkeep-list', { branchId: cen }, fm)).tasks).toEqual([]);
  });

  it('leaves out the branches where Facility is off', async () => {
    await raise(owner, cen, 'Service the AC');
    await raise(owner, nth, 'Fix the door');
    await call(modules.set, sa, { orgId: org, branchId: nth, states: { upkeep: 'OFF' } });
    expect((await ask<Board>('upkeep-list', { branchId: null }, owner)).tasks.map((x) => x.branchId)).toEqual([cen]);
  });
});

describe('the lists, the counts and the morning', () => {
  it('shows those who work on tasks every one, and everyone else only those they raised or were given', async () => {
    const mine = await givenToWorker();
    const theirs = await report(librarian, { photo: null, title: 'Fan making a noise' });
    await makeTask(theirs.taskId);
    const waiting = await report(librarian, { photo: null, title: 'Door hinge loose' });
    const managerView = await ask<{ manager: boolean; tasks: { taskId: string }[] }>('upkeep-list', { branchId: cen, view: 'OPEN' }, seniorC);
    expect(managerView.manager).toBe(true);
    // Reports waiting for a manager are on their own tab.
    expect(managerView.tasks.map((t) => t.taskId).sort()).toEqual([mine, theirs.taskId].sort());
    const reports = await ask<{ reports: { taskId: string }[] }>('upkeep-reports', { branchId: cen }, seniorC);
    expect(reports.reports.map((r) => r.taskId)).toEqual([waiting.taskId]);
    const workerView = await ask<{ tasks: { taskId: string }[] }>('upkeep-list', { branchId: cen, view: 'OPEN' }, worker);
    expect(workerView.tasks.map((t) => t.taskId)).toEqual([mine]);
    expect(await failure(ask('upkeep-get', { taskId: theirs.taskId }, worker))).toBe('FORBIDDEN');
    expect(await failure(ask('upkeep-list', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    const got = await ask<{ can: Record<string, boolean> }>('upkeep-get', { taskId: mine }, worker);
    expect(got.can).toMatchObject({ markDone: true, start: true, assign: false, signOff: false });
    expect(await ask('upkeep-counts', { branchId: cen }, seniorC)).toMatchObject({ manager: true, toAssign: 1, toAssignSince: TODAY, overdue: 0, toSignOff: 0, mine: 0 });
    expect(await ask('upkeep-counts', { branchId: cen }, worker)).toMatchObject({ manager: false, toAssign: 0, overdue: 0, toSignOff: 0, mine: 1 });
    // The person who raised a task done waits to attest it.
    await done(mine, worker);
    expect(await ask('upkeep-counts', { branchId: cen }, librarian)).toMatchObject({ toSignOff: 1, toSignOffSince: TODAY });
    // Closed tasks, a page at a time.
    await api('upkeep-signOff', { taskId: mine }, librarian);
    const closed = await ask<{ tasks: { taskId: string }[]; next: string | null }>('upkeep-list', { branchId: cen, view: 'CLOSED' }, seniorC);
    expect(closed).toMatchObject({ tasks: [expect.objectContaining({ taskId: mine })], next: null });
    // Closed this week stays on the board.
    expect((await ask<{ tasks: { taskId: string; status: string }[] }>('upkeep-list', { branchId: cen }, seniorC)).tasks.find((t) => t.taskId === mine)?.status).toBe('CLOSED');
  });

  it('counts as waiting for one’s attestation only the tasks one may attest, never one’s own work', async () => {
    // A manager who had the task and marked it done: the other managers attest it, not they.
    const own = await report(librarian, { photo: null });
    await makeTask(own.taskId, { to: { kind: 'STAFF', uid: fm.uid } });
    await done(own.taskId, fm);
    expect(await task(own.taskId)).toMatchObject({ ownWorkUids: [fm.uid] });
    expect(await ask('upkeep-counts', { branchId: cen }, fm)).toMatchObject({ toSignOff: 0, toSignOffSince: null });
    expect(await ask('upkeep-counts', { branchId: cen }, seniorC)).toMatchObject({ toSignOff: 1, toSignOffSince: TODAY });
    expect(await failure(api('upkeep-signOff', { taskId: own.taskId }, fm))).toBe('OWN_WORK');
    // The person who reported it and was then given it does not attest it either.
    const theirs = await report(worker, { photo: null });
    await makeTask(theirs.taskId, { to: { kind: 'STAFF', uid: worker.uid } });
    await done(theirs.taskId, worker);
    expect(await ask('upkeep-counts', { branchId: cen }, worker)).toMatchObject({ toSignOff: 0, toSignOffSince: null });
    expect(await ask('upkeep-counts', { branchId: cen }, seniorC)).toMatchObject({ toSignOff: 2 });
    // A manager who marks a handyman's work done passes it on, so may attest it: it waits for them too.
    const handyman = await report(librarian, { photo: null });
    await makeTask(handyman.taskId, { to: { kind: 'HANDYMAN', name: 'Ravi Plumbing', phone: '+91 98450 11111' } });
    await done(handyman.taskId, fm);
    expect(await task(handyman.taskId)).toMatchObject({ ownWorkUids: [] });
    expect(await ask('upkeep-counts', { branchId: cen }, fm)).toMatchObject({ toSignOff: 2 });
    // Sent back, a task is no one's done work any more.
    await api('upkeep-reopen', { taskId: own.taskId, reason: 'Still loose at the hinge' }, seniorC);
    expect(await task(own.taskId)).toMatchObject({ status: 'IN_PROGRESS', ownWorkUids: [] });
  });

  it('tells each morning of tasks past their due date, once a day, and of those long overdue to those over every branch', async () => {
    const taskId = await givenToWorker();
    await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).update({ dueOn: addDays(TODAY, -5) });
    const gate = jobGate('upkeep');
    expect(await remindOverdue(org, gate)).toBeGreaterThan(0);
    expect(await remindOverdue(org, gate)).toBe(0);
    expect(await notices(worker, 'upkeep.overdue')).toHaveLength(1);
    expect(await notices(seniorC, 'upkeep.overdue')).toHaveLength(1);
    expect(await notices(seniorN, 'upkeep.overdue')).toHaveLength(0);
    // Five days late is past the standard 2 escalation days: told once to those who run facility work everywhere.
    expect(await notices(owner, 'upkeep.escalated')).toHaveLength(1);
    expect(await notices(seniorC, 'upkeep.escalated')).toHaveLength(0);
    const board = await ask<{ tasks: { taskId: string; overdue: boolean }[] }>('upkeep-list', { branchId: cen }, seniorC);
    expect(board.tasks).toEqual([expect.objectContaining({ taskId, overdue: true })]);
    expect(await ask('upkeep-summary', { branchId: cen }, seniorC)).toMatchObject({ open: 1, overdue: 1 });
  });
});
