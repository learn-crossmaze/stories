import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { recordMissed } from '../../src/checklists/reminders.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Branch checklists (docs/BRANCH_OPS.md §2): templates (the organization's and a branch's own), each branch's
 * schedules, today's runs started and filled in by the person on duty (OK, Not OK or N/A with a note, a
 * photo where asked), submitted once and never changed, late ones marked, missed days recorded by the morning job and
 * the history for those who set them. Who may, who may not, another branch, refusals in plain words, replays, wrong
 * states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser, rider: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const NOT_TODAY = WEEKDAYS[(new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 1) % 7];
const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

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
const photo = { fileName: 'shutter.png', content: PNG };

const ITEMS = [
  { label: 'Lights and fans switched on', needsPhoto: false },
  { label: 'Reading area clean', needsPhoto: true },
];
const template = (by: TestUser, over: Record<string, unknown> = {}) =>
  api<{ checklistId: string }>('checklists-saveTemplate', { checklistId: null, branchId: cen, name: 'Opening', kind: 'OPENING', items: ITEMS, ...over }, by);
const schedule = (checklistId: string, by: TestUser = seniorC, over: Record<string, unknown> = {}) =>
  api<{ scheduleId: string }>('checklists-saveSchedule', { branchId: cen, scheduleId: null, checklistId, frequency: 'DAILY', dueBy: '23:59', ...over }, by);
