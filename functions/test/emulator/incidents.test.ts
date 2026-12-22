import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as actions from '../../src/incidents/actions.js';
import * as files from '../../src/incidents/files.js';
import * as incidents from '../../src/incidents/incidents.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// The incident register (docs/INCIDENTS.md): recorded at a branch by its staff, seen by those who handle the branch's
// incidents and the people handling one, sensitive ones restricted to owners and HR, follow-up actions, closing with
// an outcome once they are done, files, every opening audited, and the reports per branch and kind. Synthetic data only.

let sa: TestUser, owner: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser, finance: TestUser;
let org: string, central: string, north: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString('base64');
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
const fields = (extra: Record<string, unknown> = {}) => ({
  occurredOn: '2026-12-01',
  occurredAt: '16:30',
  place: 'Children’s reading room',
  kind: 'INJURY',
  severity: 'MEDIUM',
  people: [{ kind: 'VISITOR', name: 'A visiting parent' }],
  description: 'A child slipped near the low shelves and grazed a knee.',
  actionTaken: 'First aid given at the desk.',
  ...extra,
});
const record = (extra: Record<string, unknown> = {}, by = lib, requestId?: string) =>
  call<{ incidentId: string; number: string }>(incidents.record, by, { orgId: org, branchId: central, ...fields(), ...extra }, requestId);
const get = (incidentId: string, by: TestUser) =>
  call<{ incident: Record<string, unknown> & { status: string; actions: { id: string; done: boolean }[] }; files: { id: string }[]; can: Record<string, boolean> }>(
    incidents.get,
    by,
    { orgId: org, incidentId },
    null,
  );
