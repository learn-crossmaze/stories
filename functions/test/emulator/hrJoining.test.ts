import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { visitorKey } from '../../src/core/limits.js';
import { bucket } from '../../src/core/storage.js';
import * as emp from '../../src/hr/employees.js';
import * as joining from '../../src/hr/joining.js';
import { handleJoinPublic, JOIN_LINK_KEYS, JOIN_LINK_LIMITS } from '../../src/hr/joiningPublic.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as roles from '../../src/organization/roles.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, useUp, type TestUser } from './helpers.js';

/**
 * The joining link (docs/HRMS.md §18; docs/DECISIONS.md D144): HR sends a new joiner a link to fill in their details
 * and upload their documents without signing in; the website's /api/join takes them; HR accepts them onto the record
 * or sends them back. Nothing goes onto the record unchecked.
 */

let sa: TestUser, hr: TestUser, bm: TestUser, northHr: TestUser;
let org: string, central: string, north: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% a test file\n').toString('base64');
const details = {
  dob: '1996-04-12',
  gender: 'FEMALE',
  bloodGroup: 'B+',
  personalEmail: 'asha.home@example.org',
  personalPhone: '+91 98450 12345',
  currentAddress: '14 Lake Road, Bengaluru',
  permanentAddress: '',
  emergencyName: 'Ravi Rao',
  emergencyRelation: 'Brother',
  emergencyPhone: '+91 98450 54321',
};
const ids = { aadhaar: '234123412346', pan: 'ABCDE1234F', uan: '', esiNumber: '' };
const bank = { accountHolder: 'Asha Rao', accountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' };

const hire = async (by: TestUser, extra: Record<string, unknown> = {}) =>
  (await call<{ employeeId: string }>(emp.create, by, { orgId: org, fullName: 'Asha Rao', email: 'asha@stories.test', phone: '+91 98450 11111', branchId: central, ...extra })).employeeId;
const send = (by: TestUser, employeeId: string, ways: { email?: boolean; whatsapp?: boolean } = {}, requestId?: string) =>
  call<{ linkId: string; expiresOn: string }>(joining.send, by, { orgId: org, employeeId, email: ways.email ?? false, whatsapp: ways.whatsapp ?? false }, requestId);
const linkDoc = async (linkId: string) => (await db.doc(`orgs/${org}/joiningLinks/${linkId}`).get()).data()!;
const employeeDoc = async (employeeId: string) => (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).data()!;

/** The website's /api/join, called in-process. */
async function site(method: 'GET' | 'POST', params: Record<string, unknown>, ip = '198.51.100.9') {
  const out: { status: number; body: unknown; headers: Record<string, string> } = { status: 0, body: null, headers: {} };
  const res = {
    status(n: number) {
      out.status = n;
      return res;
    },
    set(k: string, v: string) {
      out.headers[k] = v;
      return res;
    },
    json(b: unknown) {
      out.body = b;
    },
    send(b?: unknown) {
      out.body = b;
    },
  };
  const req = {
    method,
    path: '/api/join',
    query: method === 'GET' ? params : {},
    body: method === 'POST' ? params : undefined,
    headers: { 'x-forwarded-for': ip, 'user-agent': 'Joiner browser' },
    ip,
  };
  await handleJoinPublic(req as never, res);
  return out as {
    status: number;
    body: {
      ok: boolean;
      error?: string;
      sent?: boolean;
      person?: { firstName: string };
      form?: { personal: { key: string; required: boolean }[]; ids: Record<string, string>; documents: Record<string, string> } | null;
    };
    headers: Record<string, string>;
  };
}
const q = (linkId: string) => ({ o: org, l: linkId, c: joining.joiningCode(linkId) });
const upload = (linkId: string, kind: string, content = PDF, fileName = `${kind}.pdf`) => site('POST', { ...q(linkId), action: 'upload', kind, fileName, content });
const submit = (linkId: string, extra: Record<string, unknown> = {}) => site('POST', { ...q(linkId), action: 'submit', details, ids, bank, ...extra });
/** Uploads what the standard settings require (a photo and the Aadhaar card) and sends the form. */
async function fillIn(linkId: string) {
  expect((await upload(linkId, 'photo', PNG, 'me.png')).status).toBe(200);
  expect((await upload(linkId, 'aadhaar')).status).toBe(200);
  const sent = await submit(linkId);
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, northHr] = await Promise.all(['hr', 'bm', 'northhr'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  // HR roles cover every branch; someone who sees personal details at North only holds a role of the organisation's own.
  const { roleId } = await call<{ roleId: string }>(roles.save, sa, {
    orgId: org,
    name: 'North HR clerk',
    permissions: ['employees.view', 'employees.privateData', 'employees.bank'],
    branchIds: [north],
  });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: northHr.email, roles: [], customRoles: [roleId], branchIds: [north] });
});

