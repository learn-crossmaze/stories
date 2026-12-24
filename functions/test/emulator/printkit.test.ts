import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as fill from '../../src/printkit/fill.js';
import * as items from '../../src/printkit/items.js';
import { closePasses } from '../../src/printkit/passes.js';
import * as uploads from '../../src/printkit/uploads.js';
import { address, auditEntries, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// The print & brand kit (docs/PRINT_KIT.md, D84, D160): head office's items, seen by every organization, and each
// organization's own (a branch's, seen only at that branch, or the whole organization's); files uploaded by the
// browser straight to Storage into a slot the server opened, checked before they are recorded, read back with a pass;
// a preview of each print file's first page made after the commit. Synthetic data only.

let sa: TestUser, hoOwner: TestUser, web: TestUser, hoLib: TestUser, frOwner: TestUser, frSenior: TestUser, frOtherSenior: TestUser, frLib: TestUser;
let ho: string, hoBranch: string, fr: string, frBranch: string, frOther: string;
let pdf: Buffer;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
const CDR = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 1), Buffer.from('CDRvvers'), Buffer.alloc(64, 2)]);
const AI = Buffer.concat([Buffer.from('%PDF-1.6\n%AI file'), Buffer.alloc(64, 4)]);
/** A PDF whose first bytes are right but that pdf-lib won't open (it says it is encrypted): it can't be filled in. */
async function lockedPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard' });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
/** The start of a PNG saying it is `side` × `side` pixels (no picture after it). */
function bigPng(side: number) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(side, 8);
  ihdr.writeUInt32BE(side, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(64)]);
}
const platformAudit = async (action: string) => (await db.collection('platformAuditLogs').where('action', '==', action).get()).docs.map((d) => d.data());
const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'printkit.new').get()).docs.map((d) => d.data());

type Kit = 'HEAD_OFFICE' | 'OWN';
interface Target {
  orgId: string;
  kit: Kit;
}
const HO = (): Target => ({ orgId: ho, kit: 'HEAD_OFFICE' });

const saveItem = (extra: Record<string, unknown> = {}, by = hoOwner, requestId?: string) =>
  call<{ printItemId: string }>(
    items.save,
    by,
    {
      orgId: ho,
      kit: 'HEAD_OFFICE',
      title: 'Join us poster',
      category: 'POSTER',
      size: 'A3 (297 × 420 mm)',
      material: '300 gsm art card',
      colours: 'CMYK',
      finish: 'Matte lamination',
      description: 'For the front window.',
      fill: { place: 'BOTTOM', qr: 'JOIN' },
      ...extra,
    },
    requestId,
  ).then((r) => r.printItemId);

/** A token the Storage emulator takes for a browser signed in as `uid` (it doesn't check the signature). */
function bearer(uid: string) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({
    iss: 'https://securetoken.google.com/demo-storymaze',
    aud: 'demo-storymaze',
    sub: uid,
    user_id: uid,
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { sign_in_provider: 'password' },
  })}.`;
}
const storageBase = () => `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST}/v0/b/${bucket().name}/o`;

/** Uploads a file as the Firebase Storage API takes one from a browser signed in as `uid`; the answer's status. */
async function uploadAs(uid: string | null, path: string, bytes: Buffer, contentType: string) {
  const res = await fetch(`${storageBase()}?uploadType=media&name=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': contentType, ...(uid ? { Authorization: `Bearer ${bearer(uid)}` } : {}) },
    body: new Uint8Array(bytes),
  });
  return res.status;
}
/** Reads a stored file as a browser signed in as `uid`: the status, and the bytes when it may. */
async function readAs(uid: string | null, path: string) {
  const res = await fetch(`${storageBase()}/${encodeURIComponent(path)}?alt=media`, { headers: uid ? { Authorization: `Bearer ${bearer(uid)}` } : {} });
  return { status: res.status, bytes: res.ok ? Buffer.from(await res.arrayBuffer()) : null };
}

interface Slot {
  role: 'PRINT' | 'CDR' | 'AI';
  slotId: string;
  path: string;
  contentType: string;
}
const start = (by: TestUser, t: Target, printItemId: string, files: { role: string; fileName: string; size: number; contentType?: string }[]) =>
  call<{ uploads: Slot[] }>(uploads.startUpload, by, { ...t, printItemId, files }).then((r) => r.uploads);

/** Opens slots for the files, uploads each as the browser would, and adds the version. */
async function addVersion(
  by: TestUser,
  t: Target,
  printItemId: string,
  print: { bytes: Buffer; type: string; name?: string } = { bytes: pdf, type: 'application/pdf' },
  more: { cdr?: Buffer; ai?: Buffer; requestId?: string } = {},
) {
  const files = [{ role: 'PRINT', fileName: print.name ?? 'poster.pdf', size: print.bytes.length, contentType: print.type }];
  if (more.cdr) files.push({ role: 'CDR', fileName: 'poster.cdr', size: more.cdr.length, contentType: '' });
  if (more.ai) files.push({ role: 'AI', fileName: 'poster.ai', size: more.ai.length, contentType: '' });
  const slots = await start(by, t, printItemId, files);
  for (const s of slots) expect(await uploadAs(by.uid, s.path, s.role === 'PRINT' ? print.bytes : s.role === 'CDR' ? more.cdr! : more.ai!, s.contentType)).toBe(200);
  const id = (role: string) => slots.find((s) => s.role === role)?.slotId ?? null;
  return call<{ number: number; versionId: string }>(uploads.addVersion, by, { ...t, printItemId, note: 'First print', print: id('PRINT'), cdr: id('CDR'), ai: id('AI') }, more.requestId);
}

