import { randomBytes, randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import * as idCards from '../../src/hr/idCards.js';
import * as kiosk from '../../src/hr/kiosk.js';
import { handleKioskPublic } from '../../src/hr/kioskPublic.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Staff ID cards (docs/HRMS.md §17; docs/DECISIONS.md D142): numbered, issued to those at work, replaced with a reason
 * (the issue number goes up), cancelled with a reason, and a cancelled or replaced card stops working at once at the
 * branch's kiosks and on its scanner phones.
 */

let sa: TestUser, bm: TestUser, northBm: TestUser, lib: TestUser, hr: TestUser, worker: TestUser, other: TestUser;
let org: string, central: string, north: string, workerId: string, otherId: string;

type Out = { status: number; body: Record<string, unknown> & { ok: boolean; reason?: string } };

/** The kiosk page's /api/kiosk, called in-process with its key. */
async function api(key: string | null, body: Record<string, unknown>, query: Record<string, string> = {}): Promise<Out> {
  const out: Out = { status: 0, body: { ok: false } };
  const res = {
    status(n: number) {
      out.status = n;
      return res;
    },
    set: () => res,
    json(b: unknown) {
      out.body = b as Out['body'];
    },
    send(b?: unknown) {
      out.body = { ok: false, reason: String(b) };
    },
  };
  const headers: Record<string, string> = { 'x-forwarded-for': '198.51.100.30', ...(key ? { 'x-kiosk-key': key } : {}) };
  await handleKioskPublic({ method: 'POST', path: '/api/kiosk', query, body, headers, ip: '198.51.100.30' } as never, res);
  return out;
}

/** A kiosk at Central, paired; its key as the tablet keeps it. */
async function centralKiosk() {
  const s = randomBytes(32).toString('base64url');
  const { kioskId } = await call<{ kioskId: string }>(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door' });
  const { token } = await call<{ token: string }>(kiosk.pairLink, bm, { orgId: org, kioskId }, null);
  expect(await api(null, { pair: `${org}.${kioskId}.${token}`, secret: s }, { part: 'pair' })).toMatchObject({ status: 200 });
  return `${org}.${kioskId}.${s}`;
}

const employee = async (id: string) => (await db.doc(`orgs/${org}/employees/${id}`).get()).data()!;
type Issued = { issued: number; more: boolean; cards: Record<string, { code: string; cardNo: string; issueNo: number }> };

beforeEach(async () => {
  await resetEmulators();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, northBm, lib, hr, worker, other] = await Promise.all(['bm', 'nbm', 'lib', 'hr', 'worker', 'other'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [lib, ['LIBRARIAN'], [central]],
    [hr, ['HR_ADMIN'], ['*']],
    [worker, ['EMPLOYEE'], [central]],
    [other, ['EMPLOYEE'], [north]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  const idOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  [workerId, otherId] = await Promise.all([idOf(worker), idOf(other)]);
  await db.doc(`orgs/${org}/employees/${workerId}`).update({ fullName: 'Asha Kumar' });
});

describe('issuing ID cards', () => {
  it("a branch's manager issues cards to everyone at work there without one: numbered, issue 1, audited apart; a librarian or another branch's manager may not; replayed", async () => {
    expect(await failure(call(idCards.issue, lib, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, northBm, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, northBm, { orgId: org, employeeIds: [workerId] }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, bm, { orgId: org }))).toBe('INVALID_INPUT');
    const past = await db.collection(`orgs/${org}/employees`).add({ orgId: org, branchId: central, status: 'OFFBOARDED', fullName: 'Old Hand' });
    const requestId = randomUUID();
    const out = await call<Issued>(idCards.issue, bm, { orgId: org, branchId: central }, requestId);
    expect(out.issued).toBeGreaterThanOrEqual(3);
    expect(out.more).toBe(false);
    expect(await call(idCards.issue, bm, { orgId: org, branchId: central }, requestId)).toEqual(out);
    const mine = await employee(workerId);
    expect(mine.card).toMatchObject({ cardNo: expect.stringMatching(/^IDC-\d{5}$/), issueNo: 1 });
    expect(mine.cardCode).toBe(out.cards[workerId].code);
    expect(new Set(Object.values(out.cards).map((c) => c.cardNo)).size).toBe(out.issued);
    expect((await past.get()).get('card')).toBeUndefined();
    const card = (await db.doc(`orgs/${org}/idCards/${mine.card.cardId}`).get()).data()!;
    expect(card).toMatchObject({ employeeId: workerId, branchId: central, status: 'ISSUED', why: 'FIRST', issueNo: 1, code: mine.cardCode, issuedBy: { uid: bm.uid } });
    const entries = await expectDetailsApart(org, 'idCard.issue', 'employees.view');
    expect(entries.find((e) => e.entityId === workerId)).toMatchObject({ actorUid: bm.uid, branchId: central, after: { cardNo: mine.card.cardNo, issueNo: 1, keptCode: false } });
    // Head office's people: HR, with every branch.
    expect(await failure(call(idCards.issue, bm, { orgId: org, branchId: null }))).toBe('FORBIDDEN');
    expect((await call<Issued>(idCards.issue, hr, { orgId: org, branchId: null })).issued).toBeGreaterThanOrEqual(1);
  });

  it('someone given a kiosk code before cards had numbers keeps it: a card already printed goes on working', async () => {
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ cardCode: 'ABCDEFGHJKLM' });
    const out = await call<Issued>(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    expect(out.cards[workerId].code).toBe('ABCDEFGHJKLM');
    expect((await auditEntries(org, 'idCard.issue'))[0]).toMatchObject({ after: { keptCode: true } });
  });
});

describe('replacing and cancelling a card', () => {
  it('a lost card is replaced: a new number and code, issue 2, the old card replaced with who and why; two pressing at once make one new card', async () => {
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    const first = (await employee(workerId)).card;
    expect(await failure(call(idCards.replace, lib, { orgId: org, employeeId: workerId, cardId: first.cardId, reason: 'LOST' }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.replace, northBm, { orgId: org, employeeId: workerId, cardId: first.cardId, reason: 'LOST' }))).toBe('FORBIDDEN');
    const results = await Promise.allSettled([
      call(idCards.replace, bm, { orgId: org, employeeId: workerId, cardId: first.cardId, reason: 'LOST', note: 'Dropped on the bus' }),
      call(idCards.replace, hr, { orgId: org, employeeId: workerId, cardId: first.cardId, reason: 'DAMAGED' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('CARD_CHANGED');
    const now = await employee(workerId);
    expect(now.card).toMatchObject({ issueNo: 2 });
    expect(now.card.cardNo).not.toBe(first.cardNo);
    expect(now.cardCode).not.toBe((await db.doc(`orgs/${org}/idCards/${first.cardId}`).get()).get('code'));
    expect((await db.doc(`orgs/${org}/idCards/${first.cardId}`).get()).data()).toMatchObject({ status: 'REPLACED', endedBy: expect.any(Object), endReason: expect.stringMatching(/LOST|DAMAGED/) });
    expect((await db.collection(`orgs/${org}/idCards`).where('employeeId', '==', workerId).get()).size).toBe(2);
    const [entry] = await expectDetailsApart(org, 'idCard.replace', 'employees.view');
    expect(entry).toMatchObject({ entityId: workerId, before: { cardNo: first.cardNo, issueNo: 1 }, after: { issueNo: 2 } });
    const { cards } = await call<{ cards: { status: string; issueNo: number }[] }>(idCards.history, bm, { orgId: org, employeeId: workerId }, null);
    expect(cards.map((c) => [c.issueNo, c.status])).toEqual([
      [2, 'ISSUED'],
      [1, 'REPLACED'],
    ]);
  });

  it('a card is cancelled with a reason, in plain words when it is missing; replayed; nothing more to cancel or replace after it', async () => {
    expect(await failure(call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: 'none', reason: 'LEFT' }))).toBe('NO_CARD');
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    const { cardId } = (await employee(workerId)).card;
    expect(await failure(call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId, reason: 'OTHER' }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    expect(await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId, reason: 'LOST' }, requestId)).toEqual({ cancelled: true });
    expect(await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId, reason: 'LOST' }, requestId)).toEqual({ cancelled: true });
    const after = await employee(workerId);
    expect(after.card).toBeNull();
    expect(after.cardCode).toBeUndefined();
    expect((await db.doc(`orgs/${org}/idCards/${cardId}`).get()).get('status')).toBe('CANCELLED');
    expect(await auditEntries(org, 'idCard.cancel')).toHaveLength(1);
    const e = await call(idCards.replace, bm, { orgId: org, employeeId: workerId, cardId, reason: 'LOST' }).catch((x: { message: string; details?: { reason: string } }) => x);
    expect((e as { details?: { reason: string } }).details?.reason).toBe('NO_CARD');
    expect((e as { message: string }).message).toMatch(/Asha Kumar has no card that works/);
    // Someone who is not at work has their card cancelled, not replaced.
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ status: 'OFFBOARDED' });
    const left = (await employee(workerId)).card;
    expect(await failure(call(idCards.replace, bm, { orgId: org, employeeId: workerId, cardId: left.cardId, reason: 'LOST' }))).toBe('NOT_WORKING');
  });
});