describe('sending a joining link', () => {
  it('is HR’s at the person’s branch: not the branch head, not HR of another branch; replayed, audited, the code never stored', async () => {
    const employeeId = await hire(hr);
    expect(await failure(send(bm, employeeId))).toBe('FORBIDDEN');
    expect(await failure(send(northHr, employeeId))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    const { linkId, expiresOn } = await send(hr, employeeId, {}, requestId);
    expect((await send(hr, employeeId, {}, requestId)).linkId).toBe(linkId);
    expect((await db.collection(`orgs/${org}/joiningLinks`).get()).size).toBe(1);

    const link = await linkDoc(linkId);
    expect(link).toMatchObject({ employeeId, branchId: central, status: 'SENT', expiresOn, sentBy: hr.uid, submitted: null });
    // The standard settings: Aadhaar, PAN and bank required; photo and Aadhaar card required documents.
    expect(link.asks).toMatchObject({ ids: { aadhaar: 'REQUIRED', pan: 'REQUIRED', bank: 'REQUIRED', uan: 'OPTIONAL' }, documents: { photo: 'REQUIRED', aadhaar: 'REQUIRED' } });
    expect(JSON.stringify(link)).not.toContain(joining.joiningCode(linkId));
    expect((await employeeDoc(employeeId)).joiningLink).toMatchObject({ linkId, status: 'SENT', expiresOn });
    // Seven days, the standard.
    expect(link.expiresAt.toMillis()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);

    const [entry] = await expectDetailsApart(org, 'employee.joining.send', 'employees.privateData');
    expect(entry).toMatchObject({ actorUid: hr.uid, entityId: employeeId, after: { linkId, email: false, whatsapp: false } });

    // The link to copy is worked out again, and each copy recorded.
    const copied = await call<{ url: string }>(joining.linkOf, hr, { orgId: org, employeeId }, null);
    expect(copied.url).toContain(`l=${linkId}`);
    expect(copied.url).toContain(`c=${joining.joiningCode(linkId)}`);
    expect(await failure(call(joining.linkOf, bm, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
  });

  it('says in plain words when a way has nothing to send to; the email holds the link sealed', async () => {
    const employeeId = await hire(hr, { email: '', phone: '' });
    await expect(send(hr, employeeId, { email: true })).rejects.toThrow("There is no email on Asha Rao's record. Add it, or send the link by WhatsApp or copy it.");
    expect(await failure(send(hr, employeeId, { whatsapp: true }))).toBe('INVALID_INPUT');

    const withEmail = await hire(hr, { fullName: 'Kiran Das', email: 'kiran@stories.test' });
    const { linkId } = await send(hr, withEmail, { email: true });
    const queued = await db.doc(`orgs/${org}/emailOutbox/joining-${linkId}-email`).get();
    const sent = (await linkDoc(linkId)).sent as Record<string, string>;
    expect(['QUEUED', 'OFF']).toContain(sent.email);
    if (queued.exists) {
      expect(queued.get('event')).toBe('joining_link');
      expect(queued.get('secretVars')).toEqual(expect.any(String));
      expect(JSON.stringify(queued.data())).not.toContain(joining.joiningCode(linkId));
    }
  });

  it('a new link stops the one before; one waiting to be checked must be decided first', async () => {
    const employeeId = await hire(hr);
    const first = (await send(hr, employeeId)).linkId;
    const second = (await send(hr, employeeId)).linkId;
    expect((await linkDoc(first)).status).toBe('REVOKED');
    expect((await site('GET', q(first))).status).toBe(404);
    expect((await site('GET', q(second))).status).toBe(200);

    await fillIn(second);
    expect(await failure(send(hr, employeeId))).toBe('JOINING_WAITING');
    await expect(send(hr, employeeId)).rejects.toThrow('Asha Rao has sent their details back. Accept them or send them back before sending a new link.');
  });

  it('two links sent at the same moment leave one that works', async () => {
    const employeeId = await hire(hr);
    const results = await Promise.all([send(hr, employeeId), send(hr, employeeId)]);
    const statuses = await Promise.all(results.map(async (r) => (await linkDoc(r.linkId)).status as string));
    expect([...statuses].sort()).toEqual(['REVOKED', 'SENT']);
    const open = results[statuses.indexOf('SENT')].linkId;
    expect((await employeeDoc(employeeId)).joiningLink.linkId).toBe(open);
  });

  it('is stopped by HR: the page no longer opens, audited', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    expect(await failure(call(joining.revoke, bm, { orgId: org, employeeId }))).toBe('FORBIDDEN');
    await call(joining.revoke, hr, { orgId: org, employeeId });
    expect((await linkDoc(linkId)).status).toBe('REVOKED');
    expect((await employeeDoc(employeeId)).joiningLink.status).toBe('REVOKED');
    const page = await site('GET', q(linkId));
    expect(page.status).toBe(404);
    expect(page.body.error).toBe('This joining link is not available. Please ask HR for a new one.');
    expect(await failure(call(joining.revoke, hr, { orgId: org, employeeId }))).toBe('INVALID_STATE');
    expect(await auditEntries(org, 'employee.joining.revoke')).toHaveLength(1);
  });
});

describe('the website’s joining page', () => {
  it('opens with the right code only, records the first open, and asks only what Master Control asks', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    const wrong = await site('GET', { o: org, l: linkId, c: 'a'.repeat(64) });
    expect(wrong.status).toBe(404);
    expect(wrong.body.error).toBe('This joining link is not available. Please ask HR for a new one.');
    expect((await site('GET', { o: org, l: linkId, c: 'nope' })).status).toBe(404);

    const page = await site('GET', q(linkId));
    expect(page.status).toBe(200);
    expect(page.headers['Cache-Control']).toBe('no-store');
    expect(page.headers['Referrer-Policy']).toBe('no-referrer');
    expect(page.body.person).toEqual({ firstName: 'Asha' });
    expect(page.body.form?.ids).toMatchObject({ aadhaar: 'REQUIRED', pan: 'REQUIRED', bank: 'REQUIRED' });
    expect((await linkDoc(linkId)).status).toBe('OPENED');
    expect((await employeeDoc(employeeId)).joiningLink.status).toBe('OPENED');

    // Something not asked for is refused (as on a link sent while Master Control did not ask for it), and a file of
    // another kind than it says.
    await db.doc(`orgs/${org}/joiningLinks/${linkId}`).update({ 'asks.documents.education': FieldValue.delete() });
    const notAsked = await upload(linkId, 'education');
    expect(notAsked.status).toBe(400);
    expect(notAsked.body.error).toBe('This form does not ask for that document.');
    const notPicture = await upload(linkId, 'photo', PDF, 'me.pdf');
    expect(notPicture.status).toBe(400);
    expect(notPicture.body.error).toBe('The photo must be a JPEG, PNG or WebP picture.');
    expect((await upload(linkId, 'aadhaar', Buffer.from('plain text').toString('base64'))).status).toBe(400);
  });

  it('takes the form once: required details and documents first, numbers sealed, HR told; a second send is refused', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    const missing = await submit(linkId, { details: { ...details, dob: '' } });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('Please fill in: date of birth.');
    const noDocs = await submit(linkId);
    expect(noDocs.status).toBe(400);
    expect(noDocs.body.error).toBe('Please upload: photo, Aadhaar card.');

    // A second upload of a kind replaces the first.
    await upload(linkId, 'aadhaar');
    await fillIn(linkId);
    expect((await db.collection(`orgs/${org}/joiningLinks/${linkId}/files`).get()).size).toBe(2);

    const link = await linkDoc(linkId);
    expect(link.status).toBe('SUBMITTED');
    expect(link.submitted).toMatchObject({ dob: '1996-04-12', emergencyName: 'Ravi Rao', masked: { aadhaarLast4: '2346', panLast4: '234F', bank: { last4: '9012', ifsc: 'HDFC0001234' } } });
    // The full numbers are kept sealed, never readable on the link.
    expect(JSON.stringify(link)).not.toContain('234123412346');
    const values = await db.doc(`orgs/${org}/joiningLinks/${linkId}/private/values`).get();
    expect(JSON.stringify(values.data())).not.toContain('234123412346');
    expect(JSON.stringify(values.data())).not.toContain('123456789012');
    expect((await employeeDoc(employeeId)).joiningLink.status).toBe('SUBMITTED');
    // Nothing on the record yet.
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).get('dob') ?? null).toBeNull();

    const replay = await submit(linkId);
    expect(replay.status).toBe(409);
    expect(replay.body.error).toBe('This form has been sent already. HR will check it.');
    expect((await site('GET', q(linkId))).body).toMatchObject({ ok: true, sent: true, form: null });
    expect((await upload(linkId, 'aadhaar')).status).toBe(404);

    const [entry] = await expectDetailsApart(org, 'employee.joining.submit', 'employees.privateData');
    expect(entry).toMatchObject({ actorUid: 'joining-link', entityId: employeeId, after: { linkId, ip: '198.51.100.9' } });
    expect(JSON.stringify(entry)).not.toContain('234123412346');
    const told = (await db.collection(`users/${hr.uid}/notifications`).get()).docs.map((d) => d.get('kind'));
    expect(told).toContain('joining.submitted');
    expect((await db.collection(`users/${bm.uid}/notifications`).get()).docs.map((d) => d.get('kind'))).not.toContain('joining.submitted');
  });

  it('stops working on its last day, and says so as it does for any link that no longer works', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    await db.doc(`orgs/${org}/joiningLinks/${linkId}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    const page = await site('GET', q(linkId));
    expect(page.status).toBe(404);
    expect(page.body.error).toBe('This joining link is not available. Please ask HR for a new one.');
    expect((await linkDoc(linkId)).status).toBe('EXPIRED');
    expect((await employeeDoc(employeeId)).joiningLink.status).toBe('EXPIRED');
    expect((await submit(linkId)).status).toBe(404);
  });

  it('counts the tries from one place each hour', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    await useUp(`join-link:visitor:${visitorKey({ headers: { 'x-forwarded-for': '203.0.113.50' }, ip: '203.0.113.50' } as never, 'join-link')}`, JOIN_LINK_LIMITS.perVisitor);
    const blocked = await site('GET', q(linkId), '203.0.113.50');
    expect(blocked.status).toBe(429);
    expect((await site('POST', { ...q(linkId), action: 'submit', details, ids, bank }, '203.0.113.50')).status).toBe(429);
    // Another visitor is not held up by the first; all of them together are.
    expect((await site('GET', q(linkId), '203.0.113.51')).status).toBe(200);
    await useUp(JOIN_LINK_KEYS.all, JOIN_LINK_LIMITS.all);
    expect((await site('GET', q(linkId), '203.0.113.52')).status).toBe(429);
  });
});

describe('checking what came back', () => {
  it('HR reviews and accepts it: details, numbers, bank, photo and documents go onto the record, waiting for verification', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    await fillIn(linkId);

    expect(await failure(call(joining.review, bm, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(joining.review, northHr, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    const { link } = await call<{ link: { status: string; files: { fileId: string; kind: string }[]; submitted: Record<string, unknown> } }>(joining.review, hr, { orgId: org, employeeId }, null);
    expect(link.status).toBe('SUBMITTED');
    expect(link.files.map((f) => f.kind).sort()).toEqual(['aadhaar', 'photo']);
    expect(JSON.stringify(link)).not.toContain('234123412346');
    const opened = await call<{ contentType: string; content: string }>(joining.openFile, hr, { orgId: org, employeeId, fileId: link.files.find((f) => f.kind === 'aadhaar')!.fileId }, null);
    expect(opened.contentType).toBe('application/pdf');
    expect(Buffer.from(opened.content, 'base64').toString('latin1').startsWith('%PDF-')).toBe(true);

    expect(await failure(call(joining.accept, bm, { orgId: org, employeeId }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(joining.accept, hr, { orgId: org, employeeId }, requestId)).toMatchObject({ documents: 1 });
    expect(await call(joining.accept, hr, { orgId: org, employeeId }, requestId)).toMatchObject({ documents: 1 });

    const profile = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    expect(profile).toMatchObject({ dob: '1996-04-12', gender: 'FEMALE', emergencyName: 'Ravi Rao', aadhaarLast4: '2346', panLast4: '234F', bank: { last4: '9012' } });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/ids`).get()).get('pan')).toBe('ABCDE1234F');
    const record = await employeeDoc(employeeId);
    expect(record.photoUrl).toEqual(expect.any(String));
    expect(record.joiningLink.status).toBe('ACCEPTED');
    const docs = (await db.collection(`orgs/${org}/employees/${employeeId}/documents`).get()).docs.map((d) => d.data());
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ typeId: 'aadhaar', status: 'PENDING', uploadedBy: 'joining-link', joiningLinkId: linkId });
    expect((await linkDoc(linkId)).status).toBe('ACCEPTED');
    expect((await db.doc(`orgs/${org}/joiningLinks/${linkId}/private/values`).get()).exists).toBe(false);
    expect((await db.collection(`orgs/${org}/joiningLinks/${linkId}/files`).get()).size).toBe(0);

    const [entry] = await expectDetailsApart(org, 'employee.joining.accept', 'employees.privateData');
    expect(entry).toMatchObject({ actorUid: hr.uid, after: { linkId, bank: true, photo: true, documents: ['aadhaar'] } });
    expect(JSON.stringify(entry)).not.toContain('234123412346');
    // Decided once.
    expect(await failure(call(joining.accept, hr, { orgId: org, employeeId }))).toBe('INVALID_STATE');
  });

  it('keeps what the record has where the joiner left a field empty', async () => {
    const employeeId = await hire(hr);
    await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).set({ permanentAddress: '2 Hill Road, Mysuru' }, { merge: true });
    const { linkId } = await send(hr, employeeId);
    await fillIn(linkId);
    await call(joining.accept, hr, { orgId: org, employeeId });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).get('permanentAddress')).toBe('2 Hill Road, Mysuru');
  });

  it('is sent back with a note: nothing goes onto the record and the uploads are deleted', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    expect(await failure(call(joining.returnIt, hr, { orgId: org, employeeId, note: 'The Aadhaar photo is not readable' }))).toBe('INVALID_STATE');
    await fillIn(linkId);
    expect(await failure(call(joining.returnIt, bm, { orgId: org, employeeId, note: 'Not readable' }))).toBe('FORBIDDEN');
    expect(await failure(call(joining.returnIt, hr, { orgId: org, employeeId, note: '' }))).toBe('INVALID_INPUT');
    await call(joining.returnIt, hr, { orgId: org, employeeId, note: 'The Aadhaar photo is not readable' });
    const link = await linkDoc(linkId);
    expect(link).toMatchObject({ status: 'RETURNED', note: 'The Aadhaar photo is not readable', submitted: null });
    expect((await db.doc(`orgs/${org}/joiningLinks/${linkId}/private/values`).get()).exists).toBe(false);
    expect((await db.collection(`orgs/${org}/joiningLinks/${linkId}/files`).get()).size).toBe(0);
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).get('dob') ?? null).toBeNull();
    expect((await site('GET', q(linkId))).status).toBe(404);
    expect(await auditEntries(org, 'employee.joining.return')).toHaveLength(1);
    // A new link can go now.
    expect((await send(hr, employeeId)).linkId).not.toBe(linkId);
  });

  it('accept and send back at the same moment: one decision is kept', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    await fillIn(linkId);
    const results = await Promise.allSettled([call(joining.accept, hr, { orgId: org, employeeId }), call(joining.returnIt, hr, { orgId: org, employeeId, note: 'Please send a clearer photo' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(['ACCEPTED', 'RETURNED']).toContain((await linkDoc(linkId)).status);
  });
});

// Review 2026-12-24.
describe('who decides, and when a link closes', () => {
  it('is for HR who change staff records: Finance, who see personal details, may neither send nor decide, nor are told', async () => {
    const fin = await createUser('fin@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: fin.email, roles: ['FINANCE_ADMIN'], branchIds: ['*'] });
    const employeeId = await hire(hr);
    expect(await failure(send(fin, employeeId))).toBe('FORBIDDEN');
    const { linkId } = await send(hr, employeeId);
    await fillIn(linkId);
    expect((await db.collection(`users/${fin.uid}/notifications`).get()).docs.map((d) => d.get('kind'))).not.toContain('joining.submitted');
    expect(await failure(call(joining.review, fin, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(joining.accept, fin, { orgId: org, employeeId }))).toBe('FORBIDDEN');
    expect(await failure(call(joining.returnIt, fin, { orgId: org, employeeId, note: 'Not readable' }))).toBe('FORBIDDEN');
    // Nothing reached the record: no photo, no document.
    expect((await employeeDoc(employeeId)).photoUrl ?? null).toBeNull();
    expect((await db.collection(`orgs/${org}/employees/${employeeId}/documents`).get()).size).toBe(0);
  });

  it('works to the end of its last day in India, the day the message and the People list show', async () => {
    const employeeId = await hire(hr);
    const { linkId, expiresOn } = await send(hr, employeeId);
    expect((await linkDoc(linkId)).expiresAt.toMillis()).toBe(Date.parse(`${expiresOn}T23:59:59.999+05:30`));
  });

  it('can only be sent back, not accepted, once the person is leaving', async () => {
    const employeeId = await hire(hr);
    const { linkId } = await send(hr, employeeId);
    await fillIn(linkId);
    await db.doc(`orgs/${org}/employees/${employeeId}`).update({ status: 'NOTICE_PERIOD' });
    await expect(call(joining.accept, hr, { orgId: org, employeeId })).rejects.toThrow("Asha Rao is leaving or has left, so their details can't be accepted. Send the form back instead.");
    expect(await failure(call(joining.accept, hr, { orgId: org, employeeId }))).toBe('INVALID_STATE');
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).get('dob') ?? null).toBeNull();
    expect((await linkDoc(linkId)).status).toBe('SUBMITTED');
    await call(joining.returnIt, hr, { orgId: org, employeeId, note: 'They are leaving' });
    expect((await linkDoc(linkId)).status).toBe('RETURNED');
  });

  const storedFiles = async (linkId: string) => (await db.collection(`orgs/${org}/joiningLinks/${linkId}/files`).get()).docs.map((f) => f.get('path') as string);
  const inStorage = async (paths: string[]) => (await Promise.all(paths.map(async (p) => (await bucket().file(p).exists())[0]))).filter(Boolean).length;

  it('deletes what was uploaded once it expires, by the hourly job, and leaves a form waiting for HR alone', async () => {
    const left = await hire(hr);
    const { linkId } = await send(hr, left);
    expect((await upload(linkId, 'aadhaar')).status).toBe(200);
    const paths = await storedFiles(linkId);
    expect(paths).toHaveLength(1);
    expect(await inStorage(paths)).toBe(1);
    // A form sent and waiting for HR, past its last day too.
    const waiting = await hire(hr, { fullName: 'Kiran Das', email: 'kiran@stories.test' });
    const sent = (await send(hr, waiting)).linkId;
    await fillIn(sent);
    for (const l of [linkId, sent]) await db.doc(`orgs/${org}/joiningLinks/${l}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });

    expect(await joining.expireLinks()).toMatchObject({ expired: 1, failed: 0 });
    expect(await linkDoc(linkId)).toMatchObject({ status: 'EXPIRED', filesCleared: true });
    expect((await employeeDoc(left)).joiningLink.status).toBe('EXPIRED');
    expect(await storedFiles(linkId)).toHaveLength(0);
    expect(await inStorage(paths)).toBe(0);
    expect((await linkDoc(sent)).status).toBe('SUBMITTED');
    expect(await storedFiles(sent)).toHaveLength(2);
    // Run again: nothing left to do.
    expect(await joining.expireLinks()).toMatchObject({ expired: 0, failed: 0 });
  });

  it('deletes them when the joiner opens it after its last day, and when a new link follows an expired one', async () => {
    const employeeId = await hire(hr);
    const first = (await send(hr, employeeId)).linkId;
    expect((await upload(first, 'aadhaar')).status).toBe(200);
    const paths = await storedFiles(first);
    await db.doc(`orgs/${org}/joiningLinks/${first}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect((await site('GET', q(first))).status).toBe(404);
    expect(await storedFiles(first)).toHaveLength(0);
    expect(await inStorage(paths)).toBe(0);

    // Expired without anyone noticing (the job not run yet): the next link clears the one before.
    const second = (await send(hr, employeeId)).linkId;
    expect((await upload(second, 'aadhaar')).status).toBe(200);
    const secondPaths = await storedFiles(second);
    await db.doc(`orgs/${org}/joiningLinks/${second}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    await send(hr, employeeId);
    expect((await linkDoc(second)).status).toBe('EXPIRED');
    expect(await storedFiles(second)).toHaveLength(0);
    expect(await inStorage(secondPaths)).toBe(0);
  });
});
