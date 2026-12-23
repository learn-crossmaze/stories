import { randomUUID } from 'node:crypto';

import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as fill from '../../src/printkit/fill.js';
import * as items from '../../src/printkit/items.js';
import { address, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// The print and brand kit (docs/PRINT_KIT.md, D84): head office's library of print-ready files, kept by head office
// for every organization; branch managers of any organization browse, download (counted) and fill items in with their
// branch's details. Synthetic data only.

let sa: TestUser, hoOwner: TestUser, web: TestUser, hoLib: TestUser, frOwner: TestUser, frSenior: TestUser, frLib: TestUser;
let ho: string, hoBranch: string, fr: string, frBranch: string, frOther: string;
let pdf: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]).toString('base64');
const platformAudit = async (action: string) => (await db.collection('platformAuditLogs').where('action', '==', action).get()).docs.map((d) => d.data());
const saveItem = (extra: Record<string, unknown> = {}, by = hoOwner, requestId?: string) =>
  call<{ printItemId: string }>(
    items.save,
    by,
    { title: 'Join us poster', category: 'POSTER', size: 'A3 (297 × 420 mm)', description: 'For the front window.', fill: { place: 'BOTTOM', qr: 'JOIN' }, ...extra },
    requestId,
  ).then((r) => r.printItemId);
const addVersion = (printItemId: string, content = pdf, by = web, requestId?: string) =>
  call<{ number: number; versionId: string }>(items.addVersion, by, { printItemId, note: 'First print', file: { fileName: 'poster.pdf', content } }, requestId);
const list = (by: TestUser, orgId = fr) => call<{ items: { id: string; isNew: boolean; current: { number: number } | null }[]; canManage: boolean }>(items.list, by, { orgId }, null);
const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'printkit.new').get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  const doc = await PDFDocument.create();
  doc.addPage([842, 1191]);
  pdf = Buffer.from(await doc.save()).toString('base64');
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hoOwner, web, hoLib, frOwner, frSenior, frLib] = await Promise.all(['hoowner', 'web', 'holib', 'frowner', 'frsenior', 'frlib'].map((n) => createUser(`${n}@stories.test`)));
  ho = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  hoBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: ho, code: 'CEN', name: 'Central', address, contact })).branchId;
  fr = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Jayanagar', type: 'FRANCHISE' })).orgId;
  frBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: fr, code: 'JAY', name: 'Jayanagar', address, contact })).branchId;
  frOther = (await call<{ branchId: string }>(branches.create, sa, { orgId: fr, code: 'BSK', name: 'Basavanagudi', address, contact })).branchId;
  const grant = (u: TestUser, orgId: string, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId, email: u.email, roles, branchIds });
  await grant(hoOwner, ho, ['BRANCH_OWNER'], ['*']);
  await grant(web, ho, ['WEBSITE_EDITOR'], ['*']);
  await grant(hoLib, ho, ['LIBRARIAN'], [hoBranch]);
  await grant(frOwner, fr, ['BRANCH_OWNER'], ['*']);
  await grant(frSenior, fr, ['SENIOR_LIBRARIAN'], [frBranch]);
  await grant(frLib, fr, ['LIBRARIAN'], [frBranch]);
});

