import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { isSealed } from '../../src/core/secrets.js';
import * as fns from '../../src/index.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as roles from '../../src/organization/roles.js';
import * as staff from '../../src/organization/staff.js';
import * as entries from '../../src/vault/entries.js';
import * as opening from '../../src/vault/open.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, signedInAgain, type TestUser, useUp } from './helpers.js';

// Passwords, the password vault (docs/VAULT.md, D82, D161): secrets sealed at rest in a document of their own, never in
// a list, an audit entry, a stored command result or a log line; opened one at a time, each time with a code emailed
// to the person (single use, five minutes, five tries, bound to the person and the entry), by someone who holds the
// right to open at the entry's place or with whom it is shared there; each opening recorded and audited; refused while
// archived or while Passwords is off. The emulators send no email: codes are read from the log-only provider.
// Synthetic data only.

const WIFI = 'Lamp-Post-Seventeen-42';
const NEW_WIFI = 'Seventeen-Lamp-Posts-43';
const PUK = 'PUK-88231904-recovery';

let sa: TestUser, owner: TestUser, northOwner: TestUser, bm: TestUser, lib: TestUser, lib2: TestUser, northLib: TestUser, hr: TestUser, otherOwner: TestUser;
let org: string, central: string, north: string, other: string, otherBranch: string;
let logged: unknown[];

interface Row {
  id: string;
  name: string;
  branchId: string | null;
  canOpen: boolean;
  canManage: boolean;
  [k: string]: unknown;
}
type Opened = { opened: true; value: string; extra: string | null; showSeconds: number } | { opened: false; triesLeft: number };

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
      where: 'Router under the counter',
      roles: ['LIBRARIAN'],
      peopleUids: [],
      value: WIFI,
      ...extra,
    },
    requestId,
  );
