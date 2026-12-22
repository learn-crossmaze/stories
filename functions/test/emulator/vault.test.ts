import { randomUUID } from 'node:crypto';

import { logger } from 'firebase-functions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { isSealed } from '../../src/core/secrets.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as entries from '../../src/vault/entries.js';
import * as show from '../../src/vault/show.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, signedInAgain, type TestUser, useUp } from './helpers.js';

// The password vault (docs/VAULT.md, D82): values sealed at rest in a document of their own, never in a list, an audit
// entry, a stored command result or a log line; shown one at a time to someone it is shared with at its branch, after
// the second sign-in step where their roles ask for it, each showing recorded and audited; refused while archived or
// while the vault is off. Synthetic data only.

const WIFI = 'Lamp-Post-Seventeen-42';
const NEW_WIFI = 'Seventeen-Lamp-Posts-43';

let sa: TestUser, owner: TestUser, northOwner: TestUser, bm: TestUser, lib: TestUser, lib2: TestUser, northLib: TestUser, hr: TestUser;
let org: string, central: string, north: string;
let logged: unknown[];

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
const save = (extra: Record<string, unknown> = {}, by = owner, requestId?: string) =>
  call<{ vaultEntryId: string }>(
    entries.save,
    by,
    {
      orgId: org,
      branchId: central,
      name: 'Reading room Wi-Fi',
      kind: 'WIFI',
      username: 'Stories-Central',
      roles: ['SENIOR_LIBRARIAN'],
      peopleUids: [lib.uid],
      value: WIFI,
      ...extra,
    },
    requestId,
  );
const reveal = (vaultEntryId: string, by: TestUser) => call<{ value: string }>(show.show, by, { orgId: org, vaultEntryId }, null);
const list = (by: TestUser, branchId = central) => call<{ entries: Record<string, unknown>[]; canManage: boolean }>(entries.list, by, { orgId: org, branchId }, null);
/** Every document under the organization and the idempotency records, as text. */
async function everything(): Promise<string> {
  const out: unknown[] = [];
  const walk = async (cols: FirebaseFirestore.CollectionReference[]): Promise<void> => {
    for (const col of cols) {
      const docs = await col.get();
      for (const d of docs.docs) {
        out.push(d.ref.path, d.data());
        await walk(await d.ref.listCollections());
      }
    }
  };
  await walk([db.collection('idempotency'), db.collection('auditLogs')]);
  await walk(await db.doc(`orgs/${org}`).listCollections());
  return JSON.stringify(out);
}