describe('head office keeps the kit', () => {
  it('adds items and their versions (branches are told, once); a franchise can’t; replayed not repeated; audited', async () => {
    expect(await failure(saveItem({}, frOwner))).toBe('FORBIDDEN');
    expect(await failure(saveItem({}, hoLib))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const itemId = await saveItem({}, hoOwner, requestId);
    expect(await saveItem({}, hoOwner, requestId)).toBe(itemId);
    // Not shown to branches until it has a file.
    expect((await list(frSenior)).items).toEqual([]);
    expect((await list(hoOwner, ho)).items.map((i) => i.id)).toEqual([itemId]);

    expect(await failure(addVersion(itemId, pdf, frOwner))).toBe('FORBIDDEN');
    // An item that takes the branch's details needs a PDF.
    expect(await failure(addVersion(itemId, PNG))).toBe('INVALID_INPUT');
    const versionRequest = randomUUID();
    expect(await addVersion(itemId, pdf, web, versionRequest)).toMatchObject({ number: 1 });
    expect(await addVersion(itemId, pdf, web, versionRequest)).toMatchObject({ number: 1 });
    expect(await notices(frSenior)).toHaveLength(1);
    expect(await notices(frOwner)).toHaveLength(1);
    expect(await notices(hoOwner)).toHaveLength(1);
    expect(await notices(frLib)).toHaveLength(0);

    const seen = await list(frSenior);
    expect(seen.canManage).toBe(false);
    expect(seen.items).toEqual([expect.objectContaining({ id: itemId, isNew: true, current: expect.objectContaining({ number: 1 }) })]);
    expect(JSON.stringify(seen)).not.toContain('printkit/');
    expect(await failure(list(frLib))).toBe('FORBIDDEN');
    expect(await platformAudit('printkit.create')).toHaveLength(1);
    expect((await platformAudit('printkit.addVersion'))[0]).toMatchObject({ entityId: itemId, after: { number: 1, file: 'poster.pdf' } });
  });

  it('archives an item with a reason (branches no longer see it) and brings it back; wrong states refused', async () => {
    const itemId = await saveItem();
    await addVersion(itemId);
    expect(await failure(call(items.archive, frOwner, { printItemId: itemId, reason: 'Old design' }))).toBe('FORBIDDEN');
    await call(items.archive, hoOwner, { printItemId: itemId, reason: 'Old design' });
    expect((await list(frSenior)).items).toEqual([]);
    expect(await failure(call(items.download, frSenior, { orgId: fr, printItemId: itemId }, null))).toBe('NOT_FOUND');
    expect(await failure(call(items.archive, hoOwner, { printItemId: itemId, reason: 'Twice' }))).toBe('PRINT_ITEM_ARCHIVED');
    expect(await failure(addVersion(itemId))).toBe('PRINT_ITEM_ARCHIVED');
    expect(await failure(call(items.list, frSenior, { orgId: fr, show: 'ARCHIVED' }, null))).toBe('FORBIDDEN');
    expect((await call<{ items: unknown[] }>(items.list, hoOwner, { orgId: ho, show: 'ARCHIVED' }, null)).items).toHaveLength(1);
    await call(items.restore, hoOwner, { printItemId: itemId, reason: 'Still in use' });
    expect(await failure(call(items.restore, hoOwner, { printItemId: itemId, reason: 'Twice' }))).toBe('NOT_ARCHIVED');
    expect((await list(frSenior)).items).toHaveLength(1);
    expect(await platformAudit('printkit.archive')).toEqual([expect.objectContaining({ reason: 'Old design' })]);
  });

  it('two versions added at once get their own numbers', async () => {
    const itemId = await saveItem();
    const both = await Promise.all([addVersion(itemId), addVersion(itemId, pdf, hoOwner)]);
    expect(both.map((b) => b.number).sort()).toEqual([1, 2]);
    const versions = await call<{ versions: { number: number }[] }>(items.versions, hoOwner, { printItemId: itemId }, null);
    expect(versions.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(await failure(call(items.versions, frOwner, { printItemId: itemId }, null))).toBe('FORBIDDEN');
  });
});

describe('branches take items', () => {
  it('download the current file, counted for the item and their organization; earlier versions only for head office', async () => {
    const itemId = await saveItem({ fill: null, category: 'LOGO', title: 'Logo pack' });
    const first = await addVersion(itemId, PNG);
    await addVersion(itemId, pdf);
    const got = await call<{ content: string; contentType: string }>(items.download, frSenior, { orgId: fr, printItemId: itemId }, null);
    expect(got).toMatchObject({ content: pdf, contentType: 'application/pdf' });
    expect(await failure(call(items.download, frSenior, { orgId: fr, printItemId: itemId, versionId: first.versionId }, null))).toBe('FORBIDDEN');
    expect((await call<{ content: string }>(items.download, hoOwner, { orgId: ho, printItemId: itemId, versionId: first.versionId }, null)).content).toBe(PNG);
    expect(await failure(call(items.download, frLib, { orgId: fr, printItemId: itemId }, null))).toBe('FORBIDDEN');
    // Someone of another organization can't take items for this one.
    expect(await failure(call(items.download, hoLib, { orgId: fr, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('downloads')).toBe(2);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('downloads')).toBe(1);
    const use = await call<{ use: { orgId: string; downloads: number }[] }>(items.versions, hoOwner, { printItemId: itemId }, null);
    expect(use.use).toEqual(expect.arrayContaining([expect.objectContaining({ orgId: fr, downloads: 1 }), expect.objectContaining({ orgId: ho, downloads: 1 })]));
    // 2026-12-20 (review): head office's keeper taking an item for a franchise, or naming an organization that doesn't
    // exist, counts for the item alone: no organization's use changes from outside it.
    await call(items.download, web, { orgId: fr, printItemId: itemId }, null);
    await call(items.download, sa, { orgId: 'no-such-org', printItemId: itemId }, null);
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('downloads')).toBe(4);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('downloads')).toBe(1);
    expect((await db.doc(`orgs/no-such-org/printKitUse/${itemId}`).get()).exists).toBe(false);
    // Not fillable: plain words.
    expect(await failure(call(fill.fillItem, frSenior, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('PRINT_ITEM_NOT_FILLABLE');
  });

  it('fill one in with their branch’s details, only at their own branch; counted', async () => {
    const itemId = await saveItem();
    await addVersion(itemId);
    const out = await call<{ fileName: string; contentType: string; content: string }>(fill.fillItem, frSenior, { orgId: fr, branchId: frBranch, printItemId: itemId }, null);
    expect(out).toMatchObject({ fileName: 'join-us-poster-jay.pdf', contentType: 'application/pdf' });
    const filled = await PDFDocument.load(Buffer.from(out.content, 'base64'));
    expect(filled.getPageCount()).toBe(1);
    expect(out.content).not.toBe(pdf);
    expect(await failure(call(fill.fillItem, frSenior, { orgId: fr, branchId: frOther, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(fill.fillItem, frLib, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(fill.fillItem, hoOwner, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('fills')).toBe(1);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('fills')).toBe(1);
  });

  it('switched off by head office, every organization is refused', async () => {
    const itemId = await saveItem();
    await addVersion(itemId);
    expect(await failure(call(modules.set, sa, { orgId: fr, branchId: null, states: { printkit: 'OFF' } }))).toBe('INVALID_INPUT');
    await call(modules.set, sa, { orgId: ho, branchId: null, states: { printkit: 'OFF' } });
    expect(await failure(call(fns.api, frSenior, { action: 'printkit-list', orgId: fr }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, hoOwner, { action: 'printkit-save', title: 'x', category: 'POSTER', size: 'A4' }))).toBe('MODULE_OFF');
  });
});