const list = (by: TestUser, show: 'OPEN' | 'CLOSED' = 'OPEN', branchId = central) =>
  call<{ incidents: { id: string; description?: string }[] }>(incidents.list, by, { orgId: org, branchId, show }, null).then((r) => r.incidents);
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, hr, bm, lib, northLib, finance] = await Promise.all(['owner', 'hr', 'bm', 'lib', 'northlib', 'finance'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const grant = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(hr, ['HR_ADMIN'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(finance, ['FINANCE_ADMIN'], ['*']);
});

describe('recording an incident', () => {
  it('by the branch’s staff, numbered from its series, replayed not repeated; those who handle incidents are told; audited', async () => {
    expect(await failure(record({}, northLib))).toBe('FORBIDDEN');
    expect(await failure(record({}, finance))).toBe('FORBIDDEN');
    expect(await refusal(record({ occurredOn: '2099-01-01' }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('future') });
    const requestId = randomUUID();
    const first = await record({}, lib, requestId);
    expect(await record({}, lib, requestId)).toEqual(first);
    expect(first.number).toBe('INC-CEN-00001');
    expect((await record()).number).toBe('INC-CEN-00002');
    expect(await notices(bm, 'incident.reported')).toHaveLength(2);
    expect(await notices(owner, 'incident.reported')).toHaveLength(2);
    expect(await notices(lib, 'incident.reported')).toHaveLength(0);
    // One entry each (the replay added none), in no set order: the audit keeps what kind of incident it was, never
    // the account of it or the names.
    const entries = await expectDetailsApart(org, 'incident.record', 'incidents.view');
    expect(entries.map((e) => e.after.number).sort()).toEqual(['INC-CEN-00001', 'INC-CEN-00002']);
    for (const entry of entries) {
      expect(entry.after).toMatchObject({ kind: 'INJURY', severity: 'MEDIUM' });
      expect(JSON.stringify(entry)).not.toContain('grazed');
      expect(JSON.stringify(entry)).not.toContain('visiting parent');
    }
  });

  it('names members and staff as their records say, refusing a record that isn’t there', async () => {
    const member = await db.collection(`orgs/${org}/members`).add({ fullName: 'Asha Rao', homeBranchId: central });
    const employee = await db.collection(`orgs/${org}/employees`).add({ fullName: 'Ravi Kumar', branchId: central });
    const people = [
      { kind: 'MEMBER', name: 'typed', memberId: member.id },
      { kind: 'STAFF', name: 'typed', employeeId: employee.id },
    ];
    const { incidentId } = await record({ people });
    const stored = (await db.doc(`orgs/${org}/incidents/${incidentId}`).get()).data()!;
    expect(stored.people.map((p: { name: string }) => p.name)).toEqual(['Asha Rao', 'Ravi Kumar']);
    expect(stored.memberIds).toEqual([member.id]);
    expect(stored.employeeIds).toEqual([employee.id]);
    expect(await refusal(record({ people: [{ kind: 'MEMBER', name: 'Nobody', memberId: 'nope' }] }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('not found') });
  });
});

describe('who sees an incident', () => {
  it('those who see the branch’s incidents and the people handling it; each opening audited', async () => {
    const { incidentId } = await record();
    expect((await list(bm)).map((i) => i.id)).toEqual([incidentId]);
    // The list never carries the account of what happened: that is read on the incident's page, which is audited.
    expect((await list(bm))[0].description).toBeUndefined();
    expect(await failure(list(lib))).toBe('FORBIDDEN');
    expect(await failure(list(northLib))).toBe('FORBIDDEN');
    expect(await list(owner, 'OPEN', north)).toEqual([]);
    // Whoever recorded it sees it (it is theirs to follow); someone at another branch is told it isn't there.
    expect((await get(incidentId, lib)).incident.description).toContain('grazed');
    expect(await failure(get(incidentId, northLib))).toBe('NOT_FOUND');
    expect(await failure(get(incidentId, finance))).toBe('NOT_FOUND');
    await get(incidentId, bm);
    const views = await auditEntries(org, 'incident.view');
    expect(views.map((v) => v.actorUid).sort()).toEqual([bm.uid, lib.uid].sort());
    expect((await call<{ incidents: { id: string }[] }>(incidents.mine, lib, { orgId: org }, null)).incidents.map((i) => i.id)).toEqual([incidentId]);
    expect(await failure(call(incidents.mine, await createUser('stranger@stories.test'), { orgId: org }, null))).toBe('FORBIDDEN');
  });

  // 2026-12-20 (review): someone's part in an incident counts only while they are still staff at its branch.
  it('the people handling one no longer see it once they leave or move to another branch', async () => {
    const { incidentId } = await record({ restricted: true });
    const { fileId } = await call<{ fileId: string }>(files.addFile, lib, { orgId: org, incidentId, file: { fileName: 'floor.png', content: PNG } });
    // A senior librarian is made its handler, then moved to North.
    const handler = await createUser('handler@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: handler.email, roles: ['LIBRARIAN'], branchIds: [central] });
    await call(incidents.assign, owner, { orgId: org, incidentId, handlerUid: handler.uid });
    expect((await get(incidentId, handler)).can.handle).toBe(true);
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: handler.email, roles: ['LIBRARIAN'], branchIds: [north] });
    // Whoever recorded it leaves.
    await call(staff.revoke, sa, { orgId: org, uid: lib.uid, reason: 'Left the library' });
    for (const gone of [lib, handler]) {
      expect(await failure(get(incidentId, gone))).toBe('NOT_FOUND');
      expect(await failure(call(files.file, gone, { orgId: org, incidentId, fileId }, null))).toBe('NOT_FOUND');
      expect(await failure(call(files.addFile, gone, { orgId: org, incidentId, file: { fileName: 'more.png', content: PNG } }))).toBe('NOT_FOUND');
      expect(await failure(call(incidents.update, gone, { orgId: org, incidentId, ...fields() }))).toBe('NOT_FOUND');
    }
    expect((await call<{ incidents: unknown[] }>(incidents.mine, handler, { orgId: org }, null)).incidents).toEqual([]);
    expect(await failure(call(incidents.mine, lib, { orgId: org }, null))).toBe('FORBIDDEN');
    // Those who see restricted incidents at the branch still do.
    expect((await get(incidentId, owner)).incident.restricted).toBe(true);
  });

  it('a restricted one only by owners and HR (and the people handling it); marking it is theirs, with a reason', async () => {
    const { incidentId } = await record();
    expect(await refusal(call(incidents.restrict, bm, { orgId: org, incidentId, restricted: true, reason: 'Concerns a member of staff' }))).toEqual({
      reason: 'FORBIDDEN',
      message: 'Only those who see restricted incidents (owners and HR) can change this.',
    });
    await call(incidents.restrict, hr, { orgId: org, incidentId, restricted: true, reason: 'Concerns a member of staff' });
    expect(await list(bm)).toEqual([]);
    expect(await failure(get(incidentId, bm))).toBe('NOT_FOUND');
    expect((await list(owner)).map((i) => i.id)).toEqual([incidentId]);
    expect((await get(incidentId, lib)).incident.restricted).toBe(true);
    await get(incidentId, owner);
    expect((await auditEntries(org, 'incident.restricted.view')).map((v) => v.actorUid)).toContain(owner.uid);
    await expectDetailsApart(org, 'incident.restricted.set', 'incidents.restricted');
    // Recorded restricted from the start: those who handle the branch's incidents but not restricted ones aren't told.
    await record({ restricted: true }, lib);
    expect(await notices(bm, 'incident.reported')).toHaveLength(1);
    expect(await notices(hr, 'incident.reported')).toHaveLength(2);
  });
});

describe('handling an incident', () => {
  it('given to someone, followed up with actions, closed with an outcome once they are done, opened again with a reason', async () => {
    const { incidentId } = await record();
    expect(await failure(call(incidents.assign, lib, { orgId: org, incidentId, handlerUid: lib.uid }))).toBe('FORBIDDEN');
    expect(await refusal(call(incidents.assign, bm, { orgId: org, incidentId, handlerUid: northLib.uid }))).toMatchObject({
      reason: 'INVALID_INPUT',
      message: expect.stringContaining('works at this branch'),
    });
    const requestId = randomUUID();
    expect(await call(incidents.assign, bm, { orgId: org, incidentId, handlerUid: lib.uid }, requestId)).toMatchObject({ status: 'IN_HAND' });
    expect(await call(incidents.assign, bm, { orgId: org, incidentId, handlerUid: lib.uid }, requestId)).toMatchObject({ status: 'IN_HAND' });
    expect(await notices(lib, 'incident.assigned')).toHaveLength(1);

    // The handler adds an action for the senior librarian, who is told; an action can't be closed past.
    const added = await call<{ actionId: string }>(actions.addAction, lib, { orgId: org, incidentId, text: 'Fix the loose mat by the shelves', ownerUid: bm.uid, dueOn: '2026-12-10' });
    expect(await notices(bm, 'incident.action')).toHaveLength(1);
    expect(await refusal(call(incidents.close, lib, { orgId: org, incidentId, outcome: 'Mat replaced; parent satisfied.' }))).toEqual({
      reason: 'INCIDENT_ACTIONS_OPEN',
      message: '1 follow-up action is not done yet. Mark it done (or remove it) first.',
    });
    expect(await failure(call(actions.setActionDone, northLib, { orgId: org, incidentId, actionId: added.actionId, done: true }))).toBe('NOT_FOUND');
    await call(actions.setActionDone, bm, { orgId: org, incidentId, actionId: added.actionId, done: true });
    expect((await get(incidentId, lib)).incident.actions[0].done).toBe(true);

    expect(await call(incidents.close, lib, { orgId: org, incidentId, outcome: 'Mat replaced; parent satisfied.' })).toMatchObject({ status: 'CLOSED' });
    // Closed: nothing changes until it is opened again.
    expect(await failure(call(incidents.update, lib, { orgId: org, incidentId, ...fields() }))).toBe('INCIDENT_CLOSED');
    expect(await failure(call(incidents.close, bm, { orgId: org, incidentId, outcome: 'Again' + ' and again' }))).toBe('INCIDENT_CLOSED');
    expect(await failure(call(actions.addAction, bm, { orgId: org, incidentId, text: 'Another', ownerUid: bm.uid, dueOn: '2026-12-10' }))).toBe('INCIDENT_CLOSED');
    expect((await list(bm, 'CLOSED')).map((i) => i.id)).toEqual([incidentId]);
    expect(await failure(call(incidents.reopen, lib, { orgId: org, incidentId, reason: 'More turned up' }))).toBe('FORBIDDEN');
    expect(await call(incidents.reopen, bm, { orgId: org, incidentId, reason: 'The parent wrote again' })).toMatchObject({ status: 'IN_HAND' });
    expect(await failure(call(incidents.reopen, bm, { orgId: org, incidentId, reason: 'Twice' }))).toBe('NOT_OPEN');
    // The audit keeps what changed by ids and status, never the outcome, an action's text or anyone's name (D83).
    const [closed] = await expectDetailsApart(org, 'incident.close', 'incidents.view');
    expect(closed.after).toMatchObject({ status: 'CLOSED' });
    const [addedEntry] = await expectDetailsApart(org, 'incident.addAction', 'incidents.view');
    expect(addedEntry.after).toMatchObject({ actionId: added.actionId, ownerUid: bm.uid, dueOn: '2026-12-10' });
    const [assigned] = await expectDetailsApart(org, 'incident.assign', 'incidents.view');
    expect(assigned.after).toMatchObject({ handlerUid: lib.uid, status: 'IN_HAND' });
    for (const action of ['incident.close', 'incident.reopen', 'incident.addAction', 'incident.actionDone', 'incident.assign']) {
      for (const entry of await auditEntries(org, action)) {
        const text = JSON.stringify(entry);
        for (const words of ['Mat replaced', 'loose mat', 'grazed', 'visiting parent']) expect(text).not.toContain(words);
      }
    }
    expect((await auditEntries(org, 'incident.reopen'))[0]).toMatchObject({ reason: 'The parent wrote again' });
  });

  // 2026-12-20 (review): a handler without incidents.manage chooses an action's owner from the branch's staff too.
  it('a handler who doesn’t manage incidents lists the branch’s staff and adds an action; others may not list them', async () => {
    const { incidentId } = await record();
    const staffOfIncident = (by: TestUser) => call<{ staff: { uid: string; name: string }[] }>(incidents.staff, by, { orgId: org, incidentId }, null);
    expect(await failure(staffOfIncident(lib))).toBe('FORBIDDEN');
    expect(await failure(staffOfIncident(northLib))).toBe('NOT_FOUND');
    expect((await staffOfIncident(bm)).staff.map((s) => s.uid)).toContain(lib.uid);
    await call(incidents.assign, bm, { orgId: org, incidentId, handlerUid: lib.uid });
    const people = (await staffOfIncident(lib)).staff;
    expect(people.map((s) => s.uid)).toEqual(expect.arrayContaining([lib.uid, bm.uid]));
    expect(people.map((s) => s.uid)).not.toContain(northLib.uid);
    await call(actions.addAction, lib, { orgId: org, incidentId, text: 'Call the parent back', ownerUid: bm.uid, dueOn: '2026-12-12' });
    expect((await get(incidentId, lib)).incident.actions).toHaveLength(1);
  });

  it('two closing it at once: it is closed once', async () => {
    const { incidentId } = await record();
    const results = await Promise.allSettled([
      call(incidents.close, bm, { orgId: org, incidentId, outcome: 'Nothing more to do.' }),
      call(incidents.close, owner, { orgId: org, incidentId, outcome: 'Settled with the family.' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason))).toBe('INCIDENT_CLOSED');
    expect(await auditEntries(org, 'incident.close')).toHaveLength(1);
  });

  it('two recorded at once get their own numbers', async () => {
    const both = await Promise.all([record(), record({}, bm)]);
    expect(both.map((b) => b.number).sort()).toEqual(['INC-CEN-00001', 'INC-CEN-00002']);
  });
});

describe('files kept with an incident', () => {
  it('added by those who see it, read back (audited), removed with a reason; only photos and PDFs', async () => {
    const { incidentId } = await record();
    const add = (by: TestUser, content = PNG) => call<{ fileId: string }>(files.addFile, by, { orgId: org, incidentId, file: { fileName: 'floor.png', content } });
    expect(await failure(add(northLib))).toBe('NOT_FOUND');
    expect(await failure(add(lib, Buffer.from('not a picture at all').toString('base64')))).toBe('INVALID_INPUT');
    const { fileId } = await add(lib);
    const read = await call<{ content: string; contentType: string }>(files.file, bm, { orgId: org, incidentId, fileId }, null);
    expect(read).toMatchObject({ content: PNG, contentType: 'image/png' });
    expect(await auditEntries(org, 'incident.viewFile')).toHaveLength(1);
    expect(await failure(call(files.file, northLib, { orgId: org, incidentId, fileId }, null))).toBe('NOT_FOUND');
    expect((await get(incidentId, bm)).files.map((f) => f.id)).toEqual([fileId]);
    await call(files.removeFile, bm, { orgId: org, incidentId, fileId, reason: 'Wrong photo' });
    expect((await get(incidentId, bm)).files).toEqual([]);
    expect((await db.doc(`orgs/${org}/incidents/${incidentId}`).get()).get('fileCount')).toBe(0);
  });
});

describe('reports', () => {
  it('count incidents per branch, kind and severity over the months asked for; for the whole organization only with every branch', async () => {
    await record();
    const second = await record({ kind: 'DAMAGE', severity: 'LOW' });
    await call(incidents.record, owner, { orgId: org, branchId: north, ...fields({ kind: 'THEFT', occurredOn: '2026-11-15' }) });
    // Changed from damage to theft: the counts follow.
    await call(incidents.update, bm, { orgId: org, incidentId: second.incidentId, ...fields({ kind: 'THEFT', severity: 'LOW' }) });
    type Row = { branchId: string; total: number; open: number; kind: Record<string, number>; severity: Record<string, number> };
    const all = await call<{ rows: Row[] }>(incidents.report, owner, { orgId: org, branchId: null, from: '2026-11', to: '2026-12' }, null);
    const byBranch = Object.fromEntries(all.rows.map((r) => [r.branchId, r]));
    expect(byBranch[central]).toMatchObject({ total: 2, open: 2, kind: { INJURY: 1, THEFT: 1, DAMAGE: 0 }, severity: { MEDIUM: 1, LOW: 1 } });
    expect(byBranch[north]).toMatchObject({ total: 1, kind: { THEFT: 1 } });
    const dec = await call<{ rows: Row[] }>(incidents.report, bm, { orgId: org, branchId: central, from: '2026-12', to: '2026-12' }, null);
    expect(dec.rows).toEqual([expect.objectContaining({ branchId: central, total: 2 })]);
    expect(await failure(call(incidents.report, bm, { orgId: org, branchId: null, from: '2026-12', to: '2026-12' }, null))).toBe('FORBIDDEN');
    expect(await failure(call(incidents.report, bm, { orgId: org, branchId: north, from: '2026-12', to: '2026-12' }, null))).toBe('FORBIDDEN');
    expect(await failure(call(incidents.report, owner, { orgId: org, branchId: null, from: '2024-01', to: '2026-12' }, null))).toBe('INVALID_INPUT');
  });

  it('off at a branch, the router refuses', async () => {
    await call(modules.set, sa, { orgId: org, branchId: central, states: { incidents: 'OFF' } });
    expect(await failure(call(fns.api, bm, { action: 'incidents-list', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
  });

  // 2026-12-20 (review): a call naming an incident and one of its actions is decided at the incident's branch.
  it('on at one branch only, marking and removing an incident’s actions follows the incident’s branch', async () => {
    const { incidentId } = await record();
    const { actionId } = await call<{ actionId: string }>(actions.addAction, bm, { orgId: org, incidentId, text: 'Fix the loose mat', ownerUid: bm.uid, dueOn: '2026-12-10' });
    // Off for the organization, on at Central.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { incidents: 'OFF' } });
    await call(modules.set, sa, { orgId: org, branchId: central, states: { incidents: 'ON' } });
    const viaRouter = (action: string, extra: Record<string, unknown>) => call(fns.api, bm, { action, orgId: org, incidentId, actionId, ...extra });
    await viaRouter('incidents-setActionDone', { done: true });
    await viaRouter('incidents-setActionDone', { done: false });
    // On for the organization, off at Central: refused.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { incidents: 'ON' } });
    await call(modules.set, sa, { orgId: org, branchId: central, states: { incidents: 'OFF' } });
    expect(await failure(viaRouter('incidents-setActionDone', { done: true }))).toBe('MODULE_OFF');
    expect(await failure(viaRouter('incidents-removeAction', { reason: 'Not needed after all' }))).toBe('MODULE_OFF');
    await call(modules.set, sa, { orgId: org, branchId: central, states: { incidents: 'ON' } });
    await viaRouter('incidents-removeAction', { reason: 'Not needed after all' });
    expect((await get(incidentId, bm)).incident.actions).toEqual([]);
  });
});