const sendCode = (vaultEntryId: string, by: TestUser) => call<{ sentTo: string; minutes: number; triesLeft: number }>(opening.sendCode, by, { orgId: org, vaultEntryId }, null);
const tryOpen = (vaultEntryId: string, by: TestUser, code: string) => call<Opened>(opening.open, by, { orgId: org, vaultEntryId, code }, null);
/** The 6 digits of the last code emailed to this person. */
const lastCode = (u: TestUser) => /\b(\d{6})\b/.exec(logOnlyEmail.sent.filter((m) => m.to === u.email).at(-1)!.text)![1];
const otherThan = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
/** Asks for a code and opens the entry with it, as the page does. */
async function reveal(vaultEntryId: string, by: TestUser) {
  await sendCode(vaultEntryId, by);
  const r = await tryOpen(vaultEntryId, by, lastCode(by));
  if (!r.opened) throw new Error('the right code did not open it');
  return r;
}
const list = (by: TestUser, branchId: string | null = central, show: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') =>
  call<{ entries: Row[]; canAdd: boolean; canAddForOrganisation: boolean; canAudit: boolean }>(entries.list, by, { orgId: org, branchId, show }, null);
const emailOn = (enabled: boolean) => call(emailSettings.saveSettings, sa, { enabled, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
/** Every document under the organization, the idempotency records and the audit logs, as text. */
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
  logOnlyEmail.reset();
  logged = [];
  for (const level of ['debug', 'info', 'log', 'warn', 'error', 'write'] as const) {
    const real = logger[level].bind(logger) as (...a: unknown[]) => void;
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
      real(...args);
    });
  }
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, northOwner, bm, lib, lib2, northLib, hr, otherOwner] = await Promise.all(
    ['owner', 'northowner', 'bm', 'lib', 'lib2', 'northlib', 'hr', 'otherowner'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  other = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Franchise', type: 'FRANCHISE' })).orgId;
  otherBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: other, code: 'OTH', name: 'Other', address, contact })).branchId;
  const grant = (u: TestUser, r: string[], branchIds: string[], orgId = org) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId, email: u.email, roles: r, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(northOwner, ['BRANCH_OWNER'], [north]);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(lib2, ['DELIVERY_PERSON'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(hr, ['HR_ADMIN'], ['*']);
  await grant(otherOwner, ['BRANCH_OWNER'], ['*'], other);
  await emailOn(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  // Whatever a test did, no secret reached a log line.
  for (const secret of [WIFI, NEW_WIFI, PUK]) expect(JSON.stringify(logged)).not.toContain(secret);
});

describe('keeping a password', () => {
  it('by those who keep the vault at the branch; sealed apart from the entry with its PIN; replayed not repeated; audited without either', async () => {
    expect(await failure(save({}, bm))).toBe('FORBIDDEN');
    expect(await failure(save({}, northOwner))).toBe('FORBIDDEN');
    expect(await failure(save({}, hr))).toBe('FORBIDDEN');
    expect(await failure(save({}, otherOwner))).toBe('FORBIDDEN');
    expect(await refusal(save({ value: undefined }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Enter the password.' });
    expect(await refusal(save({ roles: ['NO_SUCH_ROLE'] }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Choose roles from the list.' });
    expect(await refusal(save({ peopleUids: [northLib.uid] }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('works at this branch') });
    expect(await refusal(save({ kind: 'TELEPATHY' }))).toMatchObject({ reason: 'INVALID_INPUT' });

    const requestId = randomUUID();
    const first = await save({ extra: PUK }, owner, requestId);
    expect(await save({ extra: PUK }, owner, requestId)).toEqual(first);
    expect(Object.keys(first)).toEqual(['vaultEntryId']);
    expect((await db.collection(`orgs/${org}/vaultEntries`).count().get()).data().count).toBe(1);

    const entry = (await db.doc(`orgs/${org}/vaultEntries/${first.vaultEntryId}`).get()).data()!;
    expect(entry).toMatchObject({ where: 'Router under the counter', hasExtra: true, branchId: central });
    expect(entry).not.toHaveProperty('value');
    expect(entry).not.toHaveProperty('extra');
    const secrets = (await db.doc(`orgs/${org}/vaultSecrets/${first.vaultEntryId}`).get()).data()!;
    expect(isSealed(secrets.value)).toBe(true);
    expect(isSealed(secrets.extra)).toBe(true);

    const [audit] = await expectDetailsApart(org, 'vault.create', 'vault.manage');
    expect(audit.after).toMatchObject({ name: 'Reading room Wi-Fi', where: 'Router under the counter', valueChanged: true, extraChanged: true });
    // Nowhere in the organization's records, its audit log or the stored command results is a secret written plain.
    const text = await everything();
    expect(text).not.toContain(WIFI);
    expect(text).not.toContain(PUK);
  });

  it('a new password replaces the old one and keeps the PIN; the PIN is changed or taken away on its own; an archived entry is not changed', async () => {
    const { vaultEntryId } = await save({ extra: PUK });
    await save({ vaultEntryId, value: NEW_WIFI });
    expect(await reveal(vaultEntryId, lib)).toMatchObject({ value: NEW_WIFI, extra: PUK });
    // Changing who may open it alone keeps both.
    await save({ vaultEntryId, value: undefined, roles: ['LIBRARIAN', 'DELIVERY_PERSON'] });
    expect(await reveal(vaultEntryId, lib2)).toMatchObject({ value: NEW_WIFI, extra: PUK });
    expect(await refusal(save({ vaultEntryId, value: undefined, extra: 'x', removeExtra: true }))).toMatchObject({ reason: 'INVALID_INPUT' });
    await save({ vaultEntryId, value: undefined, removeExtra: true });
    expect(await reveal(vaultEntryId, lib)).toMatchObject({ value: NEW_WIFI, extra: null });
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('hasExtra')).toBe(false);
    const updates = await auditEntries(org, 'vault.update');
    expect(updates.map((u) => u.after.valueChanged).sort()).toEqual([false, false, true]);
    const text = await everything();
    for (const s of [WIFI, NEW_WIFI, PUK]) expect(text).not.toContain(s);

    expect(await failure(save({ vaultEntryId, branchId: north }))).toBe('INVALID_INPUT');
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
    expect([NEW_WIFI, `${NEW_WIFI}-b`]).toContain((await reveal(vaultEntryId, lib)).value);
    expect(await everything()).not.toContain(NEW_WIFI);
  });

  it('an entry for the whole organisation: only by those who keep the vault at every branch; shared with staff of any branch', async () => {
    const whole = { branchId: null, name: 'Domain and DNS', kind: 'DOMAIN', roles: [], peopleUids: [northLib.uid] };
    expect(await failure(save(whole, northOwner))).toBe('FORBIDDEN');
    const { vaultEntryId } = await save(whole);
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('branchId')).toBeNull();
    // Named, from another branch: opens it.
    expect((await reveal(vaultEntryId, northLib)).value).toBe(WIFI);
    expect(await failure(sendCode(vaultEntryId, lib))).toBe('FORBIDDEN');
    // A Branch Owner of one branch holds the right only there, not for the whole organisation's.
    expect(await failure(sendCode(vaultEntryId, northOwner))).toBe('FORBIDDEN');
    expect(await failure(call(entries.archive, northOwner, { orgId: org, vaultEntryId, reason: 'Not theirs' }))).toBe('FORBIDDEN');
    const choices = await call<{ staff: { uid: string }[] }>(entries.choices, owner, { orgId: org, branchId: null }, null);
    expect(choices.staff.map((s) => s.uid)).toEqual(expect.arrayContaining([northLib.uid, lib.uid]));
    expect(await failure(call(entries.choices, northOwner, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
  });
});

describe('the list of entries', () => {
  it('never carries a secret; those with the right see every entry, the others only what is shared with them', async () => {
    const { vaultEntryId } = await save({ extra: PUK });
    await save({ name: 'Billing laptop', kind: 'DEVICE', roles: ['BRANCH_OWNER'], peopleUids: [], value: 'laptop-pass-9' });
    const mine = await list(owner);
    expect(mine).toMatchObject({ canAdd: true, canAddForOrganisation: true, canAudit: true });
    expect(mine.entries.map((e) => e.name)).toEqual(['Billing laptop', 'Reading room Wi-Fi']);
    expect(mine.entries[1]).toMatchObject({ where: 'Router under the counter', hasExtra: true, canOpen: true, canManage: true, roles: ['LIBRARIAN'] });
    // A Senior Librarian sees every entry at their branch (vault.view) but opens only those shared with them.
    const seen = await list(bm);
    expect(seen.entries.map((e) => [e.name, e.canOpen, e.canManage])).toEqual([
      ['Billing laptop', false, false],
      ['Reading room Wi-Fi', false, false],
    ]);
    expect(seen.entries[0]).not.toHaveProperty('roles');
    expect(seen).toMatchObject({ canAdd: false, canAudit: false });
    expect(await failure(sendCode(vaultEntryId, bm))).toBe('FORBIDDEN');
    // A Librarian sees only what is shared with them, and nothing about who else may open it.
    expect((await list(lib)).entries.map((e) => e.id)).toEqual([vaultEntryId]);
    expect((await list(lib)).entries[0]).not.toHaveProperty('roles');
    expect((await list(lib)).entries[0]).not.toHaveProperty('lastShownBy');
    expect((await list(lib2)).entries).toEqual([]);
    expect(await failure(list(northLib))).toBe('FORBIDDEN');
    expect(await failure(list(otherOwner))).toBe('FORBIDDEN');
    expect(await failure(call(entries.list, lib, { orgId: org, branchId: central, show: 'ARCHIVED' }, null))).toBe('FORBIDDEN');
    for (const who of [owner, bm, lib]) {
      const text = JSON.stringify(await list(who));
      for (const s of [WIFI, PUK, 'laptop-pass-9']) expect(text).not.toContain(s);
    }
  });

  it('across every branch a person works at, with the whole organisation’s entries; never another branch’s or organisation’s', async () => {
    await save({ name: 'Central CCTV', kind: 'CCTV', roles: ['LIBRARIAN'] });
    await save({ branchId: north, name: 'North CCTV', kind: 'CCTV', roles: ['LIBRARIAN'] });
    await save({ branchId: null, name: 'GST portal', kind: 'GOVERNMENT', roles: ['LIBRARIAN'] });
    await save({ orgId: other, branchId: otherBranch, name: 'Franchise Wi-Fi', roles: ['LIBRARIAN'] }, otherOwner);
    const names = async (u: TestUser) => (await list(u, null)).entries.map((e) => e.name);
    expect(await names(owner)).toEqual(['Central CCTV', 'GST portal', 'North CCTV']);
    expect(await names(lib)).toEqual(['Central CCTV', 'GST portal']);
    expect(await names(northLib)).toEqual(['GST portal', 'North CCTV']);
    // vault.view at Central does not reach the whole organisation's entries (they need every branch).
    expect(await names(bm)).toEqual(['Central CCTV']);
    expect(await names(northOwner)).toEqual(['North CCTV']);
    expect(await names(hr)).toEqual([]);
    expect(await failure(call(entries.list, otherOwner, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
    // Archived ones only to those who keep the vault where they are.
    const { vaultEntryId } = await save({ name: 'Old router' });
    await call(entries.archive, owner, { orgId: org, vaultEntryId, reason: 'Router replaced' });
    expect((await list(owner, null, 'ARCHIVED')).entries.map((e) => e.name)).toEqual(['Old router']);
    expect((await list(northOwner, null, 'ARCHIVED')).entries).toEqual([]);
  });
});

describe('the list across branches', () => {
  /** Entries written straight to the store (as many as the test needs, faster than saving each). */
  async function many(branchId: string, n: number) {
    const ref = { uid: owner.uid, name: 'Owner' };
    for (let start = 0; start < n; start += 400) {
      const batch = db.batch();
      for (let i = start; i < Math.min(n, start + 400); i++) {
        batch.set(db.collection(`orgs/${org}/vaultEntries`).doc(), {
          branchId,
          name: `A ${String(i).padStart(4, '0')}`,
          kind: 'OTHER',
          username: '',
          url: '',
          where: '',
          notes: '',
          hasExtra: false,
          roles: ['LIBRARIAN'],
          people: [],
          peopleUids: [],
          status: 'ACTIVE',
          valueChangedBy: ref,
          shown: 0,
          lastShownBy: null,
          createdBy: ref,
        });
      }
      await batch.commit();
    }
  }
  type Listed = { entries: Row[]; cut: boolean };

  it('reads only the places a person works at, so another branch’s many entries never push theirs out; says when it is cut', async () => {
    await save({ name: 'Central CCTV', kind: 'CCTV' });
    await save({ branchId: null, name: 'GST portal', kind: 'GOVERNMENT' });
    // More entries at North than one list returns, all sorting before Central's.
    await many(north, 501);
    const mine = await call<Listed>(entries.list, lib, { orgId: org, branchId: null }, null);
    expect(mine.entries.map((e) => e.name)).toEqual(['Central CCTV', 'GST portal']);
    expect(mine.cut).toBe(false);
    // Someone at every branch reads them all: the list says it was cut, and one branch shows in full.
    const all = await call<Listed>(entries.list, owner, { orgId: org, branchId: null }, null);
    expect(all.entries).toHaveLength(500);
    expect(all.cut).toBe(true);
    const oneBranch = await call<Listed>(entries.list, owner, { orgId: org, branchId: central }, null);
    expect(oneBranch.entries.map((e) => e.name)).toEqual(['Central CCTV']);
    expect(oneBranch.cut).toBe(false);
  });

  it('leaves out the entries and openings of a branch where Passwords is off', async () => {
    const { vaultEntryId: centralEntry } = await save({ name: 'Central CCTV', kind: 'CCTV' });
    const { vaultEntryId: northEntry } = await save({ branchId: north, name: 'North CCTV', kind: 'CCTV' });
    await save({ branchId: null, name: 'GST portal', kind: 'GOVERNMENT' });
    await reveal(centralEntry, owner);
    await reveal(northEntry, owner);
    await call(modules.set, sa, { orgId: org, branchId: north, states: { vault: 'OFF' } });
    // Through the router, as the page calls it: On somewhere, so the list and the report go ahead without North.
    const listed = await call<Listed>(fns.api, owner, { action: 'vault-list', orgId: org, branchId: null }, null);
    expect(listed.entries.map((e) => e.name)).toEqual(['Central CCTV', 'GST portal']);
    expect(listed.entries.every((e) => e.canOpen)).toBe(true);
    const shown = await call<{ shows: { entryId: string }[] }>(fns.api, owner, { action: 'vault-report', orgId: org, branchId: null }, null);
    expect(shown.shows.map((s) => s.entryId)).toEqual([centralEntry]);
    expect(await failure(call(fns.api, owner, { action: 'vault-list', orgId: org, branchId: north }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, owner, { action: 'vault-report', orgId: org, vaultEntryId: northEntry }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, owner, { action: 'vault-sendCode', orgId: org, vaultEntryId: northEntry }, null))).toBe('MODULE_OFF');
    // Back on: North is listed again.
    await call(modules.set, sa, { orgId: org, branchId: north, states: { vault: 'ON' } });
    expect((await call<Listed>(fns.api, owner, { action: 'vault-list', orgId: org, branchId: null }, null)).entries.map((e) => e.name)).toEqual(['Central CCTV', 'GST portal', 'North CCTV']);
  });
});

describe('opening a password', () => {
  it('with a code emailed every time; recorded and audited without the value; the openings list shows each', async () => {
    const { vaultEntryId } = await save({ extra: PUK });
    const sent = await sendCode(vaultEntryId, lib);
    expect(sent).toMatchObject({ minutes: 5, triesLeft: 5, sentTo: expect.stringContaining('@stories.test') });
    const mail = logOnlyEmail.sent.at(-1)!;
    expect(mail.to).toBe(lib.email);
    expect(mail.text).toContain('Reading room Wi-Fi');
    expect(mail.text).toContain('Central');
    expect(mail.text).not.toContain(WIFI);
    const r = await tryOpen(vaultEntryId, lib, lastCode(lib));
    expect(r).toEqual({ opened: true, value: WIFI, extra: PUK, showSeconds: 60 });
    // Again, straight after: a new code is needed.
    expect(await failure(tryOpen(vaultEntryId, lib, lastCode(lib)))).toBe('NO_CODE');
    await reveal(vaultEntryId, lib);
    await reveal(vaultEntryId, owner);

    const shows = await auditEntries(org, 'vault.show');
    expect(shows.map((s) => s.actorUid).sort()).toEqual([lib.uid, lib.uid, owner.uid].sort());
    for (const s of shows) {
      expect(s.hasDetails).toBe(false);
      expect(s).toMatchObject({ entityId: vaultEntryId, branchId: central, before: null, after: null });
    }
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('shown')).toBe(3);

    const report = await call<{ shows: { by: { uid: string }; entryName: string }[] }>(entries.report, owner, { orgId: org, vaultEntryId }, null);
    expect(report.shows.map((s) => s.by.uid).sort()).toEqual([lib.uid, lib.uid, owner.uid].sort());
    expect(report.shows[0].entryName).toBe('Reading room Wi-Fi');
    expect((await call<{ shows: unknown[] }>(entries.report, owner, { orgId: org, branchId: null }, null)).shows).toHaveLength(3);
    expect(await failure(call(entries.report, bm, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, lib, { orgId: org, vaultEntryId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, northOwner, { orgId: org, vaultEntryId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, northOwner, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, otherOwner, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
    const text = await everything();
    expect(text).not.toContain(WIFI);
    expect(text).not.toContain(PUK);
  });

  it('who opened what, for someone given that right alone: their branch only, without keeping the vault', async () => {
    const { vaultEntryId } = await save();
    await reveal(vaultEntryId, lib);
    const { roleId } = await call<{ roleId: string }>(roles.save, sa, { orgId: org, name: 'Auditor', permissions: ['vault.audit'], branchIds: [central] });
    const auditor = await createUser('auditor@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: auditor.email, roles: [], customRoles: [roleId], branchIds: [central] });
    expect((await call<{ shows: unknown[] }>(entries.report, auditor, { orgId: org, vaultEntryId }, null)).shows).toHaveLength(1);
    expect((await call<{ shows: unknown[] }>(entries.report, auditor, { orgId: org, branchId: central }, null)).shows).toHaveLength(1);
    expect(await failure(call(entries.report, auditor, { orgId: org, branchId: north }, null))).toBe('FORBIDDEN');
    expect(await failure(call(entries.report, auditor, { orgId: org, branchId: null }, null))).toBe('FORBIDDEN');
    expect(await failure(sendCode(vaultEntryId, auditor))).toBe('FORBIDDEN');
    expect(await failure(save({ vaultEntryId, value: 'x' }, auditor))).toBe('FORBIDDEN');
  });

  it('who opened an entry last is part of the openings: only for those who may see them, not for those who only see or open', async () => {
    const { vaultEntryId } = await save();
    await reveal(vaultEntryId, lib);
    const make = async (name: string, permissions: string[]) => {
      const { roleId } = await call<{ roleId: string }>(roles.save, sa, { orgId: org, name, permissions, branchIds: [central] });
      const u = await createUser(`${name.toLowerCase().replace(/ /g, '-')}@stories.test`);
      await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles: [], customRoles: [roleId], branchIds: [central] });
      return u;
    };
    const facility = await make('Facility person', ['vault.reveal']);
    const viewer = await make('Desk viewer', ['vault.view']);
    const auditor = await make('Desk auditor', ['vault.view', 'vault.audit']);
    const row = async (u: TestUser) => (await list(u)).entries.find((e) => e.id === vaultEntryId)!;
    // vault.view alone (as a Senior Librarian has), vault.reveal alone, or the sharing: no last opening, no count.
    for (const u of [bm, viewer, facility, lib]) {
      const r = await row(u);
      expect(r).toBeDefined();
      for (const field of ['shown', 'lastShownBy', 'lastShownAt']) expect(r).not.toHaveProperty(field);
      expect(r.canAudit).toBe(false);
    }
    for (const u of [auditor, owner]) expect(await row(u)).toMatchObject({ shown: 1, lastShownBy: { uid: lib.uid }, lastShownAt: expect.any(String), canAudit: true });
  });

  it('refused in plain words to those it is not shared with, at another branch and in another organisation', async () => {
    const { vaultEntryId } = await save();
    expect(await refusal(sendCode(vaultEntryId, lib2))).toEqual({ reason: 'FORBIDDEN', message: 'This password isn’t shared with you. Ask the branch owner.' });
    for (const who of [northLib, northOwner, hr, otherOwner]) expect(await failure(sendCode(vaultEntryId, who))).toBe('FORBIDDEN');
    // A code is the person's own: lib asked for one, nobody else can use it.
    await sendCode(vaultEntryId, lib);
    expect(await failure(tryOpen(vaultEntryId, lib2, lastCode(lib)))).toBe('FORBIDDEN');
    expect(await failure(tryOpen(vaultEntryId, owner, lastCode(lib)))).toBe('NO_CODE');
    expect(logOnlyEmail.sent.map((m) => m.to)).toEqual([lib.email]);
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
  });

  it('a wrong code counts a try; the fifth uses the code up and is audited; an expired code opens nothing', async () => {
    const { vaultEntryId } = await save();
    await sendCode(vaultEntryId, lib);
    const code = lastCode(lib);
    expect(await refusal(tryOpen(vaultEntryId, lib, '12'))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('6 digits') });
    for (let left = 4; left >= 0; left--) expect(await tryOpen(vaultEntryId, lib, otherThan(code))).toEqual({ opened: false, triesLeft: left });
    expect(await failure(tryOpen(vaultEntryId, lib, code))).toBe('CODE_TRIES_USED');
    const [locked] = await auditEntries(org, 'vault.codeLocked');
    expect(locked).toMatchObject({ actorUid: lib.uid, entityId: vaultEntryId, branchId: central });

    await sendCode(vaultEntryId, lib);
    await db.doc(`orgs/${org}/vaultCodes/${lib.uid}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await refusal(tryOpen(vaultEntryId, lib, lastCode(lib)))).toMatchObject({ reason: 'CODE_EXPIRED', message: expect.stringContaining('expired') });
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
  });

  it('a code is bound to its entry and used once; a newer code replaces the older; the same code twice at once opens once', async () => {
    const { vaultEntryId } = await save();
    const { vaultEntryId: laptop } = await save({ name: 'Billing laptop', kind: 'DEVICE', value: 'laptop-pass-9' });
    await sendCode(vaultEntryId, lib);
    expect(await refusal(tryOpen(laptop, lib, lastCode(lib)))).toMatchObject({ reason: 'NO_CODE', message: expect.stringContaining('another password') });
    const older = lastCode(lib);
    await sendCode(vaultEntryId, lib);
    const newer = lastCode(lib);
    if (older !== newer) expect(await tryOpen(vaultEntryId, lib, older)).toEqual({ opened: false, triesLeft: 4 });
    const both = await Promise.allSettled([tryOpen(vaultEntryId, lib, newer), tryOpen(vaultEntryId, lib, newer)]);
    expect(both.filter((b) => b.status === 'fulfilled' && b.value.opened)).toHaveLength(1);
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('shown')).toBe(1);
    // Replayed: nothing waits any more.
    expect(await failure(tryOpen(vaultEntryId, lib, newer))).toBe('NO_CODE');
  });

  it('the right to open works alongside the sharing: a role with it opens every entry at its branch, named or not', async () => {
    const { vaultEntryId } = await save({ roles: ['BRANCH_OWNER'] });
    const { roleId } = await call<{ roleId: string }>(roles.save, sa, { orgId: org, name: 'Facility person', permissions: ['vault.reveal'], branchIds: [central] });
    const facility = await createUser('facility@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: facility.email, roles: [], customRoles: [roleId], branchIds: [central] });
    expect((await list(facility)).entries.map((e) => [e.id, e.canOpen, e.canManage])).toEqual([[vaultEntryId, true, false]]);
    expect((await reveal(vaultEntryId, facility)).value).toBe(WIFI);
    // Not at another branch, and not the whole organisation's.
    const { vaultEntryId: northEntry } = await save({ branchId: north, roles: ['BRANCH_OWNER'] });
    const { vaultEntryId: whole } = await save({ branchId: null, roles: ['BRANCH_OWNER'] });
    expect(await failure(sendCode(northEntry, facility))).toBe('FORBIDDEN');
    expect(await failure(sendCode(whole, facility))).toBe('FORBIDDEN');
    // Sharing by name opens it for someone without the right.
    expect(await failure(sendCode(vaultEntryId, lib2))).toBe('FORBIDDEN');
    await save({ vaultEntryId, value: undefined, roles: [], peopleUids: [lib2.uid] });
    expect((await reveal(vaultEntryId, lib2)).value).toBe(WIFI);
  });

  it('refused while archived, while Passwords is off, before the second sign-in step, and while email is not set up', async () => {
    const { vaultEntryId } = await save();
    await sendCode(vaultEntryId, lib);
    await call(entries.archive, owner, { orgId: org, vaultEntryId, reason: 'Router replaced' });
    // Even with a code asked for before.
    expect(await failure(tryOpen(vaultEntryId, lib, lastCode(lib)))).toBe('VAULT_ARCHIVED');
    expect(await failure(sendCode(vaultEntryId, lib))).toBe('VAULT_ARCHIVED');
    await call(entries.restore, owner, { orgId: org, vaultEntryId, reason: 'Archived by mistake' });

    // An owner's role asks for the second step: a fresh sign-in that hasn't passed it is refused.
    expect(await failure(sendCode(vaultEntryId, signedInAgain(owner)))).toBe('SECOND_STEP_REQUIRED');

    await call(modules.set, sa, { orgId: org, branchId: central, states: { vault: 'OFF' } });
    expect(await failure(call(fns.api, lib, { action: 'vault-sendCode', orgId: org, vaultEntryId }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, lib, { action: 'vault-open', orgId: org, vaultEntryId, code: '123456' }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, owner, { action: 'vault-list', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
    await call(modules.set, sa, { orgId: org, branchId: central, states: { vault: 'ON' } });

    await emailOn(false);
    expect(await refusal(sendCode(vaultEntryId, lib))).toMatchObject({ reason: 'EMAIL_NOT_CONFIGURED', message: expect.stringContaining('Email isn’t set up') });
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
  });

  it('at most 20 codes and 30 tries an hour for a person', async () => {
    const { vaultEntryId } = await save();
    await useUp(`vault-sendCode:uid:${lib.uid}`, 20);
    expect(await failure(sendCode(vaultEntryId, lib))).toBe('RATE_LIMITED');
    await sendCode(vaultEntryId, owner);
    await useUp(`vault-open:uid:${owner.uid}`, 30);
    expect(await failure(tryOpen(vaultEntryId, owner, lastCode(owner)))).toBe('RATE_LIMITED');
  });

  it('a value that will not open is refused in plain words and logged by its place, with nothing recorded and the code kept', async () => {
    const { vaultEntryId } = await save();
    // Copied from another entry: sealed for that place, it does not open here.
    const otherEntry = await save({ name: 'Other', value: NEW_WIFI });
    const copied = (await db.doc(`orgs/${org}/vaultSecrets/${otherEntry.vaultEntryId}`).get()).get('value') as string;
    await db.doc(`orgs/${org}/vaultSecrets/${vaultEntryId}`).update({ value: copied });
    await sendCode(vaultEntryId, lib);
    expect(await refusal(tryOpen(vaultEntryId, lib, lastCode(lib)))).toMatchObject({ reason: 'VAULT_UNREADABLE', message: expect.stringContaining('enter it again') });
    expect(JSON.stringify(logged)).toContain(`vaultSecrets/${vaultEntryId}`);
    expect(await auditEntries(org, 'vault.show')).toEqual([]);
    expect((await db.doc(`orgs/${org}/vaultCodes/${lib.uid}`).get()).exists).toBe(true);
  });

  it('two opening it at once, each with their own code: both get it, both are recorded', async () => {
    const { vaultEntryId } = await save({ peopleUids: [lib2.uid] });
    await sendCode(vaultEntryId, lib);
    await sendCode(vaultEntryId, lib2);
    const both = await Promise.all([tryOpen(vaultEntryId, lib, lastCode(lib)), tryOpen(vaultEntryId, lib2, lastCode(lib2))]);
    expect(both.map((b) => (b.opened ? b.value : null))).toEqual([WIFI, WIFI]);
    expect((await db.doc(`orgs/${org}/vaultEntries/${vaultEntryId}`).get()).get('shown')).toBe(2);
    expect((await db.collection(`orgs/${org}/vaultShows`).get()).size).toBe(2);
  });
});
