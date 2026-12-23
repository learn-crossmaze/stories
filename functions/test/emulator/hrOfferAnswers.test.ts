import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as emp from '../../src/hr/employees.js';
import * as answers from '../../src/hr/offerAnswers.js';
import { handleOfferPublic, OFFER_LINK_KEYS, OFFER_LINK_LIMITS } from '../../src/hr/offerPublic.js';
import * as offers from '../../src/hr/offers.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { counterRef } from '../../src/core/limits.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Answering an offer letter online (docs/HRMS.md §12; docs/DECISIONS.md D41): the employee signed in, or the candidate
 * through the joining link; once, while the letter is released, by its date; HR told; the joining checklist ticked.
 */

let sa: TestUser, hr: TestUser, bm: TestUser, northBm: TestUser, worker: TestUser, other: TestUser;
let org: string, central: string, north: string;

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
const recordOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
const terms = (employeeId: string, extra: Record<string, unknown> = {}) => ({
  orgId: org,
  employeeId,
  designation: 'Library Assistant',
  department: 'Operations',
  employmentType: 'FULL_TIME',
  joiningDate: inDays(20),
  annualCtc: 264000,
  acceptBy: inDays(7),
  reportingTo: 'Priya Shah',
  ...extra,
});
const release = async (by: TestUser, employeeId: string) => (await call<{ offerId: string }>(offers.release, by, terms(employeeId))).offerId;
const letter = async (offerId: string) => (await db.doc(`orgs/${org}/offerLetters/${offerId}`).get()).data()!;
const kinds = async (u: TestUser) =>
  (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).filter((k) => k.startsWith('offer.a') || k.startsWith('offer.d'));

/** Calls offers-respond as the browser would, with an address and a browser name. */
function respond(user: TestUser, data: Record<string, unknown>, requestId = randomUUID()) {
  const req = {
    data: { orgId: org, ...data, requestId },
    auth: { uid: user.uid, token: { ...user.claims, email: user.email, email_verified: user.verified, auth_time: user.authTime ?? Math.floor(Date.now() / 1000) - 60 } },
    rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'user-agent': 'Mozilla/5.0 (Test)' } },
    acceptsStreaming: false,
  } as unknown as CallableRequest;
  return (answers.respond as unknown as { run: (r: CallableRequest) => Promise<{ acceptance: string }> }).run(req);
}

