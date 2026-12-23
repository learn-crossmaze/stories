import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import { db } from '../../src/core/firebase.js';
import * as letters from '../../src/memberLetters/letters.js';
import * as fns from '../../src/index.js';
import { handleVerifyPublic } from '../../src/memberLetters/verify.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Member letters and certificates (docs/MEMBER_LETTERS.md): templates with placeholders, issued one at a time or in
// bulk with a number from the register, checked on the website by their code, downloaded by the member.

let sa: TestUser, owner: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser;
let org: string, central: string, north: string, plan: string;

const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;
const phone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function grant(u: TestUser, roles: string[], branchIds: string[]) {
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
}
const register = async (fullName: string, extra: Record<string, unknown> = {}) =>
  (await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone: phone(), address, ...extra })).memberId;
const issue = (memberIds: string[], extra: Record<string, unknown> = {}, by = lib, requestId?: string) =>
  call<{ issued: { letterId: string; number: string; memberId: string }[]; skipped: number }>(
    letters.issue,
    by,
    { orgId: org, docTemplateId: 'membership', memberIds, send: false, ...extra },
    requestId,
  );

/** GET /api/verify?code=… as the website asks it. */
async function verify(code: string, method = 'GET') {
  const r = { code: 0, body: undefined as unknown };
  const res = {
    status(n: number) {
      r.code = n;
      return res;
    },
    set() {
      return res;
    },
    json(b: unknown) {
      r.body = b;
    },
    send(b?: unknown) {
      r.body = b;
    },
  };
  await handleVerifyPublic({ method, query: { code }, headers: { 'x-forwarded-for': '203.0.113.9' }, ip: '203.0.113.9' } as never, res as never);
  return r as { code: number; body: { ok: boolean; document?: Record<string, unknown> } };
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, lib, northLib] = await Promise.all(['owner', 'bm', 'lib', 'northlib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  plan = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Reader Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 0,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
      deliveryEligible: false,
    })
  ).planId;
});