describe("the ID cards tab's list", () => {
  it("lists the branch's people with their cards and counts, and warns of leavers whose card still works; one cancel clears the warning", async () => {
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    expect(await failure(call(idCards.list, lib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.list, northBm, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    type Listed = { people: { employeeId: string; card: unknown }[]; leaversWithCard: { employeeId: string; card: { cardId: string } }[]; summary: Record<string, number> };
    let out = await call<Listed>(idCards.list, bm, { orgId: org, branchId: central }, null);
    expect(out.people.find((p) => p.employeeId === workerId)?.card).toMatchObject({ issueNo: 1 });
    expect(out.summary.withCard).toBe(1);
    expect(out.summary.without).toBe(out.summary.people - 1);
    expect(out.leaversWithCard).toEqual([]);
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ status: 'OFFBOARDED' });
    out = await call<Listed>(idCards.list, bm, { orgId: org, branchId: central }, null);
    expect(out.leaversWithCard.map((p) => p.employeeId)).toEqual([workerId]);
    expect(out.people.map((p) => p.employeeId)).not.toContain(workerId);
    await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: out.leaversWithCard[0].card.cardId, reason: 'LEFT' });
    expect((await call<Listed>(idCards.list, bm, { orgId: org, branchId: central }, null)).leaversWithCard).toEqual([]);
  });

  it('a leaver holding only a kiosk code from before cards had numbers: the code is stopped with no card number; replayed; refused elsewhere', async () => {
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ cardCode: 'ABCDEFGHJKLM', status: 'OFFBOARDED' });
    type Listed = { leaversWithCard: { employeeId: string; card: unknown; cardCode: string | null }[] };
    const out = await call<Listed>(idCards.list, bm, { orgId: org, branchId: central }, null);
    expect(out.leaversWithCard).toMatchObject([{ employeeId: workerId, card: null, cardCode: 'ABCDEFGHJKLM' }]);
    expect(await failure(call(idCards.cancel, northBm, { orgId: org, employeeId: workerId, cardId: null, reason: 'LEFT' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: null, reason: 'LEFT' }, requestId)).toEqual({ cancelled: true });
    expect(await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: null, reason: 'LEFT' }, requestId)).toEqual({ cancelled: true });
    expect((await employee(workerId)).cardCode).toBeUndefined();
    expect(await failure(call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: null, reason: 'LEFT' }))).toBe('NO_CARD');
    expect(await auditEntries(org, 'idCard.cancel')).toMatchObject([{ entityId: workerId, before: { cardNo: null, kioskCode: true }, reason: 'LEFT' }]);
    expect((await call<Listed>(idCards.list, bm, { orgId: org, branchId: central }, null)).leaversWithCard).toEqual([]);
  });

  it('a code-only cancel is refused once a numbered card was issued meanwhile (the screen showed an older state)', async () => {
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    expect(await failure(call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: null, reason: 'LOST' }))).toBe('CARD_CHANGED');
  });
});