type Row = { id: string; kit: Kit; branchId: string | null; isNew: boolean; canManage: boolean; current: { number: number; thumbUrl: string | null; cdr: unknown } | null };
const list = (by: TestUser, orgId = fr, show = 'ACTIVE') => call<{ items: Row[]; canManage: boolean; ownBranches: string[] }>(items.list, by, { orgId, show }, null);
const ids = async (by: TestUser, orgId = fr) => (await list(by, orgId)).items.map((i) => i.id).sort();

beforeEach(async () => {
  await resetEmulators();
  const doc = await PDFDocument.create();
  const page = doc.addPage([842, 1191]);
  page.drawText('Join us', { x: 100, y: 1000, size: 60, font: await doc.embedFont(StandardFonts.Helvetica) });
  pdf = Buffer.from(await doc.save());
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hoOwner, web, hoLib, frOwner, frSenior, frOtherSenior, frLib] = await Promise.all(
    ['hoowner', 'web', 'holib', 'frowner', 'frsenior', 'frothersenior', 'frlib'].map((n) => createUser(`${n}@stories.test`)),
  );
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
  await grant(frOtherSenior, fr, ['SENIOR_LIBRARIAN'], [frOther]);
  await grant(frLib, fr, ['LIBRARIAN'], [frBranch]);
});