beforeEach(async () => {
  await resetEmulators();
  logged = [];
  for (const level of ['debug', 'info', 'log', 'warn', 'error', 'write'] as const) {
    const real = logger[level].bind(logger) as (...a: unknown[]) => void;
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
      real(...args);
    });
  }
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, northOwner, bm, lib, lib2, northLib, hr] = await Promise.all(['owner', 'northowner', 'bm', 'lib', 'lib2', 'northlib', 'hr'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const grant = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(northOwner, ['BRANCH_OWNER'], [north]);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(lib2, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(hr, ['HR_ADMIN'], ['*']);
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Whatever a test did, no value reached a log line.
  expect(JSON.stringify(logged)).not.toContain(WIFI);
  expect(JSON.stringify(logged)).not.toContain(NEW_WIFI);
});

describe('keeping a password', () => {
  it('by those who keep the vault at the branch; sealed apart from the entry; replayed not repeated; audited without the value', async () => {
    expect(await failure(save({}, bm))).toBe('FORBIDDEN');
    expect(await failure(save({}, northOwner))).toBe('FORBIDDEN');
    expect(await failure(save({}, hr))).toBe('FORBIDDEN');
    expect(await refusal(save({ value: undefined }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Enter the password.' });
    expect(await refusal(save({ roles: ['NO_SUCH_ROLE'] }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Choose roles from the list.' });
    expect(await refusal(save({ peopleUids: [northLib.uid] }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('works at this branch') });
    expect(await refusal(save({ roles: [], peopleUids: [] }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('at least one') });

    const requestId = randomUUID();
    const first = await save({}, owner, requestId);
    expect(await save({}, owner, requestId)).toEqual(first);
    expect(Object.keys(first)).toEqual(['vaultEntryId']);
    expect(
      await db
        .collection(`orgs/${org}/vaultEntries`)
        .count()
        .get()
        .then((c) => c.data().count),
    ).toBe(1);

    const entry = (await db.doc(`orgs/${org}/vaultEntries/${first.vaultEntryId}`).get()).data()!;
    expect(entry).not.toHaveProperty('value');
    const sealed = (await db.doc(`orgs/${org}/vaultSecrets/${first.vaultEntryId}`).get()).get('value') as string;
    expect(isSealed(sealed)).toBe(true);
    expect(sealed).not.toContain(WIFI);

    const [audit] = await expectDetailsApart(org, 'vault.create', 'vault.manage');
    expect(audit.after).toMatchObject({ name: 'Reading room Wi-Fi', valueChanged: true });
    // Nowhere in the organization's records, its audit log or the stored command results is the value written plain.
    expect(await everything()).not.toContain(WIFI);
  });

  it('a new value replaces the old one, which is kept nowhere; an archived entry is not changed', async () => {
    const { vaultEntryId } = await save();
    await save({ vaultEntryId, value: NEW_WIFI });
    expect((await reveal(vaultEntryId, bm)).value).toBe(NEW_WIFI);
    // Changing who may see it alone keeps the value.
    await save({ vaultEntryId, value: undefined, roles: ['SENIOR_LIBRARIAN', 'LIBRARIAN'] });
    expect((await reveal(vaultEntryId, lib2)).value).toBe(NEW_WIFI);
    const updates = await auditEntries(org, 'vault.update');
    expect(updates.map((u) => u.after.valueChanged).sort()).toEqual([false, true]);
    const text = await everything();
    expect(text).not.toContain(WIFI);
    expect(text).not.toContain(NEW_WIFI);

    await call(entries.archive, owner, { orgId: org, vaultEntryId, reason: 'Router replaced' });
    expect(await failure(save({ vaultEntryId, value: 'x' }))).toBe('VAULT_ARCHIVED');
    expect(await failure(call(entries.archive, owner, { orgId: org, vaultEntryId, reason: 'Twice' }))).toBe('VAULT_ARCHIVED');
    expect(await failure(call(entries.archive, bm, { orgId: org, vaultEntryId, reason: 'Not mine' }))).toBe('FORBIDDEN');
    await call(entries.restore, owner, { orgId: org, vaultEntryId, reason: 'Archived by mistake' });
    expect(await failure(call(entries.restore, owner, { orgId: org, vaultEntryId, reason: 'Twice' }))).toBe('NOT_ARCHIVED');
  });

  it('two changing the value at once: one value stands, sealed, and none is kept plain', async () => {
    const { vaultEntryId } = await save();
    await Promise.all([save({ vaultEntryId, value: NEW_WIFI }), save({ vaultEntryId, value: `${NEW_WIFI}-b` })]);
    expect([NEW_WIFI, `${NEW_WIFI}-b`]).toContain((await reveal(vaultEntryId, bm)).value);
    expect(await everything()).not.toContain(NEW_WIFI);
  });
});

describe('the list of entries', () => {
  it('never carries a value; shows each person only what is shared with them, and who may see it only to the keepers', async () => {
    const { vaultEntryId } = await save();
    await save({ name: 'Billing laptop', kind: 'DEVICE', roles: ['BRANCH_OWNER'], peopleUids: [], value: 'laptop-pass-9' });
    const mine = await list(owner);
    expect(mine.canManage).toBe(true);
    expect(mine.entries.map((e) => e.name)).toEqual(['Billing laptop', 'Reading room Wi-Fi']);
    expect(mine.entries[1]).toMatchObject({ roles: ['SENIOR_LIBRARIAN'], people: [{ uid: lib.uid, name: expect.any(String) }] });
    expect((await list(bm)).entries.map((e) => e.id)).toEqual([vaultEntryId]);
    expect((await list(lib)).entries.map((e) => e.id)).toEqual([vaultEntryId]);
    expect((await list(lib)).entries[0]).not.toHaveProperty('roles');
    expect((await list(lib2)).entries).toEqual([]);
    expect(await failure(list(northLib))).toBe('FORBIDDEN');
    expect(await failure(call(entries.list, lib, { orgId: org, branchId: central, show: 'ARCHIVED' }, null))).toBe('FORBIDDEN');
    for (const who of [owner, bm, lib]) {
      const text = JSON.stringify(await list(who));
      expect(text).not.toContain(WIFI);
      expect(text).not.toContain('laptop-pass-9');
    }
  });
});

describe('showing a password', () => {
  it('to someone it is shared with at its branch, recorded and audited without the value; the access report lists each', async () => {
    const { vaultEntryId } = await save();
    expect((await reveal(vaultEntryId, bm)).value).toBe(WIFI);
    expect((await reveal(vaultEntryId, lib)).value).toBe(WIFI);
    expect((await reveal(vaultEntryId, owner)).value).toBe(WIFI);
    expect(await refusal(reveal(vaultEntryId, lib2))).toEqual({ reason: 'FORBIDDEN', message: 'This password isn’t shared with you. Ask the branch owner.' });
    expect(await failure(reveal(vaultEntryId, northLib))).toBe('FORBIDDEN');
    expect(await failure(reveal(vaultEntryId, northOwner))).toBe('FORBIDDEN');
    expect(await failure(reveal(vaultEntryId, hr))).toBe('FORBIDDEN');

    const shows = await auditEntries(org, 'vault.show');
    expect(shows.map((s) => s.actorUid).sort()).toEqual([bm.uid, lib.uid, owner.uid].sort());
    for (const s of shows) {
      expect(s.hasDetails).toBe(false);
      expect(s).toMatchObject({ entityId: vaultEntryId, branchId: central, before: null, after: null });
    }
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('shown')).toBe(3);

    const report = await call<{ shows: { by: { uid: string }; entryName: string }[] }>(entries.report, owner, { orgId: org, vaultEntryId }, null);
    expect(report.shows.map((s) => s.by.uid).sort()).toEqual([bm.uid, lib.uid, owner.uid].sort());
    expect(report.shows[0].entryName).toBe('Reading room Wi-Fi');
    expect((await call<{ shows: unknown[] }>(entries.report, owner, { orgId: org, branchId: null }, null)).shows).toHaveLength(3);
    expect(await failure(call(entries.report, bm, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, northOwner, { orgId: org, vaultEntryId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, northOwner, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
    expect(JSON.stringify(report)).not.toContain(WIFI);
    expect(await everything()).not.toContain(WIFI);
  });

  it('refused while archived, while the vault is off, and before the second sign-in step', async () => {
    const { vaultEntryId } = await save();
    await call(entries.archive, owner, { orgId: org, vaultEntryId, reason: 'Router replaced' });
    expect(await failure(reveal(vaultEntryId, bm))).toBe('VAULT_ARCHIVED');
    await call(entries.restore, owner, { orgId: org, vaultEntryId, reason: 'Archived by mistake' });

    // An owner's role asks for the second step: a fresh sign-in that hasn't passed it is refused.
    expect(await failure(reveal(vaultEntryId, signedInAgain(owner)))).toBe('SECOND_STEP_REQUIRED');

    await call(modules.set, sa, { orgId: org, branchId: central, states: { vault: 'OFF' } });
    expect(await failure(call(fns.api, bm, { action: 'vault-show', orgId: org, vaultEntryId }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, owner, { action: 'vault-list', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
  });

  it('at most 30 an hour for a person', async () => {
    const { vaultEntryId } = await save();
    await useUp(`vault-show:uid:${bm.uid}`, 30);
    expect(await failure(reveal(vaultEntryId, bm))).toBe('RATE_LIMITED');
    expect((await reveal(vaultEntryId, lib)).value).toBe(WIFI);
  });

  it('a value that will not open is refused in plain words and logged by its place, with nothing recorded', async () => {
    const { vaultEntryId } = await save();
    // Copied from another entry: sealed for that place, it does not open here.
    const other = await save({ name: 'Other', value: NEW_WIFI });
    const copied = (await db.doc(`orgs/${org}/vaultSecrets/${other.vaultEntryId}`).get()).get('value') as string;
    await db.doc(`orgs/${org}/vaultSecrets/${vaultEntryId}`).update({ value: copied });
    expect(await refusal(reveal(vaultEntryId, bm))).toMatchObject({ reason: 'VAULT_UNREADABLE', message: expect.stringContaining('enter it again') });
    expect(JSON.stringify(logged)).toContain(`vaultSecrets/${vaultEntryId}`);
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
  });

  it('two showing it at once: both get it, both are recorded', async () => {
    const { vaultEntryId } = await save();
    const both = await Promise.all([reveal(vaultEntryId, bm), reveal(vaultEntryId, lib)]);
    expect(both.map((b) => b.value)).toEqual([WIFI, WIFI]);
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('shown')).toBe(2);
    expect((await db.collection(`orgs/${org}/vaultShows`).get()).size).toBe(2);
  });
});
