import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { remindCirculars } from '../../src/circulars/reminders.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Policy circulars (docs/BRANCH_OPS.md §3): written and published by HR or the owners (organization-wide) to branches,
 * roles and departments with an optional PDF and an acknowledge-by date; read and acknowledged by those they are for
 * (who and when, for the version read); replaced by a new version that asks everyone again; withdrawn; reminders and
 * the report. Who may, who may not, another branch, refusals in plain words, replays, wrong states, the audit entries
 * and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, hr: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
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

const PDF = Buffer.from('%PDF-1.4\n% the leave policy\n').toString('base64');
const PDF2 = Buffer.from('%PDF-1.4\n% the leave policy, revised\n').toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const everyone = { branchIds: [], roles: [], departmentIds: [] };

interface Saved {
  circularId: string;
  status: string;
  version: number;
}
const save = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Saved>(
    'circulars-save',
    { circularId: null, title: 'Leave policy for 2027', body: 'From January, casual leave is credited monthly. Read the attached policy.', audience: everyone, ackBy: null, publish: true, ...over },
    by,
    requestId,
  );
const circular = async (id: string) => (await db.doc(`orgs/${org}/circulars/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const mine = (u: TestUser) => ask<{ circulars: { circularId: string; acknowledgedAt: string | null; replaced: boolean; version: number }[]; pending: number }>('circulars-mine', {}, u);
const ack = (u: TestUser, circularId: string, version: number, requestId?: string) => api<{ version: number }>('circulars-acknowledge', { circularId, version }, u, requestId);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, hr, seniorC, seniorN, librarian, worker, stranger] = await Promise.all(['owner', 'hr', 'slc', 'sln', 'lib', 'worker', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
});

describe('publishing a circular', () => {
  it('is for HR and the owners: a draft first, then published to everyone, who are told', async () => {
    expect(await failure(save(seniorC))).toBe('FORBIDDEN');
    expect(await failure(save(librarian))).toBe('FORBIDDEN');
    expect(await failure(save(stranger))).toBe('FORBIDDEN');
    // A Branch Owner of one branch only doesn't publish to the organization.
    const branchOwner = await createUser('bo@stories.test');
    await give(branchOwner, ['BRANCH_OWNER'], [cen]);
    expect(await failure(save(branchOwner))).toBe('FORBIDDEN');

    const draft = await save(hr, { publish: false });
    expect(draft).toMatchObject({ status: 'DRAFT', version: 0 });
    expect((await mine(librarian)).circulars).toEqual([]);
    expect(await failure(ask('circulars-read', { circularId: draft.circularId }, librarian))).toBe('NOT_FOUND');
    expect(await notices(librarian, 'circular.published')).toHaveLength(0);

    const requestId = randomUUID();
    const published = await save(hr, { circularId: draft.circularId }, requestId);
    expect(await save(hr, { circularId: draft.circularId }, requestId)).toEqual(published);
    expect(published).toMatchObject({ circularId: draft.circularId, status: 'PUBLISHED', version: 1 });
    expect(await circular(draft.circularId)).toMatchObject({ status: 'PUBLISHED', version: 1, publishedBy: { uid: hr.uid } });
    expect((await db.collection(`orgs/${org}/circulars/${draft.circularId}/versions`).get()).size).toBe(1);
    for (const u of [librarian, worker, seniorC, seniorN, owner]) expect(await notices(u, 'circular.published'), u.email).toHaveLength(1);
    expect(await notices(hr, 'circular.published')).toHaveLength(0);
    // A published circular doesn't go back to a draft.
    expect(await refusal(save(hr, { circularId: draft.circularId, publish: false }))).toEqual({
      reason: 'INVALID_INPUT',
      message: "A published circular can't go back to a draft. Withdraw it, or publish the change as a new version.",
    });
    expect(await refusal(save(hr, { ackBy: YESTERDAY }))).toEqual({ reason: 'INVALID_INPUT', message: "The acknowledge-by date can't be in the past." });

    const entries = await expectDetailsApart(org, 'circular.publish', 'circulars.publish');
    expect(entries[0]).toMatchObject({ entityType: 'circular', after: { status: 'PUBLISHED', version: 1 } });
    await expectDetailsApart(org, 'circular.save', 'circulars.publish');
  });

  it('goes only to the branches, roles and departments chosen', async () => {
    const north = await save(hr, { title: 'North opening hours', audience: { ...everyone, branchIds: [nth] } });
    const librarians = await save(hr, { title: 'Desk duty rota', audience: { ...everyone, roles: ['LIBRARIAN'] } });
    const dept = await db.collection(`orgs/${org}/departments`).add({ name: 'Delivery', status: 'ACTIVE' });
    const workerEmployee = (await db.collection(`orgs/${org}/employees`).where('uid', '==', worker.uid).get()).docs[0];
    await workerEmployee.ref.update({ departmentId: dept.id });
    const delivery = await save(hr, { title: 'Bike safety', audience: { ...everyone, departmentIds: [dept.id] } });
    expect(await failure(save(hr, { audience: { ...everyone, branchIds: ['nowhere'] } }))).toBe('INVALID_INPUT');

    const ids = async (u: TestUser) => (await mine(u)).circulars.map((c) => c.circularId).sort();
    expect(await ids(seniorN)).toEqual([north.circularId]);
    expect(await ids(librarian)).toEqual([librarians.circularId]);
    expect(await ids(worker)).toEqual([delivery.circularId]);
    expect(await ids(seniorC)).toEqual([]);
    expect(await ids(owner)).toEqual([north.circularId]);
    expect(await refusal(ask('circulars-read', { circularId: north.circularId }, librarian))).toEqual({ reason: 'NOT_IN_AUDIENCE', message: "This circular isn't addressed to you." });
    expect(await failure(ack(librarian, north.circularId, 1))).toBe('NOT_IN_AUDIENCE');
    expect(await notices(librarian, 'circular.published')).toHaveLength(1);
    expect(await notices(worker, 'circular.published')).toHaveLength(1);
    expect(await notices(seniorC, 'circular.published')).toHaveLength(0);
    expect(await failure(ask('circulars-mine', {}, stranger))).toBe('FORBIDDEN');
  });

  it('keeps its PDF privately for those it is for; a replaced PDF goes, and only a PDF is taken', async () => {
    expect(await refusal(save(hr, { pdf: { fileName: 'policy.png', content: PNG } }))).toEqual({ reason: 'INVALID_INPUT', message: 'Attach a PDF.' });
    const { circularId } = await save(hr, { pdf: { fileName: 'leave-policy.pdf', content: PDF }, audience: { ...everyone, branchIds: [cen] } });
    const first = (await circular(circularId)).pdf.path as string;
    expect(first).toMatch(new RegExp(`^circulars/${org}/${circularId}/circular-[0-9a-f-]+\\.pdf$`));
    expect(await ask('circulars-pdf', { circularId }, librarian)).toEqual({ fileName: 'leave-policy.pdf', contentType: 'application/pdf', content: PDF });
    expect(await ask('circulars-pdf', { circularId }, hr)).toMatchObject({ content: PDF });
    expect(await failure(ask('circulars-pdf', { circularId }, seniorN))).toBe('NOT_FOUND');
    await save(hr, { circularId, pdf: { fileName: 'leave-policy-v2.pdf', content: PDF2 }, audience: { ...everyone, branchIds: [cen] } });
    expect((await bucket().file(first).exists())[0]).toBe(false);
    expect(await ask('circulars-pdf', { circularId }, librarian)).toMatchObject({ fileName: 'leave-policy-v2.pdf', content: PDF2 });
  });
});

describe('acknowledging a circular', () => {
  it('records who and when for the version read; a new version asks again', async () => {
    const { circularId } = await save(hr, { ackBy: TODAY });
    expect((await mine(librarian)).pending).toBe(1);
    expect(await failure(ack(librarian, circularId, 2))).toBe('CIRCULAR_REPLACED');
    const requestId = randomUUID();
    const first = await ack(librarian, circularId, 1, requestId);
    expect(await ack(librarian, circularId, 1, requestId)).toEqual(first);
    // Acknowledged again later: still the first time.
    expect((await ack(librarian, circularId, 1)).version).toBe(1);
    const record = (await db.doc(`orgs/${org}/circularAcks/${circularId}_${librarian.uid}`).get()).data()!;
    const employee = (await db.collection(`orgs/${org}/employees`).where('uid', '==', librarian.uid).get()).docs[0];
    expect(record).toMatchObject({ circularId, uid: librarian.uid, employeeId: employee.id, version: 1 });
    expect((await mine(librarian)).pending).toBe(0);
    expect(await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'circular.acknowledge').get()).toHaveProperty('size', 1);

    // Replaced: everyone acknowledges the new version.
    const v2 = await save(hr, { circularId, body: 'From January, casual leave is credited monthly, and unused leave lapses in March.' });
    expect(v2.version).toBe(2);
    const listed = await mine(librarian);
    expect(listed).toMatchObject({ pending: 1, circulars: [{ circularId, version: 2, acknowledgedAt: null, replaced: true }] });
    expect(await refusal(ack(librarian, circularId, 1))).toEqual({ reason: 'CIRCULAR_REPLACED', message: 'This circular was replaced by a newer version. Read the new one and acknowledge that.' });
    await ack(librarian, circularId, 2);
    expect((await db.doc(`orgs/${org}/circularAcks/${circularId}_${librarian.uid}`).get()).get('version')).toBe(2);
    await expectDetailsApart(org, 'circular.replace', 'circulars.publish');

    const report = await ask<{ rows: { uid: string; acknowledgedAt: string | null }[]; totals: { readers: number; acknowledged: number } }>('circulars-report', { circularId }, hr);
    expect(report.totals).toEqual({ readers: 6, acknowledged: 1 });
    expect(report.rows.find((r) => r.uid === librarian.uid)!.acknowledgedAt).not.toBeNull();
    expect(await failure(ask('circulars-report', { circularId }, seniorC))).toBe('FORBIDDEN');
    const list = await ask<{ circulars: { circularId: string; readers: number; acknowledged: number }[] }>('circulars-list', {}, owner);
    expect(list.circulars).toEqual([expect.objectContaining({ circularId, readers: 6, acknowledged: 1 })]);
  });

  it('acknowledged twice at once by the same person: one record', async () => {
    const { circularId } = await save(hr);
    const results = await Promise.allSettled([ack(worker, circularId, 1), ack(worker, circularId, 1)]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect((await db.collection(`orgs/${org}/circularAcks`).where('uid', '==', worker.uid).get()).size).toBe(1);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'circular.acknowledge').get()).size).toBe(1);
  });

  it('is not asked once withdrawn; a withdrawn circular is not published again', async () => {
    const { circularId } = await save(hr);
    expect(await failure(api('circulars-withdraw', { circularId, reason: 'Sent by mistake' }, seniorC))).toBe('FORBIDDEN');
    await api('circulars-withdraw', { circularId, reason: 'Sent by mistake' }, owner);
    expect((await circular(circularId)).status).toBe('WITHDRAWN');
    expect(await refusal(ack(librarian, circularId, 1))).toEqual({ reason: 'NOT_OPEN', message: 'This circular was withdrawn. There is nothing to acknowledge.' });
    expect((await mine(librarian)).circulars).toEqual([]);
    expect(await failure(api('circulars-withdraw', { circularId, reason: 'Again' }, owner))).toBe('NOT_OPEN');
    expect(await failure(save(hr, { circularId }))).toBe('NOT_OPEN');
    expect(await failure(api('circulars-remind', { circularId }, hr))).toBe('NOT_OPEN');
    const [entry] = await expectDetailsApart(org, 'circular.withdraw', 'circulars.publish');
    expect(entry).toMatchObject({ reason: 'Sent by mistake', after: { status: 'WITHDRAWN' } });
  });
});

describe('reminders', () => {
  it('remind those who have not acknowledged, near the date each morning and when HR asks', async () => {
    const { circularId } = await save(hr, { ackBy: TODAY, audience: { ...everyone, branchIds: [cen] } });
    await ack(librarian, circularId, 1);
    const gate = jobGate('circulars');
    const sent = await remindCirculars(org, gate);
    expect(sent).toBeGreaterThan(0);
    expect(await remindCirculars(org, gate)).toBe(0);
    expect(await notices(worker, 'circular.reminder')).toHaveLength(1);
    expect(await notices(librarian, 'circular.reminder')).toHaveLength(0);
    expect(await notices(seniorN, 'circular.reminder')).toHaveLength(0);
    expect(await failure(api('circulars-remind', { circularId }, librarian))).toBe('FORBIDDEN');
    await api('circulars-remind', { circularId }, hr);
    expect(await notices(worker, 'circular.reminder')).toHaveLength(2);
    expect(await notices(librarian, 'circular.reminder')).toHaveLength(0);
  });
});