const run = async (id: string) => (await db.doc(`orgs/${org}/checklistRuns/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());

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
});

describe('templates and schedules', () => {
  it('a branch keeps its own templates, the organization its shared ones; each set by those who may', async () => {
    const own = await template(seniorC);
    expect(await failure(template(seniorC, { branchId: null }))).toBe('FORBIDDEN');
    expect(await failure(template(librarian))).toBe('FORBIDDEN');
    expect(await failure(template(seniorN))).toBe('FORBIDDEN');
    const shared = await template(owner, { branchId: null, name: 'Monthly safety', kind: 'MONTHLY_SAFETY' });
    const atCen = await ask<{ templates: { checklistId: string; items: { key: string }[] }[]; standard: Record<string, unknown[]> }>('checklists-templates', { branchId: cen }, seniorC);
    expect(atCen.templates.map((t) => t.checklistId).sort()).toEqual([own.checklistId, shared.checklistId].sort());
    expect(atCen.standard.OPENING.length).toBeGreaterThan(0);
    const atNth = await ask<{ templates: { checklistId: string }[] }>('checklists-templates', { branchId: nth }, seniorN);
    expect(atNth.templates.map((t) => t.checklistId)).toEqual([shared.checklistId]);
    expect(await failure(ask('checklists-templates', { branchId: cen }, librarian))).toBe('FORBIDDEN');

    // Items keep their keys when the template changes, so answers keep their item.
    const before = (await db.doc(`orgs/${org}/checklistTemplates/${own.checklistId}`).get()).get('items') as { key: string; label: string }[];
    expect(before.map((i) => i.key)).toEqual(['i1', 'i2']);
    await template(seniorC, {
      checklistId: own.checklistId,
      items: [
        { key: 'i2', label: 'Reading area clean', needsPhoto: true },
        { label: 'Returns box emptied', needsPhoto: false },
      ],
    });
    const after = (await db.doc(`orgs/${org}/checklistTemplates/${own.checklistId}`).get()).get('items') as { key: string; label: string }[];
    expect(after.map((i) => [i.key, i.label])).toEqual([
      ['i2', 'Reading area clean'],
      ['i3', 'Returns box emptied'],
    ]);
    expect(await failure(template(seniorN, { checklistId: own.checklistId, branchId: cen }))).toBe('FORBIDDEN');
    const entries = await expectDetailsApart(org, 'checklist.saveTemplate', 'checklists.manage');
    expect(entries).toHaveLength(3);
  });

  it('a schedule says how often and by when; a template on a schedule is not archived', async () => {
    const { checklistId } = await template(seniorC);
    expect(await refusal(schedule(checklistId, seniorC, { frequency: 'WEEKLY' }))).toEqual({ reason: 'INVALID_INPUT', message: 'Weekdays: Choose the days of the week.' });
    expect(await failure(schedule(checklistId, seniorC, { frequency: 'MONTHLY', monthDay: 31 }))).toBe('INVALID_INPUT');
    expect(await failure(schedule(checklistId, seniorN))).toBe('FORBIDDEN');
    expect(await failure(schedule(checklistId, librarian))).toBe('FORBIDDEN');
    const { scheduleId } = await schedule(checklistId);
    expect((await db.doc(`orgs/${org}/checklistSchedules/${scheduleId}`).get()).data()).toMatchObject({ branchId: cen, frequency: 'DAILY', status: 'ACTIVE', activeFrom: TODAY });
    // North can't put Central's own template on its schedule.
    expect(await refusal(api('checklists-saveSchedule', { branchId: nth, scheduleId: null, checklistId, frequency: 'DAILY', dueBy: '10:00' }, seniorN))).toEqual({
      reason: 'INVALID_INPUT',
      message: 'Choose one of the checklists for this branch.',
    });
    expect(await refusal(api('checklists-archiveTemplate', { checklistId }, seniorC))).toEqual({
      reason: 'RECORD_IN_USE',
      message: 'A branch still has this checklist on its schedule. Pause or change that schedule first.',
    });
    await schedule(checklistId, seniorC, { scheduleId, status: 'PAUSED' });
    await api('checklists-archiveTemplate', { checklistId }, seniorC);
    expect((await db.doc(`orgs/${org}/checklistTemplates/${checklistId}`).get()).get('status')).toBe('ARCHIVED');
    expect(await failure(api('checklists-archiveTemplate', { checklistId }, seniorC))).toBe('NOT_OPEN');
    await expectDetailsApart(org, 'checklist.saveSchedule', 'checklists.manage');
    await expectDetailsApart(org, 'checklist.archiveTemplate', 'checklists.manage');
  });
});

describe("filling in today's checklist", () => {
  it('is started by the person on duty, every item answered with the photos asked for, and never changed after', async () => {
    const { checklistId } = await template(seniorC);
    const { scheduleId } = await schedule(checklistId);
    const today = await ask<{ checklists: { scheduleId: string; status: string; runId: string }[]; counts: { due: number } }>('checklists-today', { branchId: cen }, worker);
    expect(today.checklists).toEqual([expect.objectContaining({ scheduleId, status: 'NOT_STARTED' })]);
    expect(await failure(ask('checklists-today', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(ask('checklists-today', { branchId: cen }, rider))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    const started = await api<{ runId: string; started: boolean }>('checklists-start', { scheduleId }, worker, requestId);
    expect(started).toEqual({ runId: `${scheduleId}__${TODAY}`, started: true });
    expect(await api('checklists-start', { scheduleId }, worker, requestId)).toEqual(started);
    // Started again by someone else: the same run.
    expect(await api('checklists-start', { scheduleId }, librarian)).toEqual({ runId: started.runId, started: false });
    expect(await failure(api('checklists-start', { scheduleId }, seniorN))).toBe('FORBIDDEN');
    const { runId } = started;
    expect(await run(runId)).toMatchObject({ status: 'OPEN', day: TODAY, items: [{ key: 'i1' }, { key: 'i2', needsPhoto: true }], startedBy: { uid: worker.uid } });

    const answers = { i1: { answer: 'OK', note: '' }, i2: { answer: 'OK', note: '' } };
    expect(await refusal(api('checklists-submit', { runId, answers: { i1: answers.i1 } }, worker))).toEqual({ reason: 'CHECKLIST_INCOMPLETE', message: 'Answer “Reading area clean”.' });
    expect(await refusal(api('checklists-submit', { runId, answers: { ...answers, i1: { answer: 'NOT_OK', note: '' } } }, worker))).toEqual({
      reason: 'CHECKLIST_INCOMPLETE',
      message: 'Say what you found for “Lights and fans switched on”.',
    });
    expect(await refusal(api('checklists-submit', { runId, answers }, worker))).toEqual({ reason: 'CHECKLIST_INCOMPLETE', message: 'Add the photo for “Reading area clean”.' });
    expect(await failure(api('checklists-savePhoto', { runId, itemKey: 'i9', photo }, worker))).toBe('INVALID_INPUT');
    expect(await failure(api('checklists-savePhoto', { runId, itemKey: 'i2', photo }, seniorN))).toBe('FORBIDDEN');
    const saved = await api<{ photoId: string }>('checklists-savePhoto', { runId, itemKey: 'i2', photo }, worker);
    expect((await run(runId)).photos).toEqual({ i2: saved.photoId });

    const sent = await api<{ status: string; late: boolean; notOk: number }>(
      'checklists-submit',
      { runId, answers: { ...answers, i1: { answer: 'NOT_OK', note: 'Fuse blown, electrician called' } } },
      worker,
    );
    expect(sent).toMatchObject({ status: 'SUBMITTED', late: false, notOk: 1 });
    expect(await run(runId)).toMatchObject({
      status: 'SUBMITTED',
      submittedBy: { uid: worker.uid },
      answers: { i1: { answer: 'NOT_OK', note: 'Fuse blown, electrician called' }, i2: { answer: 'OK' } },
    });
    // Nothing changes after it is submitted.
    expect(await refusal(api('checklists-submit', { runId, answers }, librarian))).toEqual({
      reason: 'CHECKLIST_SUBMITTED',
      message: 'This checklist was already sent. It changes only if a reviewer sends it back.',
    });
    expect(await failure(api('checklists-savePhoto', { runId, itemKey: 'i2', photo }, worker))).toBe('CHECKLIST_SUBMITTED');

    const got = await ask<{ canFill: boolean; photos: { itemKey: string }[] }>('checklists-run', { runId }, seniorC);
    expect(got).toMatchObject({ canFill: false, photos: [{ itemKey: 'i2' }] });
    expect(await ask('checklists-photo', { runId, photoId: saved.photoId }, librarian)).toEqual({ fileName: 'shutter.png', contentType: 'image/png', content: PNG });
    expect(await failure(ask('checklists-run', { runId }, seniorN))).toBe('FORBIDDEN');
    const [entry] = await expectDetailsApart(org, 'checklist.submit', 'checklists.manage');
    expect(entry).toMatchObject({ before: { status: 'OPEN' }, after: { status: 'SUBMITTED', notOk: 1 } });
  });

  it('is only filled in on a day it is due; after its time it is late', async () => {
    const { checklistId } = await template(seniorC, { items: [{ label: 'Shutter down and locked', needsPhoto: false }] });
    const weekly = await schedule(checklistId, seniorC, { frequency: 'WEEKLY', weekdays: [NOT_TODAY] });
    expect(await refusal(api('checklists-start', { scheduleId: weekly.scheduleId }, worker))).toEqual({ reason: 'CHECKLIST_NOT_TODAY', message: 'This checklist is not due today.' });
    const early = await schedule(checklistId, seniorC, { dueBy: '00:00' });
    const { runId } = await api<{ runId: string }>('checklists-start', { scheduleId: early.scheduleId }, worker);
    const today = await ask<{ counts: { due: number; late: number } }>('checklists-today', { branchId: cen }, seniorC);
    expect(today.counts).toMatchObject({ due: 1, late: 1 });
    expect(await api('checklists-submit', { runId, answers: { i1: { answer: 'OK', note: '' } } }, worker)).toMatchObject({ status: 'SUBMITTED', late: true });
  });

  it('submitted by two people at once: one submission counts', async () => {
    const { checklistId } = await template(seniorC, { items: [{ label: 'Shutter down and locked', needsPhoto: false }] });
    const { scheduleId } = await schedule(checklistId);
    const { runId } = await api<{ runId: string }>('checklists-start', { scheduleId }, worker);
    const answers = { i1: { answer: 'OK', note: '' } };
    const results = await Promise.allSettled([api('checklists-submit', { runId, answers }, worker), api('checklists-submit', { runId, answers }, librarian)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('CHECKLIST_SUBMITTED');
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'checklist.submit').get()).size).toBe(1);
  });
});

describe('missed days and the history', () => {
  it('records days that ended without the checklist as missed, tells those who set them once, and lists them', async () => {
    const { checklistId } = await template(seniorC, { items: [{ label: 'Shutter down and locked', needsPhoto: false }] });
    const { scheduleId } = await schedule(checklistId);
    await db.doc(`orgs/${org}/checklistSchedules/${scheduleId}`).update({ activeFrom: daysAgo(2) });
    // One of the two days was started but not submitted; the other never started.
    await db.doc(`orgs/${org}/checklistRuns/${scheduleId}__${daysAgo(1)}`).set({
      branchId: cen,
      scheduleId,
      checklistId,
      name: 'Opening',
      kind: 'OPENING',
      day: daysAgo(1),
      dueBy: '23:59',
      items: [{ key: 'i1', label: 'Shutter down and locked', needsPhoto: false }],
      photos: {},
      photoCount: 0,
      answers: null,
      status: 'OPEN',
      late: false,
      startedBy: { uid: worker.uid, name: 'Worker' },
      submittedBy: null,
      submittedAt: null,
    });
    // An earlier day can't be filled in any more.
    expect(await failure(api('checklists-submit', { runId: `${scheduleId}__${daysAgo(1)}`, answers: { i1: { answer: 'OK', note: '' } } }, worker))).toBe('CHECKLIST_NOT_TODAY');
    const gate = jobGate('checklists');
    expect(await recordMissed(org, gate)).toBe(2);
    expect(await recordMissed(org, gate)).toBe(0);
    expect((await run(`${scheduleId}__${daysAgo(1)}`)).status).toBe('MISSED');
    expect((await run(`${scheduleId}__${daysAgo(2)}`)).status).toBe('MISSED');
    expect((await db.doc(`orgs/${org}/checklistRuns/${scheduleId}__${daysAgo(3)}`).get()).exists).toBe(false);
    expect(await notices(seniorC, 'checklist.missed')).toHaveLength(1);
    expect(await notices(seniorN, 'checklist.missed')).toHaveLength(0);
    expect(await notices(worker, 'checklist.missed')).toHaveLength(0);
    expect(await failure(api('checklists-submit', { runId: `${scheduleId}__${daysAgo(1)}`, answers: { i1: { answer: 'OK', note: '' } } }, worker))).toBe('CHECKLIST_SUBMITTED');

    const flagged = await ask<{ runs: { runId: string; status: string }[] }>('checklists-history', { branchId: cen, flagged: true }, seniorC);
    expect(flagged.runs.map((r) => r.status)).toEqual(['MISSED', 'MISSED']);
    expect(await failure(ask('checklists-history', { branchId: cen }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('checklists-history', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    const today = await ask<{ counts: { flagged: number } }>('checklists-today', { branchId: cen }, seniorC);
    expect(today.counts.flagged).toBe(2);
    const entries = await expectDetailsApart(org, 'checklist.missed', 'checklists.manage');
    expect(entries).toHaveLength(2);
  });

  // Review 2026-12-20: past days are judged by the schedule as it is now, so an edit of when it is due starts afresh,
  // and a run started on a day that has passed is missed even when the schedule no longer has that day.
  it('a schedule changed to more days does not count the earlier days as missed; a run left open is missed whatever the schedule says now', async () => {
    const { checklistId } = await template(seniorC, { items: [{ label: 'Shutter down and locked', needsPhoto: false }] });
    const weekly = await schedule(checklistId, seniorC, { frequency: 'WEEKLY', weekdays: [NOT_TODAY] });
    await db.doc(`orgs/${org}/checklistSchedules/${weekly.scheduleId}`).update({ activeFrom: daysAgo(10) });
    // Only its time changes: when it is due stays, and so does the day it counts from.
    await schedule(checklistId, seniorC, { scheduleId: weekly.scheduleId, frequency: 'WEEKLY', weekdays: [NOT_TODAY], dueBy: '22:00' });
    expect((await db.doc(`orgs/${org}/checklistSchedules/${weekly.scheduleId}`).get()).get('activeFrom')).toBe(daysAgo(10));
    await schedule(checklistId, seniorC, { scheduleId: weekly.scheduleId, frequency: 'DAILY' });
    expect((await db.doc(`orgs/${org}/checklistSchedules/${weekly.scheduleId}`).get()).get('activeFrom')).toBe(TODAY);

    // A second schedule had yesterday's run started, then was paused (so yesterday is no longer due by it).
    const other = await schedule(checklistId);
    await db.doc(`orgs/${org}/checklistSchedules/${other.scheduleId}`).update({ activeFrom: daysAgo(5) });
    await db.doc(`orgs/${org}/checklistRuns/${other.scheduleId}__${daysAgo(1)}`).set({
      branchId: cen,
      scheduleId: other.scheduleId,
      checklistId,
      name: 'Closing',
      kind: 'CLOSING',
      day: daysAgo(1),
      dueBy: '23:59',
      items: [{ key: 'i1', label: 'Shutter down and locked', needsPhoto: false }],
      photos: {},
      photoCount: 0,
      answers: null,
      status: 'OPEN',
      late: false,
      startedBy: { uid: worker.uid, name: 'Worker' },
      submittedBy: null,
      submittedAt: null,
    });
    await schedule(checklistId, seniorC, { scheduleId: other.scheduleId, status: 'PAUSED' });

    expect(await recordMissed(org, jobGate('checklists'))).toBe(1);
    expect((await run(`${other.scheduleId}__${daysAgo(1)}`)).status).toBe('MISSED');
    const weeklyRuns = await db.collection(`orgs/${org}/checklistRuns`).where('scheduleId', '==', weekly.scheduleId).get();
    expect(weeklyRuns.size).toBe(0);
    expect(await notices(seniorC, 'checklist.missed')).toHaveLength(1);
  });
});
