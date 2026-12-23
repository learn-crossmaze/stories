import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { remindEnding } from '../../src/assets/reminders.js';
import { db } from '../../src/core/firebase.js';
import { forgetModules, jobGate } from '../../src/core/modules.js';
import type { DeletePlan } from '../../src/core/recordDelete.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as hrDelete from '../../src/hr/delete.js';
import * as emp from '../../src/hr/employees.js';
import { type ExitItem } from '../../src/hr/resignations.js';
import * as resignations from '../../src/hr/resignations.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * The asset register (docs/BRANCH_OPS.md §4): assets tagged in the organization's series, handed to staff and taken
 * back with their condition, moved between branches, repaired and disposed of, their documents, the report and the
 * reminders before warranties and AMCs end; offboarding waits for assets still held, and deleting an employee added by
 * mistake knows about them. Who may, who may not, another branch, refusals in plain words, replays, wrong states, the
 * audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, hr: TestUser, finance: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, worker: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const inDays = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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

const PDF = Buffer.from('%PDF-1.4\n% an invoice\n').toString('base64');
const purchase = { date: '2026-04-01', priceMinor: 4500000, vendorId: null, vendorName: 'Probe Computers', invoiceNumber: 'PC-1001' };

interface Saved {
  assetId: string;
  tag: string;
}
const add = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Saved>('assets-save', { assetId: null, branchId: cen, name: 'Counter PC', category: 'PC', serial: 'SN-001', purchase, ...over }, by, requestId);
const asset = async (id: string) => (await db.doc(`orgs/${org}/assets/${id}`).get()).data()!;
const employeeOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
const handOut = (assetId: string, employeeId: string, by: TestUser = seniorC) => api('assets-handOut', { assetId, employeeId, condition: 'GOOD' }, by);
const takeBack = (assetId: string, by: TestUser = seniorC) => api('assets-return', { assetId, condition: 'FAIR', note: 'Scratched lid' }, by);
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const events = async (assetId: string) => (await db.collection(`orgs/${org}/assetEvents`).where('assetId', '==', assetId).get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, hr, finance, seniorC, seniorN, librarian, worker] = await Promise.all(['owner', 'hr', 'fin', 'slc', 'sln', 'lib', 'worker'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
});