describe('templates', () => {
  const template = (extra: Record<string, unknown> = {}) => ({
    orgId: org,
    title: 'Summer reading award',
    kind: 'CUSTOM',
    layout: 'CERTIFICATE',
    heading: 'Summer Reader',
    body: 'Presented to\n{{member_name}}\nfor reading {{books_read}} books this summer at {{branch_name}}.',
    ...extra,
  });

  it('are written by head office; unknown placeholders are refused in plain words', async () => {
    const list = await call<{ templates: { id: string; builtIn: boolean }[] }>(letters.templates, lib, { orgId: org }, null);
    expect(list.templates.map((t) => t.id)).toEqual(expect.arrayContaining(['welcome', 'challenge', 'membership']));
    // Templates are for the whole organization: a branch's manager can't change them.
    expect(await failure(call(letters.saveTemplate, bm, template()))).toBe('FORBIDDEN');
    expect(await failure(call(letters.saveTemplate, lib, template()))).toBe('FORBIDDEN');
    expect(await failure(call(letters.saveTemplate, owner, template({ body: 'Presented to {{member_name}} in {{shoe_size}}' })))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const first = await call<{ docTemplateId: string }>(letters.saveTemplate, owner, template(), requestId);
    expect(await call(letters.saveTemplate, owner, template(), requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/memberLetterTemplates`).get()).size).toBe(1);

    // Editing a built-in saves the library's own copy under the same id.
    await call(letters.saveTemplate, owner, { ...template({ kind: 'WELCOME', layout: 'LETTER', heading: 'Welcome, {{member_name}}' }), docTemplateId: 'welcome' });
    expect(await get('memberLetterTemplates/welcome')).toMatchObject({ heading: 'Welcome, {{member_name}}', status: 'ACTIVE' });

    // An archived template can't be issued.
    await call(letters.setTemplateStatus, owner, { orgId: org, docTemplateId: first.docTemplateId, status: 'ARCHIVED' });
    const memberId = await register('Asha Rao');
    expect(await failure(issue([memberId], { docTemplateId: first.docTemplateId }))).toBe('TEMPLATE_NOT_ACTIVE');
  });
});

describe('issuing', () => {
  it('one member: numbered from the register, filled in, and audited', async () => {
    const memberId = await register('Asha Rao');
    // Only staff of the member's branch issue.
    expect(await failure(issue([memberId], {}, northLib))).toBe('FORBIDDEN');
    // A template that mentions the plan needs one; a challenge certificate needs the challenge's name.
    expect(await failure(issue([memberId], { docTemplateId: 'welcome' }))).toBe('INVALID_INPUT');
    expect(await failure(issue([memberId], { docTemplateId: 'challenge' }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const r = await issue([memberId], {}, lib, requestId);
    expect(await issue([memberId], {}, lib, requestId)).toEqual(r);
    expect(r.issued).toHaveLength(1);
    expect(r.issued[0].number).toMatch(/^DOC-\d{4}-00001$/);
    const l = await get(`memberLetters/${r.issued[0].letterId}`);
    expect(l).toMatchObject({ status: 'ISSUED', memberName: 'Asha Rao', branchName: 'Central', title: 'Membership certificate', send: 'OFF' });
    expect(l.body).toContain('Asha Rao');
    expect(l.body).toContain('Stories Corporate at Central');
    expect(l.body).not.toContain('{{');
    expect(l.verifyCode).toMatch(/^[A-HJKMNP-Z2-9]{10}$/);
    expect((await db.collection(`orgs/${org}/memberLetters`).get()).size).toBe(1);
    const [entry] = await expectDetailsApart(org, 'memberLetter.issue', 'memberLetters.issue');
    expect(entry).toMatchObject({ memberId, after: { number: r.issued[0].number, title: 'Membership certificate', send: false } });

    // With a plan, the welcome letter fills it in; the challenge certificate takes the challenge's name.
    const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId: plan });
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
    const welcome = await issue([memberId], { docTemplateId: 'welcome' });
    expect((await get(`memberLetters/${welcome.issued[0].letterId}`)).body).toContain('Your plan is Reader Two');
    const award = await issue([memberId], { docTemplateId: 'challenge', challenge: 'Summer Reading Challenge 2026' });
    expect((await get(`memberLetters/${award.issued[0].letterId}`)).body).toContain('for completing Summer Reading Challenge 2026 at Central, with 0 books read.');
  });

  it('in bulk: each member gets the next number; closed memberships are left out', async () => {
    const ids = await Promise.all(['Asha Rao', 'Ravi Kumar', 'Meera Iyer'].map((n) => register(n)));
    await call(members.setStatus, bm, { orgId: org, memberId: ids[2], status: 'CLOSED', reason: 'Moved away' });
    const r = await issue([...ids, ids[0]]);
    expect(r.skipped).toBe(1);
    expect(r.issued.map((i) => i.number.slice(-5)).sort()).toEqual(['00001', '00002']);
    expect(await failure(issue(Array.from({ length: 51 }, () => ids[0])))).toBe('INVALID_INPUT');
    expect(await failure(issue([ids[2]]))).toBe('MEMBER_INACTIVE');
  });

  it('two issuing at once get different numbers', async () => {
    const [a, b] = await Promise.all([register('Asha Rao'), register('Ravi Kumar')]);
    const [x, y] = await Promise.all([issue([a]), issue([b], {}, bm)]);
    expect(new Set([x.issued[0].number, y.issued[0].number]).size).toBe(2);
  });

  // Upcoming (D94): the Super Admin's calls get past the router and the action's own check at the home branch alike.
  it('Member letters Upcoming at a branch: a Super Admin issues, previews and lists there; staff are refused as if off', async () => {
    const atCentral = await register('Asha Rao');
    await call(modules.set, sa, { orgId: org, branchId: central, states: { memberLetters: 'UPCOMING' } });
    const api = <R>(action: string, by: TestUser, data: Record<string, unknown>, requestId: string | null = null) =>
      call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
    const { issued } = await api<{ issued: { letterId: string }[] }>('memberLetters-issue', sa, { docTemplateId: 'membership', memberIds: [atCentral], send: false }, randomUUID());
    expect(issued).toHaveLength(1);
    expect(await api('memberLetters-preview', sa, { docTemplateId: 'membership', memberId: atCentral })).toBeTruthy();
    expect((await api<{ letters: unknown[] }>('memberLetters-list', sa, { memberId: atCentral })).letters).toHaveLength(1);
    // Staff with the right are refused as if it were off, through the router and at the action alike.
    expect(await failure(api('memberLetters-issue', owner, { docTemplateId: 'membership', memberIds: [atCentral], send: false }, randomUUID()))).toBe('MODULE_OFF');
    expect(await failure(issue([atCentral], {}, owner))).toBe('MODULE_OFF');
    expect(await failure(call(letters.list, lib, { orgId: org, memberId: atCentral }, null))).toBe('MODULE_OFF');
    // Coming soon is open to no one.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { memberLetters: 'COMING_SOON' } });
    expect(await failure(issue([atCentral], {}, sa))).toBe('MODULE_OFF');
  });

  // The calls name members, not a branch, so the router can't check the switch: each action checks it at the home branch.
  it('Member letters switched off at one branch: nothing is issued, previewed or listed for its members there', async () => {
    const atCentral = await register('Asha Rao', { email: 'asha@stories.test' });
    const {
      issued: [before],
    } = await issue([atCentral]);
    const atNorth = (await call<{ memberId: string }>(members.register, northLib, { orgId: org, homeBranchId: north, fullName: 'Ravi Kumar', dob: '1990-05-01', phone: phone(), address })).memberId;
    await call(modules.set, sa, { orgId: org, branchId: central, states: { memberLetters: 'OFF' } });

    expect(await failure(issue([atCentral]))).toBe('MODULE_OFF');
    expect(await failure(issue([atCentral], {}, owner))).toBe('MODULE_OFF');
    // In bulk, one member at a branch where it is off refuses the lot.
    expect(await failure(issue([atNorth, atCentral], {}, owner))).toBe('MODULE_OFF');
    expect(await failure(call(letters.preview, lib, { orgId: org, docTemplateId: 'membership', memberId: atCentral }, null))).toBe('MODULE_OFF');
    expect(await failure(call(letters.list, lib, { orgId: org, memberId: atCentral }, null))).toBe('MODULE_OFF');
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    expect(await failure(call(letters.mine, asha, { orgId: org, memberId: atCentral }, null))).toBe('MODULE_OFF');
    // Someone without the permission is still told FORBIDDEN, not about the switch.
    expect(await failure(issue([atCentral], {}, northLib))).toBe('FORBIDDEN');
    expect(
      await db
        .collection(`orgs/${org}/memberLetters`)
        .get()
        .then((q) => q.docs.map((d) => d.id)),
    ).toEqual([before.letterId]);

    // Where it is on, all as before.
    const north1 = await issue([atNorth], {}, northLib);
    expect(north1.issued).toHaveLength(1);
    expect((await call<{ letters: unknown[] }>(letters.list, northLib, { orgId: org, memberId: atNorth }, null)).letters).toHaveLength(1);
  });

  it('sending queues the document to the member once', async () => {
    const memberId = await register('Asha Rao', { email: 'asha@stories.test' });
    const r = await issue([memberId], { send: true });
    expect(await get(`memberLetters/${r.issued[0].letterId}`)).toMatchObject({ send: 'QUEUED' });
  });
});

describe('the register, the website check and the member app', () => {
  it('anyone with the code sees only what is needed; a withdrawn one says it is no longer valid', async () => {
    const memberId = await register('Asha Rao Kumar', { email: 'asha@stories.test' });
    const {
      issued: [one],
    } = await issue([memberId]);
    const { verifyCode } = await get(`memberLetters/${one.letterId}`);

    const ok = await verify(verifyCode.toLowerCase());
    expect(ok.code).toBe(200);
    expect(ok.body.document).toEqual({
      valid: true,
      title: 'Membership certificate',
      number: one.number,
      issuedOn: expect.any(String),
      issuedTo: 'Asha K.',
      library: 'Stories Corporate',
      branch: 'Central',
    });
    expect(JSON.stringify(ok.body)).not.toContain('Rao Kumar');
    expect((await verify('ABCDEFGHJK')).code).toBe(404);
    expect((await verify('nonsense')).code).toBe(404);
    expect((await verify(verifyCode, 'POST')).code).toBe(405);

    // The member downloads theirs.
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    expect((await call<{ letters: { id: string }[] }>(letters.mine, asha, { orgId: org, memberId }, null)).letters.map((l) => l.id)).toEqual([one.letterId]);
    const pdf = await call<{ content: string; fileName: string }>(letters.minePdf, asha, { orgId: org, letterId: one.letterId }, null);
    expect(pdf.fileName).toBe(`${one.number}.pdf`);
    expect(Buffer.from(pdf.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    const stranger = await createUser('stranger@stories.test');
    expect(await failure(call(letters.mine, stranger, { orgId: org, memberId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(letters.minePdf, stranger, { orgId: org, letterId: one.letterId }, null))).toBe('FORBIDDEN');

    // Staff see the register of their branch.
    expect((await call<{ letters: unknown[] }>(letters.list, lib, { orgId: org, branchId: central }, null)).letters).toHaveLength(1);
    expect(await failure(call(letters.list, northLib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');

    // Withdrawing is for head office, with a reason; once.
    const withdraw = (by: TestUser, requestId?: string) => call(letters.withdraw, by, { orgId: org, letterId: one.letterId, reason: 'Issued to the wrong member' }, requestId);
    expect(await failure(withdraw(lib))).toBe('FORBIDDEN');
    expect(await failure(withdraw(bm))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await withdraw(owner, requestId);
    await withdraw(owner, requestId);
    expect(await failure(withdraw(owner))).toBe('LETTER_WITHDRAWN');
    const [entry] = await expectDetailsApart(org, 'memberLetter.withdraw', 'memberLetters.issue');
    expect(entry).toMatchObject({ reason: 'Issued to the wrong member' });

    expect((await verify(verifyCode)).body.document).toMatchObject({ valid: false });
    expect((await call<{ letters: unknown[] }>(letters.mine, asha, { orgId: org, memberId }, null)).letters).toEqual([]);
    expect(await failure(call(letters.minePdf, asha, { orgId: org, letterId: one.letterId }, null))).toBe('LETTER_WITHDRAWN');
  });
});