/** The website's /api/offer, called in-process. */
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
    path: '/api/offer',
    query: method === 'GET' ? params : {},
    body: method === 'POST' ? params : undefined,
    headers: { 'x-forwarded-for': ip, 'user-agent': 'Candidate browser' },
    ip,
  };
  await handleOfferPublic(req as never, res);
  return out as {
    status: number;
    body: { ok: boolean; error?: string; acceptance?: string; canAnswer?: boolean; why?: string | null; offer?: { employeeName: string; acceptance: string } } & Buffer;
    headers: Record<string, string>;
  };
}
const makeLink = (by: TestUser, offerId: string) => call<{ code: string; offerId: string }>(answers.joiningLink, by, { orgId: org, offerId }, null);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, northBm, worker, other] = await Promise.all(['hr', 'bm', 'nbm', 'worker', 'other'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [worker, ['EMPLOYEE'], [central]],
    [other, ['EMPLOYEE'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
});

describe('answering an offer signed in', () => {
  it('the employee accepts their own offer once; who, when and from where are kept; HR is told; it is audited', async () => {
    const offerId = await release(bm, await recordOf(worker));
    expect((await letter(offerId)).acceptance).toEqual({ status: 'WAITING' });

    // Nobody answers someone else's offer, whatever their role.
    expect(await failure(respond(other, { offerId, decision: 'ACCEPT' }))).toBe('NOT_FOUND');
    expect(await failure(respond(hr, { offerId, decision: 'ACCEPT' }))).toBe('NOT_FOUND');

    const requestId = randomUUID();
    expect(await respond(worker, { offerId, decision: 'ACCEPT' }, requestId)).toMatchObject({ acceptance: 'ACCEPTED' });
    expect(await respond(worker, { offerId, decision: 'ACCEPT' }, requestId)).toMatchObject({ acceptance: 'ACCEPTED' });
    // The whole forwarded-for chain is kept with the answer: its right-hand entries are added by Google's servers.
    expect((await letter(offerId)).acceptance).toMatchObject({
      status: 'ACCEPTED',
      by: 'EMPLOYEE',
      uid: worker.uid,
      ip: '203.0.113.7',
      forwardedFor: '203.0.113.7, 10.0.0.1',
      userAgent: 'Mozilla/5.0 (Test)',
      reason: null,
      at: expect.anything(),
    });
    expect(await kinds(bm)).toEqual(['offer.accepted']);
    expect(await kinds(hr)).toEqual(['offer.accepted']);
    expect(await kinds(northBm)).toEqual([]);

    // A second answer is refused in plain words.
    await expect(respond(worker, { offerId, decision: 'DECLINE', reason: 'Changed my mind' })).rejects.toThrow('This offer has already been accepted.');
    const [entry] = await expectDetailsApart(org, 'employee.offer.accept', 'offers.release');
    expect(entry).toMatchObject({ actorUid: worker.uid, after: { offerId, acceptance: 'ACCEPTED', by: 'EMPLOYEE', ip: '203.0.113.7', forwardedFor: '203.0.113.7, 10.0.0.1' } });
  });

  it('an offer released before answers were taken online is not answered online, nor given a joining link', async () => {
    const offerId = await release(bm, await recordOf(worker));
    // As an offer released before this change: no answer waits.
    await db.doc(`orgs/${org}/offerLetters/${offerId}`).update({ acceptance: FieldValue.delete() });
    await expect(respond(worker, { offerId, decision: 'DECLINE', reason: 'Already working here' })).rejects.toThrow(
      'This offer letter was released before offers could be answered online. Speak to HR about it.',
    );
    expect(await failure(respond(worker, { offerId, decision: 'ACCEPT' }))).toBe('OFFER_NOT_ONLINE');
    expect(await failure(makeLink(hr, offerId))).toBe('OFFER_NOT_ONLINE');
    expect((await letter(offerId)).acceptance).toBeUndefined();
    expect(await kinds(bm)).toEqual([]);
  });

  it("a letter released before the account was linked becomes the person's to read and answer once it is", async () => {
    const nita = await createUser('nita@stories.test');
    const nitaId = (await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Nita Rao', branchId: central })).employeeId;
    await call(emp.transition, hr, { orgId: org, employeeId: nitaId, transition: 'START_ONBOARDING' });
    const offerId = await release(bm, nitaId);
    expect((await letter(offerId)).employeeUid).toBeNull();
    expect(await failure(call(offers.open, nita, { orgId: org, offerId }, null))).toBe('NOT_FOUND');

    await call(emp.linkAccount, hr, { orgId: org, employeeId: nitaId, email: nita.email });
    expect((await letter(offerId)).employeeUid).toBe(nita.uid);
    expect((await call<{ contentType: string }>(offers.open, nita, { orgId: org, offerId }, null)).contentType).toBe('application/pdf');
    expect(await respond(nita, { offerId, decision: 'ACCEPT' })).toMatchObject({ acceptance: 'ACCEPTED' });
    const onboarding = (await db.doc(`orgs/${org}/employees/${nitaId}`).get()).get('onboarding') as { key: string; done: boolean }[];
    expect(onboarding.find((i) => i.key === 'offer-letter')).toMatchObject({ done: true });

    // Linked by granting roles (found by email) works the same.
    const ravi = (await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Ravi Kumar', email: 'ravi@stories.test', branchId: central })).employeeId;
    const raviOffer = await release(bm, ravi);
    expect((await letter(raviOffer)).employeeUid).toBeNull();
    const raviUser = await createUser('ravi@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: raviUser.email, roles: ['EMPLOYEE'], branchIds: [central] });
    expect((await letter(raviOffer)).employeeUid).toBe(raviUser.uid);
  });

  it('a decline needs a reason; a withdrawn, replaced or lapsed offer cannot be answered', async () => {
    const workerId = await recordOf(worker);
    const first = await release(bm, workerId);
    expect(await failure(respond(worker, { offerId: first, decision: 'DECLINE' }))).toBe('INVALID_INPUT');
    // Replaced by a newer letter.
    const second = await release(hr, workerId);
    await expect(respond(worker, { offerId: first, decision: 'ACCEPT' })).rejects.toThrow('This offer letter has been withdrawn or replaced by a newer one.');
    // Its date has passed (as if released long ago).
    await db.doc(`orgs/${org}/offerLetters/${second}`).update({ acceptBy: inDays(-1) });
    expect(await failure(respond(worker, { offerId: second, decision: 'ACCEPT' }))).toBe('OFFER_LAPSED');
    await db.doc(`orgs/${org}/offerLetters/${second}`).update({ acceptBy: inDays(3) });
    expect(await respond(worker, { offerId: second, decision: 'DECLINE', reason: 'Moving to another city' })).toMatchObject({ acceptance: 'DECLINED' });
    expect((await letter(second)).acceptance).toMatchObject({ status: 'DECLINED', reason: 'Moving to another city' });
    expect(await kinds(bm)).toEqual(['offer.declined']);
    expect(await auditEntries(org, 'employee.offer.decline')).toHaveLength(1);
  });

  it('accept and decline at the same moment: one answer is kept', async () => {
    const offerId = await release(bm, await recordOf(worker));
    const results = await Promise.allSettled([respond(worker, { offerId, decision: 'ACCEPT' }), respond(worker, { offerId, decision: 'DECLINE', reason: 'Not for me' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('OFFER_ANSWERED');
    expect([...(await auditEntries(org, 'employee.offer.accept')), ...(await auditEntries(org, 'employee.offer.decline'))]).toHaveLength(1);
  });
});

describe('the joining link', () => {
  it('those who release offers at the branch make it; a new one stops the old; the candidate reads, opens and accepts; the joining checklist is ticked', async () => {
    const nitaId = (await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Nita Rao', branchId: central })).employeeId;
    await call(emp.transition, hr, { orgId: org, employeeId: nitaId, transition: 'START_ONBOARDING' });
    const offerId = await release(bm, nitaId);

    expect(await failure(makeLink(northBm, offerId))).toBe('NOT_FOUND');
    expect(await failure(makeLink(worker, offerId))).toBe('NOT_FOUND');
    const old = await makeLink(bm, offerId);
    const { code } = await makeLink(hr, offerId);
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(await letter(offerId))).not.toContain(code);
    expect(await auditEntries(org, 'employee.offer.link')).toHaveLength(2);

    expect((await site('GET', { o: org, l: offerId, c: old.code })).status).toBe(404);
    expect((await site('GET', { o: org, l: offerId, c: 'f'.repeat(64) })).status).toBe(404);
    const shown = await site('GET', { o: org, l: offerId, c: code });
    expect(shown.status).toBe(200);
    expect(shown.headers['Cache-Control']).toBe('no-store');
    expect(shown.body).toMatchObject({ ok: true, canAnswer: true, offer: { employeeName: 'Nita Rao', acceptance: 'WAITING' } });
    const pdf = await site('GET', { o: org, l: offerId, c: code, file: '1' });
    expect(pdf.headers['Content-Type']).toBe('application/pdf');
    expect(Buffer.from(pdf.body).subarray(0, 5).toString()).toBe('%PDF-');

    expect((await site('POST', { o: org, l: offerId, c: old.code, decision: 'ACCEPT' })).status).toBe(404);
    const answered = await site('POST', { o: org, l: offerId, c: code, decision: 'ACCEPT' });
    expect(answered).toMatchObject({ status: 200, body: { ok: true, acceptance: 'ACCEPTED' } });
    expect((await letter(offerId)).acceptance).toMatchObject({ status: 'ACCEPTED', by: 'CANDIDATE', uid: null, ip: '198.51.100.9', forwardedFor: '198.51.100.9', userAgent: 'Candidate browser' });
    const nita = (await db.doc(`orgs/${org}/employees/${nitaId}`).get()).data()!;
    expect((nita.onboarding as { key: string; done: boolean }[]).find((i) => i.key === 'offer-letter')).toMatchObject({ done: true });
    expect(await kinds(bm)).toEqual(['offer.accepted']);
    expect((await auditEntries(org, 'employee.offer.accept'))[0]).toMatchObject({ actorUid: 'offer-link', after: { by: 'CANDIDATE' } });

    // Answered: the link shows only that, never the terms or the PDF again; a new link is refused too.
    const again = await site('GET', { o: org, l: offerId, c: code });
    expect(again.body).toMatchObject({ ok: true, canAnswer: false, why: 'This offer has already been accepted.', acceptance: 'ACCEPTED', offer: null });
    expect(JSON.stringify(again.body)).not.toContain('264000');
    expect((await site('GET', { o: org, l: offerId, c: code, file: '1' })).status).toBe(404);
    expect((await site('POST', { o: org, l: offerId, c: code, decision: 'DECLINE', reason: 'No' })).status).toBe(409);
    expect(await failure(makeLink(hr, offerId))).toBe('OFFER_ANSWERED');
  });

  it('once its date has passed, the link shows only that', async () => {
    const nitaId = (await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Nita Rao', branchId: central })).employeeId;
    const offerId = await release(bm, nitaId);
    const { code } = await makeLink(hr, offerId);
    await db.doc(`orgs/${org}/offerLetters/${offerId}`).update({ acceptBy: inDays(-1) });
    const shown = await site('GET', { o: org, l: offerId, c: code });
    expect(shown).toMatchObject({
      status: 200,
      body: { ok: true, canAnswer: false, offer: null, acceptance: 'WAITING', why: 'The date to accept this offer has passed. Ask HR for a new offer letter.' },
    });
    expect((await site('GET', { o: org, l: offerId, c: code, file: '1' })).status).toBe(404);
    expect((await site('POST', { o: org, l: offerId, c: code, decision: 'ACCEPT' })).status).toBe(409);
  });

  it('nobody makes a joining link for their own offer, whatever their role', async () => {
    const offerId = await release(hr, await recordOf(bm));
    await expect(makeLink(bm, offerId)).rejects.toThrow("You can't make a joining link for your own offer letter.");
    expect(await failure(makeLink(bm, offerId))).toBe('FORBIDDEN');
    expect(await auditEntries(org, 'employee.offer.link')).toHaveLength(0);
    expect((await makeLink(hr, offerId)).code).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a withdrawn letter takes its link with it; HR documents Off closes the page; the hourly limits stop a flood', async () => {
    const nitaId = (await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Nita Rao', branchId: central })).employeeId;
    const offerId = await release(bm, nitaId);
    const { code } = await makeLink(bm, offerId);
    await call(offers.withdraw, hr, { orgId: org, offerId, reason: 'Position filled' });
    expect((await site('GET', { o: org, l: offerId, c: code })).status).toBe(404);
    expect((await site('POST', { o: org, l: offerId, c: code, decision: 'ACCEPT' })).body).toMatchObject({ ok: false, error: 'This offer letter has been withdrawn or replaced by a newer one.' });

    const fresh = await release(bm, nitaId);
    const link = await makeLink(bm, fresh);
    await counterRef(OFFER_LINK_KEYS.all).set({ count: OFFER_LINK_LIMITS.all });
    expect((await site('GET', { o: org, l: fresh, c: link.code })).status).toBe(429);
    expect((await site('POST', { o: org, l: fresh, c: link.code, decision: 'ACCEPT' })).status).toBe(429);
    expect((await letter(fresh)).acceptance).toEqual({ status: 'WAITING' });
    await counterRef(OFFER_LINK_KEYS.all).delete();

    await call(modules.set, sa, { orgId: org, branchId: central, states: { hrDocuments: 'OFF' } });
    expect((await site('GET', { o: org, l: fresh, c: link.code })).status).toBe(404);
  });
});
