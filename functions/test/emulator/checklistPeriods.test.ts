import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { noteSwitchedOff, recordPeriods } from '../../src/checklists/reminders.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Checklists that come due by themselves (docs/FACILITY.md §8–9, D163): the standard library, a period (day, week,
 * month, quarter, half-year, year) with grace days, OK / Not OK / N/A answers with notes, the one facility task the Not
 * OK items raise (never a second), the review by a second person (accept or send back), late within the grace days,
 * missed once the last day passed, the summary the compliance score is read from, and the counts for "Waiting for
 * you". Who may, who may not, another branch, refusals in plain words, replays, wrong states, the audit entries and two
 * people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser, rider: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const daysFrom = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => daysFrom(-n);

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

const ITEMS = [
  { label: 'Pest control done by the vendor', needsPhoto: true, section: 'The treatment' },
  { label: 'Rodent bait stations checked', needsPhoto: false, section: 'The treatment' },
  { label: 'No silverfish in the reference stacks', needsPhoto: false, section: 'On the shelves' },
];
const periodic = (by: TestUser, over: Record<string, unknown> = {}) =>
  api<{ checklistId: string }>(
    'checklists-saveTemplate',
    { checklistId: null, branchId: null, name: 'Pest control', kind: 'CUSTOM', frequency: 'QUARTERLY', graceDays: 10, review: true, branches: [cen], category: 'PEST_CONTROL', items: ITEMS, ...over },
    by,
  );