describe('head office keeps its kit', () => {
  it('adds items with their details; a franchise can’t; replayed not repeated; audited', async () => {
    expect(await failure(saveItem({}, frOwner))).toBe('FORBIDDEN');
    expect(await failure(saveItem({ orgId: fr }, frOwner))).toBe('FORBIDDEN');
    expect(await failure(saveItem({}, hoLib))).toBe('FORBIDDEN');
    // Head office's items are for everyone: not one branch's.
    expect(await failure(saveItem({ branchId: hoBranch }))).toBe('INVALID_INPUT');
    // A category head office's list doesn't offer.
    expect(await failure(saveItem({ category: 'NO_SUCH' }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    const itemId = await saveItem({}, hoOwner, requestId);
    expect(await saveItem({}, hoOwner, requestId)).toBe(itemId);
    expect((await db.doc(`printKitItems/${itemId}`).get()).data()).toMatchObject({ material: '300 gsm art card', colours: 'CMYK', finish: 'Matte lamination', orgId: null, branchId: null });
    // Not shown to branches until it has a file.
    expect((await list(frSenior)).items).toEqual([]);
    expect(await ids(hoOwner, ho)).toEqual([itemId]);
    expect(await platformAudit('printkit.create')).toEqual([expect.objectContaining({ entityId: itemId, after: expect.objectContaining({ material: '300 gsm art card' }) })]);
    await saveItem({ printItemId: itemId, material: 'Sunboard', fill: null }, web);
    expect((await platformAudit('printkit.update'))[0]).toMatchObject({ before: expect.objectContaining({ material: '300 gsm art card' }), after: expect.objectContaining({ material: 'Sunboard' }) });
  });

  it('uploads a version straight to Storage, checked, then tells every organisation once and makes its preview', async () => {
    const itemId = await saveItem();
    // Only a keeper opens slots.
    expect(await failure(start(frOwner, HO(), itemId, [{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const v = await addVersion(web, HO(), itemId, undefined, { cdr: CDR, ai: AI, requestId });
    expect(v.number).toBe(1);
    expect(await notices(frSenior)).toHaveLength(1);
    expect(await notices(frOwner)).toHaveLength(1);
    expect(await notices(hoOwner)).toHaveLength(1);
    expect(await notices(frLib)).toHaveLength(0);
    expect((await notices(frSenior))[0]).toMatchObject({ link: `/ops/brand-kit?item=${itemId}`, body: 'Join us poster' });

    const item = (await db.doc(`printKitItems/${itemId}`).get()).data()!;
    expect(item.current).toMatchObject({
      number: 1,
      fileName: 'poster.pdf',
      contentType: 'application/pdf',
      cdr: { fileName: 'poster.cdr', contentType: 'application/vnd.corel-draw' },
      ai: { fileName: 'poster.ai' },
    });
    // The preview: the first page, at most 640 px, kept beside the file; the slot is the file's record.
    expect(item.current.thumb).toMatchObject({ width: expect.any(Number), height: 640 });
    expect(item.current.thumb.width).toBeLessThan(640);
    const [thumbBytes] = await bucket().file(item.current.thumb.path).download();
    expect(thumbBytes.subarray(8, 12).toString()).toBe('WEBP');
    const slot = (await db.doc(`printKitFiles/${item.current.slotId}`).get()).data()!;
    expect(slot).toMatchObject({ status: 'KEPT', path: item.current.path, thumb: item.current.thumb });
    expect(slot.expireAt).toBeUndefined();

    const seen = await list(frSenior);
    expect(seen.items).toEqual([
      expect.objectContaining({ id: itemId, isNew: true, canManage: false, current: expect.objectContaining({ number: 1, cdr: expect.objectContaining({ fileName: 'poster.cdr' }) }) }),
    ]);
    expect(seen.items[0].current!.thumbUrl).toContain(`token=${item.current.thumb.token}`);
    // Where a file is kept never leaves the server.
    expect(JSON.stringify(seen)).not.toContain('printkit-files/');

    // Replayed, not repeated: no second version, no second notice.
    const replay = await call<{ number: number }>(
      uploads.addVersion,
      web,
      { ...HO(), printItemId: itemId, note: 'First print', print: item.current.slotId, cdr: item.current.cdr.slotId, ai: item.current.ai.slotId },
      requestId,
    );
    expect(replay.number).toBe(1);
    expect(await notices(frSenior)).toHaveLength(1);
    // A slot already kept can't make another version.
    expect(await failure(call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: item.current.slotId }))).toBe('PRINT_UPLOAD_MISSING');
    expect((await platformAudit('printkit.addVersion'))[0]).toMatchObject({ entityId: itemId, after: { number: 1, file: 'poster.pdf', cdr: 'poster.cdr', ai: 'poster.ai', note: 'First print' } });
  });

  it('records a file only once it is there, of the size and kind its slot says', async () => {
    const itemId = await saveItem({ fill: null });
    const opened = (files: { role: string; fileName: string; size: number; contentType?: string }[]) => start(web, HO(), itemId, files);
    // Not uploaded at all.
    const [missing] = await opened([{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]);
    expect(await failure(call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: missing.slotId }))).toBe('PRINT_UPLOAD_MISSING');
    // Someone else's slot.
    expect(await failure(call(uploads.addVersion, hoOwner, { ...HO(), printItemId: itemId, print: missing.slotId }))).toBe('INVALID_INPUT');
    // The bytes aren't the PDF they claim to be (the size matches, the type is what the slot says).
    const fake = Buffer.alloc(pdf.length, 0x41);
    const [liar] = await opened([{ role: 'PRINT', fileName: 'p.pdf', size: fake.length, contentType: 'application/pdf' }]);
    expect(await uploadAs(web.uid, liar.path, fake, 'application/pdf')).toBe(200);
    expect(await failure(call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: liar.slotId }))).toBe('INVALID_INPUT');
    // A designer's file that isn't one.
    const [print, cdr] = await opened([
      { role: 'PRINT', fileName: 'p.png', size: PNG.length, contentType: 'image/png' },
      { role: 'CDR', fileName: 'p.cdr', size: PNG.length },
    ]);
    expect(await uploadAs(web.uid, print.path, PNG, 'image/png')).toBe(200);
    expect(await uploadAs(web.uid, cdr.path, PNG, 'application/vnd.corel-draw')).toBe(200);
    expect(await failure(call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: print.slotId, cdr: cdr.slotId }))).toBe('INVALID_INPUT');
    // A slot of the wrong kind for its place.
    expect(await failure(call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: cdr.slotId }))).toBe('INVALID_INPUT');
    // What may be asked for at all: 30 MB at most, a .cdr named so, a print file of a kind printers take.
    expect(await failure(opened([{ role: 'PRINT', fileName: 'p.pdf', size: 31 * 1024 * 1024, contentType: 'application/pdf' }]))).toBe('INVALID_INPUT');
    expect(await failure(opened([{ role: 'CDR', fileName: 'p.zip', size: 10 }]))).toBe('INVALID_INPUT');
    expect(await failure(opened([{ role: 'PRINT', fileName: 'p.gif', size: 10, contentType: 'image/gif' }]))).toBe('INVALID_INPUT');
    // An item branches fill in takes a PDF of 7 MB at most.
    const fillable = await saveItem();
    expect(await failure(start(web, HO(), fillable, [{ role: 'PRINT', fileName: 'p.png', size: PNG.length, contentType: 'image/png' }]))).toBe('INVALID_INPUT');
    expect(await failure(start(web, HO(), fillable, [{ role: 'PRINT', fileName: 'p.pdf', size: 8_000_000, contentType: 'application/pdf' }]))).toBe('INVALID_INPUT');
  });

  it('Storage takes only the file its slot names, from its person, once, before it expires', async () => {
    const itemId = await saveItem({ fill: null });
    const [s] = await start(web, HO(), itemId, [{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]);
    expect(await uploadAs(null, s.path, pdf, 'application/pdf')).toBe(403);
    expect(await uploadAs(hoOwner.uid, s.path, pdf, 'application/pdf')).toBe(403);
    expect(await uploadAs(web.uid, s.path, Buffer.concat([pdf, Buffer.from('x')]), 'application/pdf')).toBe(403);
    expect(await uploadAs(web.uid, s.path, pdf, 'image/png')).toBe(403);
    expect(await uploadAs(web.uid, s.path.replace('print.pdf', 'other.pdf'), pdf, 'application/pdf')).toBe(403);
    expect(await uploadAs(web.uid, `printkit-files/${randomUUID()}/print.pdf`, pdf, 'application/pdf')).toBe(403);
    expect(await uploadAs(web.uid, s.path, pdf, 'application/pdf')).toBe(200);
    // Once: not replaced afterwards.
    expect(await uploadAs(web.uid, s.path, pdf, 'application/pdf')).toBe(403);
    // Nobody reads it without a pass, its uploader included.
    expect((await readAs(web.uid, s.path)).status).toBe(403);
    // An expired slot takes nothing.
    const [late] = await start(web, HO(), itemId, [{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]);
    await db.doc(`printKitFiles/${late.slotId}`).update({ expiresAt: new Date(Date.now() - 60_000) });
    expect(await uploadAs(web.uid, late.path, pdf, 'application/pdf')).toBe(403);
  });

  // 2026-12-24: whether a PDF can be filled in is recorded on each version; an item is set to take the branch's details
  // only when its current PDF can (an older version that doesn't say is opened first).
  it('takes the branch’s details only with a PDF that opens', async () => {
    const locked = await lockedPdf();
    const itemId = await saveItem({ fill: null });
    const fillOn = { printItemId: itemId, fill: { place: 'BOTTOM', qr: 'JOIN' } };
    await addVersion(web, HO(), itemId, { bytes: locked, type: 'application/pdf', name: 'locked.pdf' });
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('current.fillable')).toBe(false);
    expect(await failure(saveItem(fillOn, web))).toBe('INVALID_INPUT');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('fill')).toBeNull();
    // A version that opens: now it may.
    await addVersion(web, HO(), itemId);
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('current.fillable')).toBe(true);
    await saveItem(fillOn, web);
    // An item that takes the details refuses a version that can't be filled in.
    expect(await failure(addVersion(web, HO(), itemId, { bytes: locked, type: 'application/pdf', name: 'locked.pdf' }))).toBe('INVALID_INPUT');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('version')).toBe(2);
    // A version from before versions recorded it is opened when the item is set to take the details.
    const older = await saveItem({ fill: null, title: 'Older poster' });
    await addVersion(web, HO(), older, { bytes: locked, type: 'application/pdf', name: 'locked.pdf' });
    await db.doc(`printKitItems/${older}`).update({ 'current.fillable': FieldValue.delete() });
    expect(await failure(saveItem({ printItemId: older, title: 'Older poster', fill: { place: 'TOP', qr: 'NONE' } }, web))).toBe('INVALID_INPUT');
    const fine = await saveItem({ fill: null, title: 'Fine poster' });
    await addVersion(web, HO(), fine);
    await db.doc(`printKitItems/${fine}`).update({ 'current.fillable': FieldValue.delete() });
    await saveItem({ printItemId: fine, title: 'Fine poster', fill: { place: 'TOP', qr: 'NONE' } }, web);
    expect((await db.doc(`printKitItems/${fine}`).get()).get('fill')).toEqual({ place: 'TOP', qr: 'NONE' });
  });

  // 2026-12-24: the preview is drawn inside `api`, so it must never take the instance's memory (docs/PRINT_KIT.md §3).
  it('makes no preview of a picture too large to decode, and gives up a drawing that never finished', async () => {
    const itemId = await saveItem({ fill: null, category: 'LOGO', title: 'Huge logo' });
    await addVersion(web, HO(), itemId, { bytes: bigPng(12_000), type: 'image/png', name: 'huge.png' });
    const item = (await db.doc(`printKitItems/${itemId}`).get()).data()!;
    expect(item.current.thumb).toBeNull();
    expect((await db.doc(`printKitFiles/${item.current.slotId}`).get()).data()).toMatchObject({ thumbFailed: true, thumbTries: 1 });
    // Two tries that ended the instance (counted before each): the third is not made.
    const other = await saveItem({ fill: null, title: 'Crashed poster' });
    const [s] = await start(web, HO(), other, [{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]);
    expect(await uploadAs(web.uid, s.path, pdf, 'application/pdf')).toBe(200);
    await db.doc(`printKitFiles/${s.slotId}`).update({ thumbTries: 2 });
    await call(uploads.addVersion, web, { ...HO(), printItemId: other, print: s.slotId });
    expect((await db.doc(`printKitItems/${other}`).get()).get('current.thumb')).toBeNull();
    expect((await db.doc(`printKitFiles/${s.slotId}`).get()).data()).toMatchObject({ thumbFailed: true, thumbTries: 2 });
    expect((await bucket().file(`printkit-thumbs/${s.slotId}/preview.webp`).exists())[0]).toBe(false);
  });

  it('archives an item with a reason (branches no longer see it) and brings it back; wrong states refused', async () => {
    const itemId = await saveItem();
    await addVersion(web, HO(), itemId);
    expect(await failure(call(items.archive, frOwner, { ...HO(), printItemId: itemId, reason: 'Old design' }))).toBe('FORBIDDEN');
    expect(await failure(call(items.archive, frOwner, { orgId: fr, printItemId: itemId, reason: 'Old design' }))).toBe('FORBIDDEN');
    await call(items.archive, hoOwner, { ...HO(), printItemId: itemId, reason: 'Old design' });
    expect((await list(frSenior)).items).toEqual([]);
    expect(await failure(call(items.download, frSenior, { orgId: fr, printItemId: itemId }, null))).toBe('NOT_FOUND');
    expect(await failure(call(items.archive, hoOwner, { ...HO(), printItemId: itemId, reason: 'Twice' }))).toBe('PRINT_ITEM_ARCHIVED');
    expect(await failure(start(web, HO(), itemId, [{ role: 'PRINT', fileName: 'p.pdf', size: 10, contentType: 'application/pdf' }]))).toBe('PRINT_ITEM_ARCHIVED');
    expect(await failure(saveItem({ printItemId: itemId }))).toBe('PRINT_ITEM_ARCHIVED');
    expect((await call<{ items: unknown[] }>(items.list, frSenior, { orgId: fr, show: 'ARCHIVED' }, null)).items).toEqual([]);
    expect((await call<{ items: unknown[] }>(items.list, hoOwner, { orgId: ho, show: 'ARCHIVED' }, null)).items).toHaveLength(1);
    await call(items.restore, hoOwner, { ...HO(), printItemId: itemId, reason: 'Still in use' });
    expect(await failure(call(items.restore, hoOwner, { ...HO(), printItemId: itemId, reason: 'Twice' }))).toBe('NOT_ARCHIVED');
    expect((await list(frSenior)).items).toHaveLength(1);
    expect(await platformAudit('printkit.archive')).toEqual([expect.objectContaining({ reason: 'Old design' })]);
  });

  it('two versions added at once get their own numbers; one slot can’t make two versions', async () => {
    const itemId = await saveItem();
    const both = await Promise.all([addVersion(web, HO(), itemId), addVersion(hoOwner, HO(), itemId)]);
    expect(both.map((b) => b.number).sort()).toEqual([1, 2]);
    const versions = await call<{ versions: { number: number; thumbUrl: string | null }[] }>(items.versions, hoOwner, { ...HO(), printItemId: itemId }, null);
    expect(versions.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(versions.versions.every((v) => v.thumbUrl)).toBe(true);
    expect(await failure(call(items.versions, frOwner, { orgId: fr, printItemId: itemId }, null))).toBe('FORBIDDEN');

    const [s] = await start(web, HO(), itemId, [{ role: 'PRINT', fileName: 'p.pdf', size: pdf.length, contentType: 'application/pdf' }]);
    expect(await uploadAs(web.uid, s.path, pdf, 'application/pdf')).toBe(200);
    const twice = await Promise.allSettled([0, 1].map(() => call(uploads.addVersion, web, { ...HO(), printItemId: itemId, print: s.slotId })));
    expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('version')).toBe(3);
  });

  it('adds a designer’s file to a version later, once', async () => {
    const itemId = await saveItem();
    const v = await addVersion(web, HO(), itemId);
    const [s] = await start(web, HO(), itemId, [{ role: 'AI', fileName: 'poster.ai', size: AI.length }]);
    expect(s.contentType).toBe('application/illustrator');
    expect(await uploadAs(web.uid, s.path, AI, 'application/illustrator')).toBe(200);
    expect(await failure(call(uploads.addSource, frOwner, { orgId: fr, printItemId: itemId, versionId: v.versionId, role: 'AI', slotId: s.slotId }))).toBe('FORBIDDEN');
    await call(uploads.addSource, web, { ...HO(), printItemId: itemId, versionId: v.versionId, role: 'AI', slotId: s.slotId });
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('current.ai')).toMatchObject({ fileName: 'poster.ai', slotId: s.slotId });
    const [again] = await start(web, HO(), itemId, [{ role: 'AI', fileName: 'poster.ai', size: AI.length }]);
    expect(await uploadAs(web.uid, again.path, AI, 'application/illustrator')).toBe(200);
    expect(await failure(call(uploads.addSource, web, { ...HO(), printItemId: itemId, versionId: v.versionId, role: 'AI', slotId: again.slotId }))).toBe('INVALID_INPUT');
    expect(await platformAudit('printkit.addSource')).toEqual([expect.objectContaining({ entityId: itemId, after: { number: 1, ai: 'poster.ai' } })]);
  });
});