describe('the register', () => {
  it('tags each asset in the organization’s series, for those who manage a branch’s assets; others see them', async () => {
    const requestId = randomUUID();
    const pc = await add(seniorC, {}, requestId);
    expect(await add(seniorC, {}, requestId)).toEqual(pc);
    expect(pc.tag).toBe('AST-00001');
    expect((await add(seniorN, { branchId: nth, name: 'Delivery bike', category: 'BIKE' })).tag).toBe('AST-00002');
    expect(await failure(add(librarian))).toBe('FORBIDDEN');
    expect(await failure(add(seniorN))).toBe('FORBIDDEN');
    expect(await failure(add(hr))).toBe('FORBIDDEN');
    expect(await asset(pc.assetId)).toMatchObject({ tag: 'AST-00001', branchId: cen, status: 'IN_STORE', holder: null, purchase: { priceMinor: 4500000, vendorName: 'Probe Computers' } });
    expect(await events(pc.assetId)).toEqual([expect.objectContaining({ kind: 'ADDED', by: expect.objectContaining({ uid: seniorC.uid }) })]);
    expect(await failure(add(seniorC, { purchase: { ...purchase, priceMinor: 12.5 } }))).toBe('INVALID_INPUT');

    // A vendor from purchasing gives its name.
    await db.doc(`orgs/${org}/vendors/ven_1`).set({ name: 'Bright Electronics', status: 'ACTIVE' });
    expect((await ask<{ vendors: { name: string }[] }>('assets-vendors', { branchId: cen }, seniorC)).vendors).toEqual([{ vendorId: 'ven_1', name: 'Bright Electronics' }]);
    await add(seniorC, { assetId: pc.assetId, purchase: { ...purchase, vendorId: 'ven_1', vendorName: '' }, warrantyUntil: '2027-04-01' });
    expect(await asset(pc.assetId)).toMatchObject({ tag: 'AST-00001', purchase: { vendorId: 'ven_1', vendorName: 'Bright Electronics' }, warrantyUntil: '2027-04-01' });
    // Its branch changes only by a move.
    expect(await failure(add(seniorC, { assetId: pc.assetId, branchId: nth }))).toBe('FORBIDDEN');
    expect(await failure(add(owner, { assetId: pc.assetId, branchId: nth }))).toBe('NOT_FOUND');

    const listed = await ask<{ manager: boolean; assets: { tag: string }[] }>('assets-list', { branchId: cen }, librarian);
    expect(listed).toMatchObject({ manager: false, assets: [{ tag: 'AST-00001' }] });
    expect(await failure(ask('assets-list', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(ask('assets-list', { branchId: cen }, worker))).toBe('FORBIDDEN');
    const [entry] = (await expectDetailsApart(org, 'asset.add', 'assets.view')).filter((e) => e.entityId === pc.assetId);
    expect(entry).toMatchObject({ after: { tag: 'AST-00001', name: 'Counter PC' } });
    await expectDetailsApart(org, 'asset.edit', 'assets.view');
  });

  it('keeps documents privately: added and removed by those who manage the assets, read by those who see them', async () => {
    const { assetId } = await add(seniorC);
    expect(await failure(api('assets-addDocument', { assetId, kind: 'INVOICE', file: { fileName: 'invoice.pdf', content: PDF } }, librarian))).toBe('FORBIDDEN');
    const { documentId } = await api<{ documentId: string }>('assets-addDocument', { assetId, kind: 'INVOICE', file: { fileName: 'invoice.pdf', content: PDF } }, seniorC);
    const doc = (await db.doc(`orgs/${org}/assets/${assetId}/attachments/${documentId}`).get()).data()!;
    expect(doc.path).toBe(`assets/${org}/${assetId}/${documentId}.pdf`);
    expect(await ask('assets-document', { assetId, documentId }, librarian)).toEqual({ fileName: 'invoice.pdf', contentType: 'application/pdf', content: PDF });
    expect(await failure(ask('assets-document', { assetId, documentId }, seniorN))).toBe('FORBIDDEN');
    expect((await asset(assetId)).documentCount).toBe(1);
    await api('assets-removeDocument', { assetId, documentId }, seniorC);
    expect(
      (
        await bucket()
          .file(doc.path as string)
          .exists()
      )[0],
    ).toBe(false);
    expect((await asset(assetId)).documentCount).toBe(0);
    await expectDetailsApart(org, 'asset.addDocument', 'assets.view');
    await expectDetailsApart(org, 'asset.removeDocument', 'assets.view');
  });
});

describe('handing out, moving, repairs and disposal', () => {
  it('hands an asset to someone at its branch and takes it back, with its condition; they are told', async () => {
    const { assetId } = await add(seniorC);
    const lib = await employeeOf(librarian);
    expect(await refusal(handOut(assetId, await employeeOf(seniorN)))).toEqual({ reason: 'INVALID_INPUT', message: 'This person works at another branch. Move the asset to their branch first.' });
    expect(await failure(handOut(assetId, lib, librarian))).toBe('FORBIDDEN');
    await handOut(assetId, lib);
    expect(await asset(assetId)).toMatchObject({ status: 'ASSIGNED', holder: { employeeId: lib, uid: librarian.uid, since: TODAY } });
    expect(await notices(librarian, 'asset.handedOut')).toHaveLength(1);
    expect(await refusal(handOut(assetId, await employeeOf(worker)))).toEqual({ reason: 'ASSET_BUSY', message: "This asset can't do that now: take it back first, or bring it back from repair." });
    expect(await failure(api('assets-move', { assetId, toBranchId: nth }, owner))).toBe('ASSET_BUSY');
    expect(await refusal(api('assets-dispose', { assetId, on: TODAY, reason: 'Broken screen' }, seniorC))).toEqual({ reason: 'ASSET_BUSY', message: 'Someone has this asset. Take it back first.' });
    expect(await failure(api('assets-repair', { assetId, step: 'SENT', note: 'Fan noise' }, seniorC))).toBe('ASSET_BUSY');

    // Who holds what: HR and the person themself see it; another branch doesn't.
    expect((await ask<{ assets: { tag: string }[] }>('assets-held', { holderId: lib }, hr)).assets).toEqual([expect.objectContaining({ tag: 'AST-00001', since: TODAY })]);
    expect((await ask<{ assets: unknown[] }>('assets-held', { holderId: lib }, librarian)).assets).toHaveLength(1);
    expect(await failure(ask('assets-held', { holderId: lib }, worker))).toBe('FORBIDDEN');
    expect(await failure(ask('assets-held', { holderId: lib }, seniorN))).toBe('FORBIDDEN');
    expect((await ask<{ assets: { tag: string }[] }>('assets-mine', {}, librarian)).assets).toEqual([expect.objectContaining({ tag: 'AST-00001' })]);

    await takeBack(assetId);
    expect(await asset(assetId)).toMatchObject({ status: 'IN_STORE', holder: null, condition: 'FAIR' });
    expect(await notices(librarian, 'asset.returned')).toHaveLength(1);
    expect(await failure(takeBack(assetId))).toBe('NOT_PENDING');
    expect((await events(assetId)).map((e) => e.kind).sort()).toEqual(['ADDED', 'HANDED_OUT', 'RETURNED']);
    const [out] = await expectDetailsApart(org, 'asset.handOut', 'assets.view');
    expect(out).toMatchObject({ after: { status: 'ASSIGNED', employeeId: lib } });
    await expectDetailsApart(org, 'asset.return', 'assets.view');
  });

  it('handed to two people at once: one of them gets it', async () => {
    const { assetId } = await add(seniorC);
    const results = await Promise.allSettled([handOut(assetId, await employeeOf(librarian)), handOut(assetId, await employeeOf(worker))]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('ASSET_BUSY');
    expect((await events(assetId)).filter((e) => e.kind === 'HANDED_OUT')).toHaveLength(1);
  });

  it('moves between branches for someone who manages assets at both; its tag stays', async () => {
    const { assetId } = await add(seniorC);
    expect(await failure(api('assets-move', { assetId, toBranchId: nth }, seniorC))).toBe('FORBIDDEN');
    expect(await failure(api('assets-move', { assetId, toBranchId: cen }, owner))).toBe('INVALID_INPUT');
    await api('assets-move', { assetId, toBranchId: nth, note: 'North needs a counter PC' }, owner);
    expect(await asset(assetId)).toMatchObject({ branchId: nth, tag: 'AST-00001' });
    expect(await failure(ask('assets-get', { assetId }, seniorC))).toBe('FORBIDDEN');
    expect((await ask<{ can: { handOut: boolean } }>('assets-get', { assetId }, seniorN)).can.handOut).toBe(true);
    expect((await events(assetId)).find((e) => e.kind === 'MOVED')).toMatchObject({ fromBranchId: cen, toBranchId: nth });
    await expectDetailsApart(org, 'asset.move', 'assets.view');
  });

  it('logs repairs with their cost, and disposal with the date and reason; a disposed asset no longer changes', async () => {
    const { assetId } = await add(seniorC);
    expect(await refusal(api('assets-repair', { assetId, step: 'SENT', note: '' }, seniorC))).toEqual({ reason: 'INVALID_INPUT', message: 'Note: Say where it went and what is wrong.' });
    await api('assets-repair', { assetId, step: 'SENT', note: 'To Bright Electronics: no display' }, seniorC);
    expect((await asset(assetId)).status).toBe('IN_REPAIR');
    expect(await failure(handOut(assetId, await employeeOf(librarian)))).toBe('ASSET_BUSY');
    expect(await failure(api('assets-repair', { assetId, step: 'BACK', costMinor: 250000 }, seniorC))).toBe('INVALID_INPUT');
    await api('assets-repair', { assetId, step: 'BACK', costMinor: 250000, condition: 'GOOD' }, seniorC);
    await api('assets-repair', { assetId, step: 'FIXED', note: 'Keyboard replaced on site', costMinor: 80000, condition: 'GOOD' }, seniorC);
    expect(
      (await events(assetId))
        .filter((e) => e.costMinor)
        .map((e) => e.costMinor)
        .sort(),
    ).toEqual([250000, 80000]);
    expect(await failure(api('assets-repair', { assetId, step: 'BACK', condition: 'GOOD' }, seniorC))).toBe('NOT_PENDING');

    expect(await failure(api('assets-dispose', { assetId, on: inDays(2), reason: 'Beyond repair' }, seniorC))).toBe('INVALID_INPUT');
    expect(await failure(api('assets-dispose', { assetId, on: TODAY, reason: 'Beyond repair' }, librarian))).toBe('FORBIDDEN');
    await api('assets-dispose', { assetId, on: TODAY, reason: 'Beyond repair', valueMinor: 100000 }, seniorC);
    expect(await asset(assetId)).toMatchObject({ status: 'DISPOSED', disposal: { on: TODAY, reason: 'Beyond repair', valueMinor: 100000 } });
    expect(await failure(api('assets-dispose', { assetId, on: TODAY, reason: 'Again' }, seniorC))).toBe('NOT_OPEN');
    expect(await failure(add(seniorC, { assetId }))).toBe('NOT_OPEN');
    const [entry] = await expectDetailsApart(org, 'asset.dispose', 'assets.view');
    expect(entry).toMatchObject({ reason: 'Beyond repair', after: { status: 'DISPOSED' } });
    await expectDetailsApart(org, 'asset.repairSent', 'assets.view');
    await expectDetailsApart(org, 'asset.repairBack', 'assets.view');
    await expectDetailsApart(org, 'asset.repair', 'assets.view');
  });
});

describe('the report and reminders', () => {
  it('lists the assets of the branches the caller sees, and those whose warranty or AMC ends soon; reminders go once', async () => {
    const soon = await add(seniorC, { warrantyUntil: inDays(30) });
    await add(seniorC, { name: 'Label printer', category: 'PRINTER', amcUntil: inDays(7) });
    await add(seniorN, { branchId: nth, name: 'Scanner', category: 'SCANNER', warrantyUntil: inDays(100) });
    const all = await ask<{ rows: { tag: string }[]; totals: { count: number; valueMinor: number }; endingSoon: { assetId: string; what: string }[] }>('assets-report', {}, finance);
    expect(all.totals).toMatchObject({ count: 3, valueMinor: 13500000 });
    expect(all.endingSoon.map((e) => e.what).sort()).toEqual(['AMC', 'WARRANTY']);
    const mineOnly = await ask<{ rows: { tag: string }[] }>('assets-report', {}, librarian);
    expect(mineOnly.rows).toHaveLength(2);
    expect(await failure(ask('assets-report', { branchId: nth }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('assets-report', {}, worker))).toBe('FORBIDDEN');

    const gate = jobGate('assets');
    expect(await remindEnding(org, gate)).toBeGreaterThan(0);
    expect(await remindEnding(org, gate)).toBe(0);
    const told = await notices(seniorC, 'asset.expiring');
    expect(told).toHaveLength(2);
    expect(told.map((n) => n.link)).toContain(`/ops/assets/${soon.assetId}`);
    expect(await notices(seniorN, 'asset.expiring')).toHaveLength(0);
    expect(await notices(librarian, 'asset.expiring')).toHaveLength(0);
  });
});

describe('leaving, and deleting an employee added by mistake', () => {
  it('offboarding waits until the assets they hold are taken back', async () => {
    const { assetId, tag } = await add(seniorC);
    const employeeId = await employeeOf(worker);
    await handOut(assetId, employeeId);
    const move = (transition: string, extra: Record<string, unknown> = {}) => call(emp.transition, hr, { orgId: org, employeeId, transition, ...extra });
    await move('RESIGN', { date: inDays(30), reason: 'Moving to Pune' });
    await move('START_OFFBOARDING', { reason: 'Resigned' });
    const offboarding = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('offboarding') as { key: string; required: boolean }[];
    for (const item of offboarding) if (item.required) await call(emp.checkItem, hr, { orgId: org, employeeId, list: 'offboarding', key: item.key, done: true });
    expect(await refusal(move('COMPLETE_OFFBOARDING'))).toEqual({ reason: 'ASSETS_HELD', message: `Take back first: ${tag} Counter PC.` });
    await takeBack(assetId);
    await move('COMPLETE_OFFBOARDING');
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('status')).toBe('OFFBOARDED');
  });

  // Review 2026-12-20: an asset counts by its own branch. Someone of head office (where the register is Off) who holds
  // an asset of a branch trying it out is still asked to hand it back, and their profile lists it.
  it("offboarding waits for an asset held at a branch where the register is On, whatever the employee's own branch", async () => {
    const { employeeId } = await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Head Office Clerk', branchId: null });
    await db.doc(`orgs/${org}/employees/${employeeId}`).update({ status: 'ACTIVE' });
    const { assetId, tag } = await add(seniorC);
    await handOut(assetId, employeeId);
    // Later the register is kept on at Central only.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { assets: 'OFF' } });
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { assets: 'ON' } });
    forgetModules();
    expect((await ask<{ assets: { tag: string }[] }>('assets-held', { holderId: employeeId }, hr)).assets).toEqual([expect.objectContaining({ tag })]);
    const move = (transition: string, extra: Record<string, unknown> = {}) => call(emp.transition, hr, { orgId: org, employeeId, transition, ...extra });
    await move('RESIGN', { date: inDays(30), reason: 'Moving to Pune' });
    await move('START_OFFBOARDING', { reason: 'Resigned' });
    const offboarding = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('offboarding') as { key: string; required: boolean }[];
    for (const item of offboarding) if (item.required) await call(emp.checkItem, hr, { orgId: org, employeeId, list: 'offboarding', key: item.key, done: true });
    expect(await refusal(move('COMPLETE_OFFBOARDING'))).toEqual({ reason: 'ASSETS_HELD', message: `Take back first: ${tag} Counter PC.` });
    await takeBack(assetId);
    await move('COMPLETE_OFFBOARDING');
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('status')).toBe('OFFBOARDED');
    forgetModules();
  });

  // 2026-12-20: the exit checklist of a resignation has "Assets returned" while the register is in use (docs/HRMS.md
  // §16): it follows what the person holds, and HR ticks it while something is still held only by saying why.
  it('the exit checklist ticks "Assets returned" itself once nothing is held, and otherwise only with the reason', async () => {
    const { assetId, tag } = await add(seniorC);
    const employeeId = await employeeOf(worker);
    await handOut(assetId, employeeId);
    const { resignationId } = await call<{ resignationId: string }>(resignations.submit, worker, { orgId: org, lastDay: inDays(30), reason: 'Moving to Pune' });
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: inDays(30) });
    const item = async () => ((await db.doc(`orgs/${org}/resignations/${resignationId}`).get()).get('exit') as ExitItem[]).find((i) => i.key === 'assets')!;
    expect(await item()).toMatchObject({ label: 'Assets of the organisation returned', required: true, done: false, held: [{ assetId, tag, name: 'Counter PC' }] });
    const tick = (by: TestUser, extra: Record<string, unknown> = {}, requestId?: string) =>
      call(resignations.checkItem, by, { orgId: org, resignationId, key: 'assets', done: true, ...extra }, requestId);
    // Only those who manage the person's employment at their branch.
    expect(await failure(tick(seniorN, { waiver: 'WRITE_OFF', note: 'Old laptop' }))).toBe('FORBIDDEN');
    expect(await refusal(tick(hr))).toEqual({ reason: 'ASSETS_HELD', message: expect.stringContaining(`still holds: ${tag} Counter PC`) });
    expect(await failure(tick(hr, { waiver: 'WRITE_OFF', note: '' }))).toBe('INVALID_INPUT');
    expect((await item()).done).toBe(false);

    // Taken back: the item ticks itself; handed out again before they leave: it is open again.
    await takeBack(assetId);
    expect(await item()).toMatchObject({ done: true, doneBy: 'StoryMaze', held: [], waiver: null });
    await handOut(assetId, employeeId);
    expect(await item()).toMatchObject({ done: false, held: [expect.objectContaining({ assetId })] });

    // Ticked with the reason (replayed, not repeated), audited with what was still held.
    const requestId = randomUUID();
    await tick(hr, { waiver: 'RECOVER_LATER', note: 'Recovered from the final settlement' }, requestId);
    await tick(hr, { waiver: 'RECOVER_LATER', note: 'Recovered from the final settlement' }, requestId);
    expect(await item()).toMatchObject({ done: true, waiver: 'RECOVER_LATER', note: 'Recovered from the final settlement' });
    const audits = await auditEntries(org, 'resignation.checklist');
    expect(audits).toHaveLength(1);
    expect(audits[0].after).toMatchObject({ assets: true, waiver: 'RECOVER_LATER', held: [tag] });

    // The offboarding completes with the asset still with them, as recorded.
    await db.doc(`orgs/${org}/resignations/${resignationId}`).update({ agreedLastDay: inDays(-1) });
    await resignations.completeResignationsOrg(org);
    for (const key of ['handover', 'documents']) await call(resignations.checkItem, hr, { orgId: org, resignationId, key, done: true });
    await call(resignations.checkItem, hr, { orgId: org, resignationId, key: 'settlement', done: true, note: 'Laptop cost recovered from the salary' });
    const offboarding = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('offboarding') as { key: string; required: boolean }[];
    for (const i of offboarding) if (i.required) await call(emp.checkItem, hr, { orgId: org, employeeId, list: 'offboarding', key: i.key, done: true });
    await call(emp.transition, hr, { orgId: org, employeeId, transition: 'COMPLETE_OFFBOARDING' });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('status')).toBe('OFFBOARDED');
    expect((await asset(assetId)).holder).toMatchObject({ employeeId });
    // To be recovered, not written off: still to take back before it can be disposed of.
    expect(await failure(api('assets-dispose', { assetId, on: TODAY, reason: 'Not coming back' }, seniorC))).toBe('ASSET_BUSY');
  });

  // Review 2026-12-20: written off at the exit, the asset is disposed of from the register without a made-up return,
  // and nobody holds it any more (docs/BRANCH_OPS.md §4).
  it('an asset written off at the exit is disposed of without taking it back, and is then with nobody', async () => {
    const { assetId } = await add(seniorC);
    const employeeId = await employeeOf(worker);
    await handOut(assetId, employeeId);
    const { resignationId } = await call<{ resignationId: string }>(resignations.submit, worker, { orgId: org, lastDay: inDays(30), reason: 'Moving to Pune' });
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: inDays(30) });
    await call(resignations.checkItem, hr, { orgId: org, resignationId, key: 'assets', done: true, waiver: 'WRITE_OFF', note: 'Laptop lost in transit' });
    const dispose = (by: TestUser, requestId?: string) => api<{ status: string }>('assets-dispose', { assetId, on: TODAY, reason: 'Written off at the exit' }, by, requestId);
    // Not before they have left: until then it can still come back.
    expect(await refusal(dispose(seniorC))).toEqual({ reason: 'ASSET_BUSY', message: 'Someone has this asset. Take it back first.' });

    await db.doc(`orgs/${org}/resignations/${resignationId}`).update({ agreedLastDay: inDays(-1) });
    await resignations.completeResignationsOrg(org);
    for (const key of ['handover', 'documents']) await call(resignations.checkItem, hr, { orgId: org, resignationId, key, done: true });
    await call(resignations.checkItem, hr, { orgId: org, resignationId, key: 'settlement', done: true, note: 'Nothing recovered' });
    const offboarding = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('offboarding') as { key: string; required: boolean }[];
    for (const i of offboarding) if (i.required) await call(emp.checkItem, hr, { orgId: org, employeeId, list: 'offboarding', key: i.key, done: true });
    await call(emp.transition, hr, { orgId: org, employeeId, transition: 'COMPLETE_OFFBOARDING' });

    const page = await ask<{ can: { dispose: boolean; takeBack: boolean }; writtenOff: { name: string; note: string | null } | null }>('assets-get', { assetId }, seniorC);
    expect(page.writtenOff).toEqual({ name: expect.any(String), note: 'Laptop lost in transit' });
    expect(page.can).toMatchObject({ dispose: true, takeBack: true });
    // Only those who manage the asset's branch.
    expect(await failure(dispose(seniorN))).toBe('FORBIDDEN');
    expect(await failure(dispose(librarian))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await dispose(seniorC, requestId)).toMatchObject({ status: 'DISPOSED' });
    expect(await dispose(seniorC, requestId)).toMatchObject({ status: 'DISPOSED' });
    expect(await asset(assetId)).toMatchObject({ status: 'DISPOSED', holder: null, disposal: expect.objectContaining({ reason: 'Written off at the exit' }) });
    expect((await events(assetId)).filter((e) => e.kind === 'DISPOSED')).toEqual([expect.objectContaining({ employeeId, note: 'Written off at the exit' })]);
    const audits = await auditEntries(org, 'asset.dispose');
    expect(audits).toHaveLength(1);
    expect(audits[0].after).toMatchObject({ status: 'DISPOSED', writtenOffAtExit: true });
    expect((await ask<{ assets: unknown[] }>('assets-held', { holderId: employeeId }, hr)).assets).toEqual([]);
    expect(await failure(dispose(seniorC))).toBe('NOT_OPEN');
  });

  it('with the register off everywhere, the exit checklist has no assets item', async () => {
    await call(modules.set, sa, { orgId: org, branchId: null, states: { assets: 'OFF' } });
    forgetModules();
    const { resignationId } = await call<{ resignationId: string }>(resignations.submit, worker, { orgId: org, lastDay: inDays(30), reason: 'Moving to Pune' });
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: inDays(30) });
    const exit = (await db.doc(`orgs/${org}/resignations/${resignationId}`).get()).get('exit') as ExitItem[];
    expect(exit.map((i) => i.key)).not.toContain('assets');
    forgetModules();
  });

  it('a delete is refused while they hold an asset; after, their acknowledgements go and the asset history loses the link', async () => {
    const { employeeId } = await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Mistaken Entry', branchId: cen });
    await db.doc(`orgs/${org}/employees/${employeeId}`).update({ status: 'ACTIVE' });
    const { assetId } = await add(seniorC);
    await handOut(assetId, employeeId);
    await db.doc(`orgs/${org}/circularAcks/circ_1_someone`).set({ circularId: 'circ_1', uid: 'someone', name: 'Mistaken Entry', employeeId, version: 1, acknowledgedAt: new Date() });
    const plan = await call<DeletePlan>(hrDelete.deletePlan, sa, { orgId: org, employeeId }, null);
    expect(plan.blockers).toEqual([expect.objectContaining({ reason: 'RECORD_IN_USE', key: 'assets', count: 1, message: 'This employee holds assets of the organisation. Take them back first.' })]);
    await takeBack(assetId);
    const after = await call<DeletePlan>(hrDelete.deletePlan, sa, { orgId: org, employeeId }, null);
    expect(after.blockers).toEqual([]);
    expect(after.removes).toEqual(
      expect.arrayContaining([
        { key: 'circularAcks', count: 1 },
        { key: 'assetHistory', count: 2 },
      ]),
    );
    await call(hrDelete.deleteEmployee, sa, { orgId: org, employeeId, confirm: after.number, reason: 'Added to the wrong organization' });
    expect((await db.doc(`orgs/${org}/circularAcks/circ_1_someone`).get()).exists).toBe(false);
    const history = (await events(assetId)).filter((e) => e.kind === 'HANDED_OUT' || e.kind === 'RETURNED');
    expect(history.map((e) => e.employeeId)).toEqual([null, null]);
  });
});