const run = async (id: string) => (await db.doc(`orgs/${org}/checklistRuns/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
/** As if the checklist had started counting on `day` everywhere it runs. */
async function startedOn(checklistId: string, day: string) {
  const ref = db.doc(`orgs/${org}/checklistTemplates/${checklistId}`);
  const from = ((await ref.get()).get('branchFrom') as Record<string, string> | undefined) ?? {};
  await ref.update({ activeFrom: day, branchFrom: Object.fromEntries(Object.keys(from).map((k) => [k, day])) });
}
const summary = async (branchId: string) => (await db.doc(`orgs/${org}/checklistSummary/${branchId}`).get()).data();

interface DueRow {
  runId: string;
  checklistId: string;
  periodKey: string | null;
  day: string;
  lastDay: string;
  status: string;
  late: boolean;
  mine: boolean;
}
const dueRows = async (by: TestUser, branchId = cen) => (await ask<{ checklists: DueRow[] }>('checklists-today', { branchId }, by)).checklists;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, worker, rider] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'worker', 'rider'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  // Both opened long ago: days and periods before a branch opened are never asked for (D163).
  await Promise.all([cen, nth].map((b) => db.doc(`orgs/${org}/branches/${b}`).update({ createdAt: Timestamp.fromDate(new Date(Date.now() - 400 * 86_400_000)) })));
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
  await give(rider, ['DELIVERY_PERSON'], [cen]);
  // Every day open, so daily checklists are due whatever day the test runs on.
  await db.doc(`orgs/${org}/config/control`).set({ facility: { openDays: [0, 1, 2, 3, 4, 5, 6] } });
});

describe('setting up a checklist that comes due by itself', () => {
  it('starts from the library; who fills it in and where it runs are checked; a schedule with a time is not for it', async () => {
    const got = await ask<{ library: { key: string; frequency: string; items: { section: string }[] }[]; roles: { id: string }[] }>('checklists-templates', { branchId: cen }, seniorC);
    const keys = got.library.map((l) => l.key);
    for (const k of ['PEST_CONTROL', 'DAMP', 'BOOK_DROP', 'SCANNERS', 'CHILDRENS_CORNER', 'DELIVERY_BIKES', 'FIRE_SAFETY', 'CCTV', 'WASHROOMS', 'FIRST_AID']) expect(keys).toContain(k);
    expect(got.library.find((l) => l.key === 'PEST_CONTROL')).toMatchObject({ frequency: 'QUARTERLY' });
    expect(got.roles.map((r) => r.id)).toEqual(expect.arrayContaining(['EMPLOYEE', 'LIBRARIAN', 'FACILITY_MANAGER']));
    expect(got.roles.map((r) => r.id)).not.toContain('SUPER_ADMIN');

    // An organisation's checklist that comes due by itself says where it runs.
    expect(await refusal(periodic(owner, { branches: [] }))).toEqual({ reason: 'INVALID_INPUT', message: 'Branches: Choose the branches it runs at.' });
    expect(await failure(periodic(owner, { fillRoles: ['NOT_A_ROLE'] }))).toBe('INVALID_INPUT');
    expect(await failure(periodic(owner, { graceDays: 61 }))).toBe('INVALID_INPUT');
    expect(await failure(periodic(seniorC))).toBe('FORBIDDEN');
    const { checklistId } = await periodic(owner, { fillRoles: ['EMPLOYEE', 'EMPLOYEE'] });
    expect((await db.doc(`orgs/${org}/checklistTemplates/${checklistId}`).get()).data()).toMatchObject({
      frequency: 'QUARTERLY',
      graceDays: 10,
      review: true,
      fillRoles: ['EMPLOYEE'],
      branches: [cen],
      activeFrom: TODAY,
      branchFrom: { [cen]: TODAY },
      items: [{ key: 'i1', section: 'The treatment' }, { key: 'i2' }, { key: 'i3', section: 'On the shelves' }],
    });
    expect(await refusal(api('checklists-saveSchedule', { branchId: cen, scheduleId: null, checklistId, frequency: 'DAILY', dueBy: '10:00' }, seniorC))).toEqual({
      reason: 'INVALID_INPUT',
      message: 'That checklist comes due by itself. Choose one filled in at a time of day.',
    });
    const [entry] = await expectDetailsApart(org, 'checklist.saveTemplate', 'checklists.manage');
    expect(entry).toMatchObject({ after: { frequency: 'QUARTERLY', graceDays: 10, review: true, branches: [cen] } });
  });
});

describe('filling in, the one task for Not OK items, and the review', () => {
  it('is due at the branches it runs at, filled in by its roles, answered OK / Not OK / N/A, and raises one task', async () => {
    const { checklistId } = await periodic(owner, { fillRoles: ['EMPLOYEE'] });
    const [row] = await dueRows(worker);
    expect(row).toMatchObject({ checklistId, status: 'NOT_STARTED', mine: true, late: false });
    expect((await dueRows(librarian))[0]).toMatchObject({ mine: false });
    expect(await dueRows(seniorN, nth)).toEqual([]);
    expect(await failure(ask('checklists-today', { branchId: cen }, rider))).toBe('FORBIDDEN');

    const start = { branchId: cen, checklistId, periodKey: row.periodKey };
    expect(await refusal(api('checklists-startPeriod', start, librarian))).toEqual({ reason: 'FORBIDDEN', message: 'This checklist is filled in by other roles.' });
    expect(await failure(api('checklists-startPeriod', start, seniorN))).toBe('FORBIDDEN');
    expect(await failure(api('checklists-startPeriod', { ...start, periodKey: 'W2026-01-05' }, worker))).toBe('INVALID_INPUT');
    expect(await refusal(api('checklists-startPeriod', { ...start, periodKey: `${Number(TODAY.slice(0, 4)) + 1}-Q1` }, worker))).toEqual({
      reason: 'CHECKLIST_NOT_TODAY',
      message: 'This checklist is not open for that period now.',
    });
    const requestId = randomUUID();
    const started = await api<{ runId: string; started: boolean }>('checklists-startPeriod', start, worker, requestId);
    expect(started).toEqual({ runId: row.runId, started: true });
    expect(await api('checklists-startPeriod', start, worker, requestId)).toEqual(started);
    expect(await api('checklists-startPeriod', start, seniorC)).toEqual({ runId: row.runId, started: false });
    const { runId } = started;
    expect(await run(runId)).toMatchObject({ status: 'OPEN', periodKey: row.periodKey, day: row.day, lastDay: row.lastDay, review: true });
    expect(Date.parse(row.lastDay) - Date.parse(row.day)).toBe(10 * 86_400_000);

    // Answers kept as one goes, without sending.
    const draft = { i2: { answer: 'NOT_OK', note: 'Two stations empty' } };
    expect(await api('checklists-save', { runId, answers: draft, observations: 'Vendor came late' }, worker)).toEqual({ runId, saved: 1 });
    expect(await failure(api('checklists-save', { runId, answers: { i9: { answer: 'OK', note: '' } } }, worker))).toBe('INVALID_INPUT');
    expect(await failure(api('checklists-save', { runId, answers: draft }, librarian))).toBe('FORBIDDEN');
    expect((await ask<{ run: { draft: unknown; observations: string }; canFill: boolean }>('checklists-run', { runId }, worker)).run).toMatchObject({ draft, observations: 'Vendor came late' });

    const answers = {
      i1: { answer: 'NA', note: '' },
      i2: { answer: 'NOT_OK', note: 'Two stations empty' },
      i3: { answer: 'NOT_OK', note: 'Silverfish behind the encyclopaedias' },
    };
    expect(await refusal(api('checklists-submit', { runId, answers }, worker))).toEqual({ reason: 'CHECKLIST_INCOMPLETE', message: 'Say what you found for “Pest control done by the vendor”.' });
    const sent = { ...answers, i1: { answer: 'NA', note: 'Vendor visit moved to next week' } };
    const submitId = randomUUID();
    const result = await api<{ status: string; late: boolean; notOk: number; task: { taskId: string; number: string } }>(
      'checklists-submit',
      { runId, answers: sent, observations: 'Vendor came late' },
      worker,
      submitId,
    );
    expect(result).toMatchObject({ status: 'SUBMITTED', late: false, notOk: 2, task: { taskId: `ck-${runId}`, number: 'UP-CEN-00001' } });
    // Replayed: the same answer, still one task.
    expect(await api('checklists-submit', { runId, answers: sent, observations: 'Vendor came late' }, worker, submitId)).toEqual(result);
    const tasks = await db.collection(`orgs/${org}/upkeepTasks`).get();
    expect(tasks.size).toBe(1);
    expect(tasks.docs[0].data()).toMatchObject({
      branchId: cen,
      urgency: 'HIGH',
      status: 'OPEN',
      category: 'PEST_CONTROL',
      assigneeUid: worker.uid,
      fromChecklist: { runId, name: 'Pest control' },
      subtasks: [{ text: 'Rodent bait stations checked — Two stations empty' }, { text: 'No silverfish in the reference stacks — Silverfish behind the encyclopaedias' }],
    });
    expect(await run(runId)).toMatchObject({ status: 'SUBMITTED', draft: null, taskId: `ck-${runId}`, taskItemKeys: ['i2', 'i3'], answers: { i1: { answer: 'NA' } } });
    expect((await summary(cen))?.days).toEqual({ [TODAY]: { onTime: 1, by: { [checklistId]: { onTime: 1 } } } });
    // Reviewers at the branch hear of it; the sender does not.
    expect(await notices(seniorC, 'checklist.toReview')).toHaveLength(1);
    expect(await notices(owner, 'checklist.toReview')).toHaveLength(1);
    expect(await notices(seniorN, 'checklist.toReview')).toHaveLength(0);
    expect(await notices(worker, 'checklist.toReview')).toHaveLength(0);
    // Sent: nothing more is added until a reviewer sends it back.
    expect(await refusal(api('checklists-submit', { runId, answers: sent }, worker))).toEqual({
      reason: 'CHECKLIST_SUBMITTED',
      message: 'This checklist was already sent. It changes only if a reviewer sends it back.',
    });

    const [entry] = await expectDetailsApart(org, 'checklist.submit', 'checklists.manage');
    expect(entry).toMatchObject({ before: { status: 'OPEN' }, after: { status: 'SUBMITTED', notOk: 2, na: 1, taskId: `ck-${runId}` } });
    const [raised] = await expectDetailsApart(org, 'upkeep.fromChecklist', 'upkeep.manage');
    expect(raised).toMatchObject({ after: { number: 'UP-CEN-00001', runId, items: 2, assigned: true } });
    await expectDetailsApart(org, 'checklist.save', 'checklists.manage');
  });

  it('a second person accepts it or sends it back; a correction adds its new Not OK items to the same task', async () => {
    const { checklistId } = await periodic(owner, { items: ITEMS.map((i) => ({ ...i, needsPhoto: false })) });
    const [row] = await dueRows(worker);
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: row.periodKey }, worker);
    const first = { i1: { answer: 'OK', note: '' }, i2: { answer: 'NOT_OK', note: 'Two stations empty' }, i3: { answer: 'OK', note: '' } };
    await api('checklists-submit', { runId, answers: first }, worker);

    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, worker))).toBe('FORBIDDEN');
    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, seniorN))).toBe('FORBIDDEN');
    expect(await refusal(api('checklists-review', { runId, decision: 'SEND_BACK', note: '' }, seniorC))).toEqual({ reason: 'INVALID_INPUT', message: 'Note: Say what needs correcting.' });
    const back = randomUUID();
    const returned = await api<{ status: string }>('checklists-review', { runId, decision: 'SEND_BACK', note: 'Look behind the encyclopaedias too' }, seniorC, back);
    expect(returned).toMatchObject({ status: 'RETURNED' });
    expect(await api('checklists-review', { runId, decision: 'SEND_BACK', note: 'Look behind the encyclopaedias too' }, seniorC, back)).toEqual(returned);
    expect(await notices(worker, 'checklist.sentBack')).toEqual([expect.objectContaining({ body: expect.stringContaining('Look behind the encyclopaedias too') })]);
    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, owner))).toBe('NOT_OPEN');
    const counts = await ask<{ sentBack: number; toReview: number }>('checklists-counts', { branchId: cen }, worker);
    expect(counts).toMatchObject({ sentBack: 1, toReview: 0 });

    // Corrected (any day): the new Not OK item joins the same task; the first sending's timing and count stand.
    const corrected = { ...first, i3: { answer: 'NOT_OK', note: 'Silverfish behind the encyclopaedias' } };
    const again = await api<{ task: { taskId: string }; late: boolean }>('checklists-submit', { runId, answers: corrected }, worker);
    expect(again).toMatchObject({ task: { taskId: `ck-${runId}` }, late: false });
    const tasks = await db.collection(`orgs/${org}/upkeepTasks`).get();
    expect(tasks.size).toBe(1);
    expect((tasks.docs[0].get('subtasks') as unknown[]).length).toBe(2);
    expect((await run(runId)).taskItemKeys).toEqual(['i2', 'i3']);
    expect((await summary(cen))?.days[TODAY]).toMatchObject({ onTime: 1 });

    // Whoever sent it doesn't review it.
    await give(worker, ['EMPLOYEE', 'FACILITY_MANAGER'], [cen]);
    expect(await refusal(api('checklists-review', { runId, decision: 'ACCEPT' }, worker))).toEqual({ reason: 'OWN_WORK', message: 'Someone else reviews a checklist you sent.' });
    expect(await ask<{ toReview: number }>('checklists-counts', { branchId: cen }, seniorC)).toMatchObject({ toReview: 1 });

    // Two reviewers at once: one decision counts.
    const results = await Promise.allSettled([
      api('checklists-review', { runId, decision: 'ACCEPT' }, seniorC),
      api('checklists-review', { runId, decision: 'SEND_BACK', note: 'Photos please' }, owner),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('NOT_OPEN');
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'checklist.review').get()).size).toBe(2);
    const entries = await expectDetailsApart(org, 'checklist.review', 'checklists.manage');
    expect(entries.map((e) => (e.after as { status: string }).status)).toContain('RETURNED');
  });

  it('one that names who reviews it waits only for those roles', async () => {
    const { checklistId } = await periodic(owner, { items: ITEMS.map((i) => ({ ...i, needsPhoto: false })), reviewRoles: ['FACILITY_MANAGER'] });
    const [row] = await dueRows(worker);
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: row.periodKey }, worker);
    await api('checklists-submit', { runId, answers: { i1: { answer: 'OK', note: '' }, i2: { answer: 'OK', note: '' }, i3: { answer: 'OK', note: '' } } }, worker);

    // A senior librarian reviews the branch's checklists, but not this one: it is not on their list or in their count.
    expect(await ask<{ toReview: number }>('checklists-counts', { branchId: cen }, seniorC)).toMatchObject({ toReview: 0 });
    expect((await ask<{ toReview: unknown[] }>('checklists-today', { branchId: cen }, seniorC)).toReview).toEqual([]);
    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, seniorC))).toBe('FORBIDDEN');

    await give(librarian, ['LIBRARIAN', 'FACILITY_MANAGER'], [cen]);
    expect(await ask<{ toReview: number }>('checklists-counts', { branchId: cen }, librarian)).toMatchObject({ toReview: 1 });
    expect((await ask<{ toReview: { runId: string }[] }>('checklists-today', { branchId: cen }, librarian)).toReview.map((r) => r.runId)).toEqual([runId]);
    expect(await api('checklists-review', { runId, decision: 'ACCEPT' }, librarian)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('sent by two people at once: one sending counts, one task', async () => {
    const { checklistId } = await periodic(owner, { review: false, items: [{ label: 'Rodent bait stations checked', needsPhoto: false }] });
    const [row] = await dueRows(worker);
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: row.periodKey }, worker);
    const answers = { i1: { answer: 'NOT_OK', note: 'Empty' } };
    const results = await Promise.allSettled([api('checklists-submit', { runId, answers }, worker), api('checklists-submit', { runId, answers }, librarian)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('CHECKLIST_SUBMITTED');
    expect((await db.collection(`orgs/${org}/upkeepTasks`).get()).size).toBe(1);
    expect((await summary(cen))?.days[TODAY]).toMatchObject({ onTime: 1 });
    // Not reviewed: sent is final, and nobody is asked to review it.
    expect(await failure(api('checklists-review', { runId, decision: 'ACCEPT' }, seniorC))).toBe('NOT_OPEN');
    expect(await notices(seniorC, 'checklist.toReview')).toHaveLength(0);
  });

  it('with Facility tasks off at the branch, the Not OK answers stay on the checklist alone', async () => {
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { upkeep: 'OFF' } });
    const { checklistId } = await periodic(owner, { review: false, items: [{ label: 'Rodent bait stations checked', needsPhoto: false }] });
    const [row] = await dueRows(worker);
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: row.periodKey }, worker);
    const sent = await api<{ task: unknown }>('checklists-submit', { runId, answers: { i1: { answer: 'NOT_OK', note: 'Empty' } } }, worker);
    expect(sent.task).toBeNull();
    expect((await db.collection(`orgs/${org}/upkeepTasks`).get()).size).toBe(0);
  });
});

describe('late within the grace days, missed after, and the compliance score', () => {
  it('a day still in its grace days is filled in late; days past them are missed once; the score is read from the summary', async () => {
    const { checklistId } = await periodic(owner, { name: 'Washrooms', frequency: 'DAILY', graceDays: 1, review: false, category: null, items: [{ label: 'Washrooms cleaned', needsPhoto: false }] });
    await startedOn(checklistId, daysAgo(3));
    const rows = (await dueRows(worker)).filter((r) => r.checklistId === checklistId);
    expect(rows.map((r) => [r.day, r.lastDay, r.status, r.late])).toEqual([
      [daysAgo(1), TODAY, 'NOT_STARTED', true],
      [TODAY, daysFrom(1), 'NOT_STARTED', false],
    ]);
    expect(await ask<{ toFill: number; toFillSince: string }>('checklists-counts', { branchId: cen }, worker)).toMatchObject({ toFill: 2, toFillSince: daysAgo(1) });
    // Past its last day: never started again.
    expect(await failure(api('checklists-startPeriod', { branchId: cen, checklistId, periodKey: daysAgo(2) }, worker))).toBe('CHECKLIST_NOT_TODAY');

    const answers = { i1: { answer: 'OK', note: '' } };
    const late = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: daysAgo(1) }, worker);
    expect(await api('checklists-submit', { runId: late.runId, answers }, worker)).toMatchObject({ status: 'SUBMITTED', late: true, task: null });
    const onTime = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: TODAY }, worker);
    expect(await api('checklists-submit', { runId: onTime.runId, answers }, worker)).toMatchObject({ late: false });

    // A run started long ago and left open past its last day is missed too, whenever the job runs.
    await db.doc(`orgs/${org}/checklistRuns/${checklistId}__${cen}__${daysAgo(20)}`).set({
      branchId: cen,
      scheduleId: null,
      checklistId,
      name: 'Washrooms',
      kind: 'CUSTOM',
      day: daysAgo(20),
      dueBy: null,
      frequency: 'DAILY',
      periodKey: daysAgo(20),
      periodLabel: daysAgo(20),
      periodStart: daysAgo(20),
      lastDay: daysAgo(19),
      items: [{ key: 'i1', label: 'Washrooms cleaned', needsPhoto: false }],
      photos: {},
      photoCount: 0,
      answers: null,
      status: 'OPEN',
      late: false,
      startedBy: { uid: worker.uid, name: 'Worker' },
      submittedBy: null,
      submittedAt: null,
    });
    const gate = jobGate('checklists');
    expect(await recordPeriods(org, gate)).toBe(3);
    expect(await recordPeriods(org, gate)).toBe(0);
    expect((await run(`${checklistId}__${cen}__${daysAgo(3)}`)).status).toBe('MISSED');
    expect((await run(`${checklistId}__${cen}__${daysAgo(2)}`)).status).toBe('MISSED');
    expect((await run(`${checklistId}__${cen}__${daysAgo(20)}`)).status).toBe('MISSED');
    expect(await failure(api('checklists-submit', { runId: `${checklistId}__${cen}__${daysAgo(2)}`, answers }, worker))).toBe('CHECKLIST_SUBMITTED');
    expect(await notices(seniorC, 'checklist.missed')).toHaveLength(1);
    expect(await notices(worker, 'checklist.missed')).toHaveLength(0);
    const entries = await expectDetailsApart(org, 'checklist.missed', 'checklists.manage');
    expect(entries).toHaveLength(3);

    type Row = { branchId: string; onTime: number; late: number; missed: number; score: number | null; unattested: number | null };
    const table = await ask<{ branches: Row[] }>('checklists-compliance', { days: 30 }, owner);
    expect(table.branches.find((b) => b.branchId === cen)).toMatchObject({ onTime: 1, late: 1, missed: 3, score: 20, unattested: 0 });
    expect(table.branches.find((b) => b.branchId === nth)).toMatchObject({ onTime: 0, late: 0, missed: 0, score: null });
    const ofC = await ask<{ branches: Row[] }>('checklists-compliance', { days: 30 }, seniorC);
    expect(ofC.branches.map((b) => b.branchId)).toEqual([cen]);
    expect(await failure(ask('checklists-compliance', { days: 30 }, worker))).toBe('FORBIDDEN');
    expect(await failure(ask('checklists-compliance', { days: 45 }, owner))).toBe('INVALID_INPUT');
    const drill = await ask<{ checklists: { checklistId: string; name: string; missed: number; score: number }[] }>('checklists-complianceBranch', { branchId: cen, days: 90 }, seniorC);
    expect(drill.checklists).toEqual([expect.objectContaining({ checklistId, name: 'Washrooms', onTime: 1, late: 1, missed: 3, score: 20 })]);
    expect(await failure(ask('checklists-complianceBranch', { branchId: cen, days: 30 }, seniorN))).toBe('FORBIDDEN');
  });

  it('tells those who fill it in on the morning a weekly checklist falls due, once', async () => {
    const { checklistId } = await periodic(owner, {
      name: 'Book drop',
      frequency: 'WEEKLY',
      graceDays: 2,
      review: false,
      category: null,
      fillRoles: ['EMPLOYEE'],
      items: [{ label: 'Book drop emptied', needsPhoto: false }],
    });
    await startedOn(checklistId, daysAgo(14));
    // Every day open: the week's due day is its Sunday.
    const sunday = daysFrom((7 - new Date(`${TODAY}T00:00:00Z`).getUTCDay()) % 7);
    const morning = new Date(`${sunday}T03:30:00Z`);
    const gate = jobGate('checklists');
    await recordPeriods(org, gate, morning);
    await recordPeriods(org, gate, morning);
    expect(await notices(worker, 'checklist.due')).toHaveLength(1);
    expect(await notices(librarian, 'checklist.due')).toHaveLength(0);
    expect(await notices(rider, 'checklist.due')).toHaveLength(0);
  });
});

describe('where and since when a checklist counts', () => {
  const DAILY = { name: 'Washrooms', frequency: 'DAILY', review: false, category: null, items: [{ key: 'i1', label: 'Washrooms cleaned', needsPhoto: false }] };
  const days = (rows: DueRow[], checklistId: string) => rows.filter((r) => r.checklistId === checklistId).map((r) => r.day);
  const morningOf = (day: string) => new Date(`${day}T03:30:00Z`);
  const runsOfBranch = async (branchId: string) => (await db.collection(`orgs/${org}/checklistRuns`).where('branchId', '==', branchId).get()).docs.map((d) => d.data());

  it('a branch opened or brought back after an every-branch checklist started asks for nothing due before, and misses nothing then', async () => {
    const { checklistId } = await periodic(owner, { ...DAILY, graceDays: 1, branches: ['*'] });
    await startedOn(checklistId, daysAgo(10));
    const sth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'STH', name: 'South', address, contact })).branchId;
    const wst = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'WST', name: 'West', address, contact })).branchId;
    await db.doc(`orgs/${org}/branches/${wst}`).update({ createdAt: Timestamp.fromDate(new Date(Date.now() - 400 * 86_400_000)) });
    await call(branches.archive, sa, { orgId: org, branchId: wst, reason: 'Closed for repairs' });
    await call(branches.restore, sa, { orgId: org, branchId: wst, reason: 'Open again after repairs' });

    expect(days(await dueRows(owner, cen), checklistId)).toEqual([daysAgo(1), TODAY]);
    expect(days(await dueRows(owner, sth), checklistId)).toEqual([TODAY]);
    expect(days(await dueRows(owner, wst), checklistId)).toEqual([TODAY]);
    expect(await refusal(api('checklists-startPeriod', { branchId: sth, checklistId, periodKey: daysAgo(1) }, owner))).toEqual({
      reason: 'CHECKLIST_NOT_TODAY',
      message: 'This checklist is not open for that period now.',
    });

    // The morning job: the week before at the branches open all along, nothing at the new one or the one brought back.
    expect(await recordPeriods(org, jobGate('checklists'))).toBe(14);
    expect(await runsOfBranch(sth)).toEqual([]);
    expect(await runsOfBranch(wst)).toEqual([]);
    expect(await summary(sth)).toBeUndefined();
    expect(await summary(wst)).toBeUndefined();
    expect((await runsOfBranch(cen)).filter((r) => r.status === 'MISSED')).toHaveLength(7);
    expect((await runsOfBranch(nth)).filter((r) => r.status === 'MISSED')).toHaveLength(7);
  });

  it('with Branch checklists off at a branch, nothing due until they are switched on again is asked for or missed there', async () => {
    const { checklistId } = await periodic(owner, { ...DAILY, graceDays: 1, branches: [cen, nth] });
    await startedOn(checklistId, daysAgo(10));
    // A job reads the switches once per run: each run here gets its own gate.
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { checklists: 'OFF' } });
    expect(await noteSwitchedOff(org, jobGate('checklists'))).toBe(1);
    expect(await summary(cen)).toMatchObject({ lastOffDay: TODAY });
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { checklists: 'ON' } });
    expect(await noteSwitchedOff(org, jobGate('checklists'))).toBe(0);

    expect(days(await dueRows(worker, cen), checklistId)).toEqual([TODAY]);
    expect(days(await dueRows(seniorN, nth), checklistId)).toEqual([daysAgo(1), TODAY]);
    expect(await failure(api('checklists-startPeriod', { branchId: cen, checklistId, periodKey: daysAgo(1) }, worker))).toBe('CHECKLIST_NOT_TODAY');
    expect(await recordPeriods(org, jobGate('checklists'))).toBe(7);
    expect(await runsOfBranch(cen)).toEqual([]);
    expect(await runsOfBranch(nth)).toHaveLength(7);
  });

  it('a branch added to a checklist starts that day; the branches it ran at keep their periods in grace, and miss them after', async () => {
    const { checklistId } = await periodic(owner, { ...DAILY, graceDays: 3, branches: [cen] });
    await startedOn(checklistId, daysAgo(6));
    expect(days(await dueRows(worker, cen), checklistId)).toEqual([daysAgo(3), daysAgo(2), daysAgo(1), TODAY]);

    await periodic(owner, { ...DAILY, checklistId, graceDays: 3, branches: [cen, nth] });
    expect((await db.doc(`orgs/${org}/checklistTemplates/${checklistId}`).get()).data()).toMatchObject({ activeFrom: daysAgo(6), branchFrom: { [cen]: daysAgo(6), [nth]: TODAY } });
    expect(days(await dueRows(worker, cen), checklistId)).toEqual([daysAgo(3), daysAgo(2), daysAgo(1), TODAY]);
    expect(days(await dueRows(seniorN, nth), checklistId)).toEqual([TODAY]);
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: daysAgo(2) }, worker);
    expect(await api('checklists-submit', { runId, answers: { i1: { answer: 'OK', note: '' } } }, worker)).toMatchObject({ status: 'SUBMITTED', late: true });

    // Every branch from now on: the one it ran at keeps its day, the others start today.
    await periodic(owner, { ...DAILY, checklistId, graceDays: 3, branches: ['*'] });
    expect((await db.doc(`orgs/${org}/checklistTemplates/${checklistId}`).get()).get('branchFrom')).toEqual({ [cen]: daysAgo(6), [nth]: TODAY, '*': TODAY });
    expect(days(await dueRows(worker, cen), checklistId)).toEqual([daysAgo(3), daysAgo(2), daysAgo(1), TODAY]);

    // Tomorrow morning: the days before at Central whose grace days ended are missed (not the one sent); none at North.
    expect(await recordPeriods(org, jobGate('checklists'), morningOf(daysFrom(1)))).toBe(4);
    expect((await run(`${checklistId}__${cen}__${daysAgo(3)}`)).status).toBe('MISSED');
    expect((await run(`${checklistId}__${cen}__${daysAgo(2)}`)).status).toBe('SUBMITTED');
    expect(await runsOfBranch(nth)).toEqual([]);
  });

  it('new grace days move the last day of a period started and not sent; the job goes by the run’s own last day', async () => {
    const { checklistId } = await periodic(owner, { ...DAILY, graceDays: 1, branches: [cen] });
    await startedOn(checklistId, daysAgo(3));
    const { runId } = await api<{ runId: string }>('checklists-startPeriod', { branchId: cen, checklistId, periodKey: daysAgo(1) }, worker);
    expect((await run(runId)).lastDay).toBe(TODAY);

    // Fewer grace days: its last day was yesterday, so it is no longer taken.
    await periodic(owner, { ...DAILY, checklistId, graceDays: 0, branches: [cen] });
    expect((await run(runId)).lastDay).toBe(daysAgo(1));
    expect(await failure(api('checklists-save', { runId, answers: { i1: { answer: 'OK', note: '' } } }, worker))).toBe('CHECKLIST_NOT_TODAY');

    // More: it is taken until its new last day, shown on the list, and not missed before it.
    await periodic(owner, { ...DAILY, checklistId, graceDays: 3, branches: [cen] });
    expect((await run(runId)).lastDay).toBe(daysFrom(2));
    expect((await dueRows(worker)).find((r) => r.runId === runId)).toMatchObject({ status: 'OPEN', lastDay: daysFrom(2) });
    const gate = jobGate('checklists');
    expect(await recordPeriods(org, gate, morningOf(daysFrom(1)))).toBe(1);
    expect((await run(runId)).status).toBe('OPEN');
    expect((await run(`${checklistId}__${cen}__${daysAgo(3)}`)).status).toBe('MISSED');

    // A run whose own last day is still ahead is not missed, whatever the checklist's grace days now say.
    await db.doc(`orgs/${org}/checklistRuns/${runId}`).update({ lastDay: daysFrom(5) });
    await db.doc(`orgs/${org}/checklistTemplates/${checklistId}`).update({ graceDays: 0 });
    expect(await recordPeriods(org, gate, morningOf(daysFrom(3)))).toBe(4);
    expect((await run(runId)).status).toBe('OPEN');
    expect(await recordPeriods(org, gate, morningOf(daysFrom(6)))).toBeGreaterThan(0);
    expect((await run(runId)).status).toBe('MISSED');
  });

  it('a period key of another shape is refused in plain words before anything is read', async () => {
    const { checklistId } = await periodic(owner, { ...DAILY, graceDays: 1, branches: [cen] });
    for (const periodKey of ['ab/cd', '2026-12-24/x', '../2026', '2026-Q5', 'Z2026']) {
      expect(await refusal(api('checklists-startPeriod', { branchId: cen, checklistId, periodKey }, worker))).toEqual({
        reason: 'INVALID_INPUT',
        message: 'Period key: That period is not one of this checklist’s.',
      });
    }
  });
});