describe('branches take items', () => {
  it('download through a pass, read from Storage by the browser, counted for the item and their organisation', async () => {
    const itemId = await saveItem({ fill: null, category: 'LOGO', title: 'Logo pack' });
    const first = await addVersion(web, HO(), itemId, { bytes: PNG, type: 'image/png', name: 'logo.png' });
    await addVersion(web, HO(), itemId, undefined, { cdr: CDR });
    const got = await call<{ path: string; fileName: string; contentType: string }>(items.download, frSenior, { orgId: fr, printItemId: itemId }, null);
    expect(got).toMatchObject({ fileName: 'poster.pdf', contentType: 'application/pdf' });
    // The pass is the reader's alone, and only for that file.
    const read = await readAs(frSenior.uid, got.path);
    expect(read.status).toBe(200);
    expect(read.bytes!.equals(pdf)).toBe(true);
    expect((await readAs(frLib.uid, got.path)).status).toBe(403);
    expect((await readAs(null, got.path)).status).toBe(403);
    const cdr = await call<{ path: string; fileName: string }>(items.download, frSenior, { orgId: fr, printItemId: itemId, role: 'CDR' }, null);
    expect(cdr.fileName).toBe('poster.cdr');
    expect((await readAs(frSenior.uid, cdr.path)).status).toBe(200);
    expect(await failure(call(items.download, frSenior, { orgId: fr, printItemId: itemId, role: 'AI' }, null))).toBe('NOT_FOUND');
    // A pass runs out.
    const slotId = (await db.doc(`printKitItems/${itemId}`).get()).get('current.slotId') as string;
    await db.doc(`printKitPasses/${frSenior.uid}_${slotId}`).update({ expireAt: new Date(Date.now() - 1000) });
    expect((await readAs(frSenior.uid, got.path)).status).toBe(403);

    expect(await failure(call(items.download, frSenior, { orgId: fr, printItemId: itemId, versionId: first.versionId }, null))).toBe('FORBIDDEN');
    expect((await call<{ fileName: string }>(items.download, hoOwner, { orgId: ho, printItemId: itemId, versionId: first.versionId }, null)).fileName).toBe('logo.png');
    expect(await failure(call(items.download, frLib, { orgId: fr, printItemId: itemId }, null))).toBe('FORBIDDEN');
    // Someone of another organisation can't take items for this one.
    expect(await failure(call(items.download, hoLib, { orgId: fr, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('downloads')).toBe(3);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('downloads')).toBe(2);
    // Head office's keeper taking an item for a franchise, or a Super Admin naming an organisation that doesn't exist,
    // counts for the item alone.
    await call(items.download, web, { orgId: fr, printItemId: itemId }, null);
    await call(items.download, sa, { orgId: 'no-such-org', printItemId: itemId }, null);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('downloads')).toBe(2);
    expect((await db.doc(`orgs/no-such-org/printKitUse/${itemId}`).get()).exists).toBe(false);
    const use = await call<{ use: { orgId: string; downloads: number }[] }>(items.versions, hoOwner, { ...HO(), printItemId: itemId }, null);
    expect(use.use).toEqual(expect.arrayContaining([expect.objectContaining({ orgId: fr, downloads: 2 }), expect.objectContaining({ orgId: ho, downloads: 1 })]));
    // Not fillable: plain words.
    expect(await failure(call(fill.fillItem, frSenior, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('PRINT_ITEM_NOT_FILLABLE');
  });

  // 2026-12-24: an address with a download token would open a file for anyone, for good; the maintenance job takes a
  // file's tokens away once its passes have run out (printkit/passes.ts). The Storage emulator keeps a file's tokens
  // whatever its metadata says, so taking them away is tested in test/unit/printkitThumbs.test.ts; here, which passes
  // are closed.
  it('closes the passes that have run out, keeping live and renewed ones', async () => {
    const itemId = await saveItem({ fill: null });
    await addVersion(web, HO(), itemId);
    const got = await call<{ path: string }>(items.download, frSenior, { orgId: fr, printItemId: itemId }, null);
    await call(items.download, frOwner, { orgId: fr, printItemId: itemId }, null);
    const slotId = (await db.doc(`printKitItems/${itemId}`).get()).get('current.slotId') as string;
    await db.doc(`printKitPasses/${frSenior.uid}_${slotId}`).update({ expireAt: new Date(Date.now() - 1000) });
    // A pass to a file whose record is gone.
    await db.doc('printKitPasses/gone_no-such-slot').set({ uid: 'gone', slotId: 'no-such-slot', expireAt: new Date(Date.now() - 1000) });
    expect(await closePasses()).toBe(2);
    expect((await db.doc(`printKitPasses/${frSenior.uid}_${slotId}`).get()).exists).toBe(false);
    expect((await db.doc('printKitPasses/gone_no-such-slot').get()).exists).toBe(false);
    expect((await db.doc(`printKitPasses/${frOwner.uid}_${slotId}`).get()).exists).toBe(true);
    expect((await readAs(frSenior.uid, got.path)).status).toBe(403);
    expect((await readAs(frOwner.uid, got.path)).status).toBe(200);
    // Nothing more to close; a new download opens a new pass.
    expect(await closePasses()).toBe(0);
    await call(items.download, frSenior, { orgId: fr, printItemId: itemId }, null);
    expect((await readAs(frSenior.uid, got.path)).status).toBe(200);
  });

  it('a file sent before files went straight to Storage still comes in the answer', async () => {
    const itemId = await saveItem({ fill: null });
    const path = `printkit/${itemId}/v0-old.pdf`;
    await bucket().file(path).save(pdf, { contentType: 'application/pdf' });
    const old = {
      versionId: 'v0',
      number: 1,
      note: '',
      by: { uid: 'x', name: 'Head office' },
      at: new Date(),
      path,
      bucket: bucket().name,
      contentType: 'application/pdf',
      size: pdf.length,
      fileName: 'old.pdf',
    };
    await db.doc(`printKitItems/${itemId}/versions/v0`).set(old);
    await db.doc(`printKitItems/${itemId}`).update({ version: 1, current: old });
    const got = await call<{ content: string; fileName: string }>(items.download, frSenior, { orgId: fr, printItemId: itemId }, null);
    expect(got).toMatchObject({ fileName: 'old.pdf', content: pdf.toString('base64') });
  });

  it('fill one in with their branch’s details, only at their own branch; counted', async () => {
    const itemId = await saveItem();
    await addVersion(web, HO(), itemId);
    const out = await call<{ fileName: string; contentType: string; content: string }>(fill.fillItem, frSenior, { orgId: fr, branchId: frBranch, printItemId: itemId }, null);
    expect(out).toMatchObject({ fileName: 'join-us-poster-jay.pdf', contentType: 'application/pdf' });
    const filled = await PDFDocument.load(Buffer.from(out.content, 'base64'));
    expect(filled.getPageCount()).toBe(1);
    expect(await failure(call(fill.fillItem, frSenior, { orgId: fr, branchId: frOther, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(fill.fillItem, frLib, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(fill.fillItem, hoOwner, { orgId: fr, branchId: frBranch, printItemId: itemId }, null))).toBe('FORBIDDEN');
    expect((await db.doc(`printKitItems/${itemId}`).get()).get('fills')).toBe(1);
    expect((await db.doc(`orgs/${fr}/printKitUse/${itemId}`).get()).get('fills')).toBe(1);
  });

  it('switched off by head office, every organisation is refused', async () => {
    const itemId = await saveItem();
    await addVersion(web, HO(), itemId);
    expect(await failure(call(modules.set, sa, { orgId: fr, branchId: null, states: { printkit: 'OFF' } }))).toBe('INVALID_INPUT');
    await call(modules.set, sa, { orgId: ho, branchId: null, states: { printkit: 'OFF' } });
    expect(await failure(call(fns.api, frSenior, { action: 'printkit-list', orgId: fr }, null))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, hoOwner, { action: 'printkit-save', orgId: ho, title: 'x', category: 'POSTER', size: 'A4' }))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, frSenior, { action: 'printkit-startUpload', orgId: fr, kit: 'OWN', printItemId: itemId, files: [] }))).toBe('MODULE_OFF');
  });
});

describe('an organisation’s own items', () => {
  const OWN = (): Target => ({ orgId: fr, kit: 'OWN' });
  const saveOwn = (by: TestUser, branchId: string | null, extra: Record<string, unknown> = {}) =>
    saveItem({ orgId: fr, kit: 'OWN', branchId, title: branchId ? 'Opening hours sign' : 'Our membership card', category: 'SIGNAGE', fill: null, ...extra }, by);

  it('a branch keeps its own: only its keepers add them, only at their branch; the organisation’s need all branches', async () => {
    expect(await failure(saveOwn(frLib, frBranch))).toBe('FORBIDDEN');
    expect(await failure(saveOwn(frSenior, frOther))).toBe('FORBIDDEN');
    expect(await failure(saveOwn(frSenior, null))).toBe('FORBIDDEN');
    // Head office keeps its own kit, not a franchise's items.
    expect(await failure(saveOwn(hoOwner, frBranch))).toBe('FORBIDDEN');
    expect(await failure(saveOwn(web, null))).toBe('FORBIDDEN');
    expect(await failure(saveOwn(frOwner, 'no-such-branch'))).toBe('NOT_FOUND');
    const branchItem = await saveOwn(frSenior, frBranch);
    const orgItem = await saveOwn(frOwner, null);
    expect((await db.doc(`orgs/${fr}/printKitItems/${branchItem}`).get()).data()).toMatchObject({ orgId: fr, branchId: frBranch, status: 'ACTIVE' });
    // Nothing went into head office's kit.
    expect((await db.collection('printKitItems').get()).empty).toBe(true);
    // Its branch stays.
    expect(await failure(saveOwn(frOwner, frOther, { printItemId: branchItem }))).toBe('INVALID_INPUT');
    // Audited in the organisation's own log, not the platform's.
    expect((await auditEntries(fr, 'printkit.create')).map((e) => e.entityId).sort()).toEqual([branchItem, orgItem].sort());
    expect(await platformAudit('printkit.create')).toEqual([]);
    expect((await list(frSenior)).ownBranches).toEqual([frBranch]);
    expect((await list(frOwner)).ownBranches).toEqual(['*']);
    expect(await failure(list(frLib))).toBe('FORBIDDEN');
  });

  it('is seen only where it belongs: its branch, its organisation; never another organisation or head office', async () => {
    const hoItem = await saveItem({ fill: null });
    await addVersion(web, HO(), hoItem);
    const branchItem = await saveOwn(frSenior, frBranch);
    const orgItem = await saveOwn(frOwner, null);
    // Uploaded by the owner, so the branch's own keeper is told too (nobody is told of what they did themselves).
    await addVersion(frOwner, OWN(), branchItem);
    await addVersion(frOwner, OWN(), orgItem);
    // Told where it is seen.
    expect((await notices(frSenior)).map((n) => n.body).sort()).toEqual(['Join us poster', 'Opening hours sign', 'Our membership card'].sort());
    expect((await notices(frOtherSenior)).map((n) => n.body).sort()).toEqual(['Join us poster', 'Our membership card'].sort());
    expect((await notices(hoOwner)).map((n) => n.body)).toEqual(['Join us poster']);
    expect((await notices(frSenior)).find((n) => n.body === 'Opening hours sign')).toMatchObject({ orgId: fr, link: `/ops/brand-kit?item=${branchItem}&kit=own` });

    expect(await ids(frSenior)).toEqual([hoItem, branchItem, orgItem].sort());
    expect(await ids(frOtherSenior)).toEqual([hoItem, orgItem].sort());
    expect(await ids(frOwner)).toEqual([hoItem, branchItem, orgItem].sort());
    // Head office, listing its own organisation or asking about the franchise, sees none of the franchise's own.
    expect(await ids(hoOwner, ho)).toEqual([hoItem]);
    expect(await ids(hoOwner, fr)).toEqual([hoItem]);
    expect(await ids(web, fr)).toEqual([hoItem]);
    expect(await ids(sa, ho)).toEqual([hoItem]);
    // Nor a Super Admin who isn't on the franchise's staff: rights to own items come from a membership alone (2026-12-24).
    expect(await ids(sa, fr)).toEqual([hoItem]);
    expect((await list(sa, fr)).ownBranches).toEqual([]);
    expect(await failure(call(items.download, sa, { ...OWN(), printItemId: orgItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.download, sa, { ...OWN(), printItemId: branchItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.versions, sa, { ...OWN(), printItemId: orgItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(fill.fillItem, sa, { ...OWN(), branchId: frBranch, printItemId: orgItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.archive, sa, { ...OWN(), printItemId: branchItem, reason: 'Not ours' }))).toBe('FORBIDDEN');
    expect(await failure(saveOwn(sa, null))).toBe('FORBIDDEN');

    // Taking one is checked at its own branch: the other branch, another organisation, a made-up kit are refused.
    expect((await call<{ fileName: string }>(items.download, frSenior, { ...OWN(), printItemId: branchItem }, null)).fileName).toBe('poster.pdf');
    expect(await failure(call(items.download, frOtherSenior, { ...OWN(), printItemId: branchItem }, null))).toBe('FORBIDDEN');
    expect((await call<{ fileName: string }>(items.download, frOtherSenior, { ...OWN(), printItemId: orgItem }, null)).fileName).toBe('poster.pdf');
    expect(await failure(call(items.download, hoOwner, { ...OWN(), printItemId: branchItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.download, web, { ...OWN(), printItemId: orgItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.download, hoOwner, { orgId: ho, kit: 'OWN', printItemId: branchItem }, null))).toBe('NOT_FOUND');
    expect(await failure(call(items.download, frSenior, { orgId: fr, kit: 'HEAD_OFFICE', printItemId: branchItem }, null))).toBe('NOT_FOUND');
    expect(await failure(call(items.versions, frOtherSenior, { ...OWN(), printItemId: branchItem }, null))).toBe('FORBIDDEN');
    expect(await failure(call(items.versions, hoOwner, { ...OWN(), printItemId: orgItem }, null))).toBe('FORBIDDEN');
    // Head office's keepers don't keep it, nor do the other branch's.
    expect(await failure(call(items.archive, hoOwner, { ...OWN(), printItemId: branchItem, reason: 'Not ours' }))).toBe('FORBIDDEN');
    expect(await failure(call(items.archive, frOtherSenior, { ...OWN(), printItemId: branchItem, reason: 'Not ours' }))).toBe('FORBIDDEN');
    expect(await failure(start(frOtherSenior, OWN(), branchItem, [{ role: 'PRINT', fileName: 'p.pdf', size: 10, contentType: 'application/pdf' }]))).toBe('FORBIDDEN');
    expect(await failure(start(frSenior, OWN(), orgItem, [{ role: 'PRINT', fileName: 'p.pdf', size: 10, contentType: 'application/pdf' }]))).toBe('FORBIDDEN');
    // An own item counts for itself only.
    expect((await db.doc(`orgs/${fr}/printKitUse/${branchItem}`).get()).exists).toBe(false);
    expect((await db.doc(`orgs/${fr}/printKitItems/${branchItem}`).get()).get('downloads')).toBe(1);
  });

  it('a branch’s own item is filled in only for its branch; archived and brought back by its keepers, in the organisation’s log', async () => {
    const branchItem = await saveOwn(frSenior, frBranch, { fill: { place: 'TOP', qr: 'WEBSITE' } });
    await addVersion(frSenior, OWN(), branchItem);
    expect((await call<{ fileName: string }>(fill.fillItem, frSenior, { ...OWN(), branchId: frBranch, printItemId: branchItem }, null)).fileName).toBe('opening-hours-sign-jay.pdf');
    expect(await failure(call(fill.fillItem, frOwner, { ...OWN(), branchId: frOther, printItemId: branchItem }, null))).toBe('NOT_FOUND');
    await call(items.archive, frSenior, { ...OWN(), printItemId: branchItem, reason: 'Hours changed' });
    expect(await failure(call(items.archive, frOwner, { ...OWN(), printItemId: branchItem, reason: 'Twice' }))).toBe('PRINT_ITEM_ARCHIVED');
    expect(await ids(frSenior)).toEqual([]);
    expect((await list(frSenior, fr, 'ARCHIVED')).items.map((i) => i.id)).toEqual([branchItem]);
    expect((await list(frOtherSenior, fr, 'ARCHIVED')).items).toEqual([]);
    await call(items.restore, frOwner, { ...OWN(), printItemId: branchItem, reason: 'Back in use' });
    expect(await auditEntries(fr, 'printkit.archive')).toEqual([expect.objectContaining({ entityId: branchItem, branchId: frBranch, reason: 'Hours changed' })]);
    expect(await auditEntries(fr, 'printkit.addVersion')).toHaveLength(1);
  });

  it('files own items under the organisation’s categories; head office’s kit under head office’s', async () => {
    expect(await failure(saveOwn(frSenior, frBranch, { category: 'BOOK_FAIR' }))).toBe('INVALID_INPUT');
    await db.doc(`orgs/${fr}/config/control`).set({
      printKit: {
        categories: [
          { key: 'SIGNAGE', label: '', off: false },
          { key: 'BOOK_FAIR', label: 'Book fair', off: false },
        ],
      },
    });
    const own = await saveOwn(frSenior, frBranch, { category: 'BOOK_FAIR' });
    expect((await db.doc(`orgs/${fr}/printKitItems/${own}`).get()).get('categoryLabel')).toBe('Book fair');
    // The franchise's list doesn't reach head office's kit.
    expect(await failure(saveItem({ category: 'BOOK_FAIR' }))).toBe('INVALID_INPUT');
    // A category switched off since stays on the items that have it.
    await db.doc(`orgs/${fr}/config/control`).set({
      printKit: {
        categories: [
          { key: 'SIGNAGE', label: '', off: false },
          { key: 'BOOK_FAIR', label: 'Book fair', off: true },
        ],
      },
    });
    expect(await failure(saveOwn(frSenior, frBranch, { category: 'BOOK_FAIR' }))).toBe('INVALID_INPUT');
    await saveOwn(frSenior, frBranch, { printItemId: own, category: 'BOOK_FAIR', title: 'Book fair standee' });
    expect((await db.doc(`orgs/${fr}/printKitItems/${own}`).get()).get('title')).toBe('Book fair standee');
  });
});