describe('a cancelled or replaced card stops working', () => {
  it('at the kiosk, at once', async () => {
    const key = await centralKiosk();
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    const { cardCode, card } = await employee(workerId);
    expect(await api(key, { card: `STORYMAZE-STAFF:${cardCode}` })).toMatchObject({ status: 200, body: { punch: 'IN' } });
    await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: card.cardId, reason: 'LOST' });
    expect(await api(key, { card: `STORYMAZE-STAFF:${cardCode}` })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    // The roster the kiosk keeps for scans offline no longer names the card.
    const roster = await api(key, {}, { part: 'roster' });
    expect(JSON.stringify(roster.body)).not.toContain(cardCode);
  });

  it('on a scanner phone: the Scan screen is told whose card works, and that a replaced or cancelled one does not', async () => {
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    await call(idCards.issue, northBm, { orgId: org, employeeIds: [otherId] });
    const { cardCode, card } = await employee(workerId);
    const scan = (code: string, by = lib) =>
      call<{ state: string; name: string | null; cardNo: string | null }>(idCards.scan, by, { orgId: org, branchId: central, scanned: `STORYMAZE-STAFF:${code}` }, null);
    expect(await failure(scan(cardCode, worker))).toBe('FORBIDDEN');
    expect(await scan(cardCode)).toEqual({ state: 'WORKS', name: 'Asha', cardNo: card.cardNo });
    await call(idCards.replace, bm, { orgId: org, employeeId: workerId, cardId: card.cardId, reason: 'DAMAGED' });
    expect(await scan(cardCode)).toEqual({ state: 'REPLACED', name: null, cardNo: card.cardNo });
    const next = await employee(workerId);
    await call(idCards.cancel, bm, { orgId: org, employeeId: workerId, cardId: next.card.cardId, reason: 'LOST' });
    expect((await scan(next.cardCode)).state).toBe('CANCELLED');
    expect((await scan('ZZZZZZZZZZZZ')).state).toBe('UNKNOWN');
  });
});
