import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as forms from '../../src/feedback/forms.js';
import { FEEDBACK_KEYS, FEEDBACK_LIMITS, handleFeedbackPublic } from '../../src/feedback/public.js';
import { visitorKey } from '../../src/core/limits.js';
import * as fns from '../../src/index.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, awayFromTheHour, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, tries, useUp } from './helpers.js';

/**
 * Feedback (docs/FEEDBACK.md): forms made and published by those who run a branch's feedback, answered once by
 * members in the member app and by anyone on the website's feedback page (with its spam guard and hourly limits), and
 * their results. Who may, who may not, another branch, refusals in plain words, replays, wrong states, the audit
 * entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, reader: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
/** An action through the one `api` router, which refuses what belongs to a module that is not On. */
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, ...data, ...(requestId ? { requestId } : {}) }, null);

/** The error's reason and its words. */
async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string; issues?: { path: string; message: string }[] }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string; issues?: { path: string; message: string }[] }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message, issues: err.details?.issues };
  }
  throw new Error('expected the call to fail');
}

const QUESTIONS = [
  { kind: 'RATING', label: 'How was your visit?' },
  { kind: 'CHOICE', label: 'What did you come for?', required: false, options: ['Borrowing', 'Reading', 'An event'] },
  { kind: 'TEXT', label: 'Anything else?', required: false },
];
const form = (over: Record<string, unknown> = {}) => ({ orgId: org, title: 'How are we doing?', intro: 'Two minutes, please.', questions: QUESTIONS, branchIds: [cen], audience: 'ANYONE', ...over });
type Saved = { formId: string; version: number };
const save = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) => call<Saved>(forms.saveForm, by, form(over), requestId);
const publish = (by: TestUser, formId: string) => call<{ status: string; version: number }>(forms.publish, by, { orgId: org, formId });
const close = (by: TestUser, formId: string) => call<{ status: string }>(forms.close, by, { orgId: org, formId });

interface Results {
  form: { title: string; status: string; open: boolean; canEdit: boolean };
  branches: {
    branchId: string;
    tally: { responses: number; ratings: Record<string, { n: number; sum: number; c4?: number }>; choices: Record<string, Record<string, number>>; texts: Record<string, number> };
  }[];
  comments: { branchId: string; source: string; texts: { key: string; text: string }[] }[];
}
const results = (by: TestUser, formId: string, branchId?: string) => call<Results>(forms.results, by, { orgId: org, formId, ...(branchId ? { branchId } : {}) }, null);

/** A stand-in for the HTTP response, keeping what the handler answered. */
const reply = () => {
  const r = { code: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    status(n: number) {
      r.code = n;
      return res;
    },
    set(k: string, v: string) {
      r.headers[k] = v;
      return res;
    },
    json(b: unknown) {
      r.body = b;
    },
    send(b?: unknown) {
      r.body = b;
    },
  };
  return { r, res };
};

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, reader, stranger] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'reader', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
});

describe('making a feedback form', () => {
  it('Owners and Senior Librarians make forms for their branches; others are refused in plain words', async () => {
    const { formId, version } = await save(seniorC);
    expect(version).toBe(1);
    const stored = (await db.doc(`orgs/${org}/feedbackForms/${formId}`).get()).data()!;
    expect(stored).toMatchObject({ status: 'DRAFT', branchIds: [cen], audience: 'ANYONE', closesOn: null, version: 1 });
    expect(stored.questions.map((q: { key: string; required: boolean }) => [q.key, q.required])).toEqual([
      ['q1', true],
      ['q2', false],
      ['q3', false],
    ]);

    expect(await failure(save(librarian))).toBe('FORBIDDEN');
    expect(await failure(save(stranger))).toBe('FORBIDDEN');
    // Another branch: a Senior Librarian of Central can't make or change a form that covers North.
    const both = await refusal(save(seniorC, { branchIds: [cen, nth] }));
    expect(both).toMatchObject({ reason: 'FORBIDDEN', message: 'You can only change feedback forms for branches you manage feedback at.' });
    expect(await failure(publish(seniorN, formId))).toBe('FORBIDDEN');
    const shared = await save(owner, { branchIds: [cen, nth] });
    expect(await failure(publish(seniorC, shared.formId))).toBe('FORBIDDEN');
  });

  it('refuses a choice without options and a last day already gone, at their fields', async () => {
    const bad = await refusal(save(seniorC, { questions: [{ kind: 'CHOICE', label: 'Pick one', options: ['Only'] }] }));
    expect(bad.reason).toBe('INVALID_INPUT');
    expect(bad.issues?.map((i) => [i.path, i.message])).toEqual([['questions.0.options', 'A choice question needs at least 2 options.']]);
    const past = await refusal(save(seniorC, { closesOn: '2024-01-01' }));
    expect(past.issues?.map((i) => [i.path, i.message])).toEqual([['closesOn', "The last day for answers can't be in the past."]]);
  });

  it('is published, closed and opened again; a wrong move is refused', async () => {
    const { formId } = await save(seniorC);
    expect(await failure(close(seniorC, formId))).toBe('INVALID_TRANSITION');
    expect((await publish(seniorC, formId)).status).toBe('PUBLISHED');
    const again = await refusal(publish(seniorC, formId));
    expect(again).toMatchObject({ reason: 'INVALID_TRANSITION', message: "This can't be done while the feedback form is published." });
    expect((await close(seniorC, formId)).status).toBe('CLOSED');
    expect((await publish(owner, formId)).status).toBe('PUBLISHED');
  });

  it('keeps its questions once published: the title and branches may still change', async () => {
    const { formId } = await save(seniorC);
    await publish(seniorC, formId);
    const changed = await refusal(save(seniorC, { formId, questions: [{ kind: 'RATING', label: 'Rate us' }] }));
    expect(changed).toMatchObject({ reason: 'QUESTIONS_LOCKED', message: "The questions can't change once the form has been published. Make a copy to ask other questions." });
    const { version } = await save(owner, { formId, title: 'Tell us how we did', branchIds: [cen, nth] });
    expect(version).toBe(3);
    expect((await db.doc(`orgs/${org}/feedbackForms/${formId}`).get()).get('title')).toBe('Tell us how we did');
  });

  it('a replay makes one form and one audit entry; the entries keep their details apart', async () => {
    const requestId = randomUUID();
    const first = await save(seniorC, {}, requestId);
    expect(await save(seniorC, {}, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/feedbackForms`).get()).size).toBe(1);
    await publish(seniorC, first.formId);
    await close(seniorC, first.formId);
    const [entry] = await expectDetailsApart(org, 'feedback.saveForm', 'feedback.manage');
    expect(entry).toMatchObject({ entityType: 'feedbackForm', entityId: first.formId, branchId: cen, before: null, after: { title: 'How are we doing?', audience: 'ANYONE', branchIds: [cen] } });
    expect((await auditEntries(org, 'feedback.saveForm')).length).toBe(1);
    await expectDetailsApart(org, 'feedback.publish', 'feedback.manage');
    await expectDetailsApart(org, 'feedback.close', 'feedback.manage');
    // A form for several branches is logged with no branch: only those with every branch read its details.
    await save(owner, { branchIds: [cen, nth], title: 'Both branches' });
    expect((await auditEntries(org, 'feedback.saveForm')).find((e) => e.after.title === 'Both branches')?.branchId).toBeNull();
  });

  it('two people changing it at once: one change is kept, the other is told to reload', async () => {
    const { formId, version } = await save(seniorC);
    const outcomes = await Promise.allSettled([save(seniorC, { formId, version, title: 'First change' }), save(owner, { formId, version, title: 'Second change' })]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason.details.reason).toBe('CHANGED_MEANWHILE');
    expect((await db.doc(`orgs/${org}/feedbackForms/${formId}`).get()).get('version')).toBe(2);
  });

  it('lists forms with a branch the person manages, and their answers there', async () => {
    const central = await save(seniorC, { title: 'Central only' });
    const shared = await save(owner, { title: 'Both', branchIds: [cen, nth] });
    await save(seniorN, { title: 'North only', branchIds: [nth] });
    type Listed = { forms: { id: string; title: string; canEdit: boolean }[] };
    const titles = async (u: TestUser) => (await call<Listed>(forms.forms, u, { orgId: org }, null)).forms.map((f) => [f.title, f.canEdit]).sort();
    expect(await titles(seniorC)).toEqual([
      ['Both', false],
      ['Central only', true],
    ]);
    expect(await titles(owner)).toEqual([
      ['Both', true],
      ['Central only', true],
      ['North only', true],
    ]);
    expect(await failure(call(forms.forms, librarian, { orgId: org }, null))).toBe('FORBIDDEN');
    expect(await failure(call(forms.forms, seniorC, { orgId: org, branchId: nth }, null))).toBe('FORBIDDEN');
    // Results of a form at a branch one doesn't manage: as if it weren't there.
    expect(await failure(results(seniorN, central.formId))).toBe('NOT_FOUND');
    expect(await failure(results(seniorC, shared.formId, nth))).toBe('FORBIDDEN');
  });
});

describe('members answering in the member app', () => {
  let memberId: string, northMember: string, formId: string;
  const input = (over: Record<string, unknown> = {}) => ({ orgId: org, branchId: cen, memberId, formId, answers: { q1: 4, q2: 'Reading', q3: 'More comics, please.' }, ...over });

  beforeEach(async () => {
    memberId = (await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, fullName: 'Asha Rao', dob: '1990-05-01', phone: '9800000001' })).memberId;
    northMember = (await call<{ memberId: string }>(members.register, owner, { orgId: org, homeBranchId: nth, fullName: 'Ravi Kumar', dob: '1988-03-02', phone: '9800000002' })).memberId;
    await Promise.all([memberId, northMember].map((m) => db.doc(`orgs/${org}/members/${m}`).update({ accountHolderUid: reader.uid })));
    formId = (await save(seniorC, { audience: 'MEMBERS' })).formId;
    await publish(seniorC, formId);
  });

  it('lists the forms open at the home branch and takes one answer, without the member’s name on it', async () => {
    type Mine = { forms: { id: string; answered: boolean; questions: unknown[] }[] };
    const mine = () => api<Mine>('me-feedback', { orgId: org, branchId: cen, memberId }, reader, null);
    expect((await mine()).forms.map((f) => [f.id, f.answered])).toEqual([[formId, false]]);
    const requestId = randomUUID();
    expect(await api('me-feedbackAnswer', input(), reader, requestId)).toEqual({ formId });
    // A replay gives the same answer and counts nothing twice.
    expect(await api('me-feedbackAnswer', input(), reader, requestId)).toEqual({ formId });
    expect((await mine()).forms.map((f) => [f.id, f.answered])).toEqual([[formId, true]]);

    const answers = await db.collection(`orgs/${org}/feedbackResponses`).get();
    expect(answers.size).toBe(1);
    expect(answers.docs[0].data()).toMatchObject({ formId, branchId: cen, source: 'MEMBER', answers: { q1: 4, q2: 'Reading', q3: 'More comics, please.' }, hasText: true });
    expect(JSON.stringify(answers.docs[0].data())).not.toContain(memberId);
    const r = await results(seniorC, formId);
    expect(r.branches[0].tally).toMatchObject({ responses: 1, ratings: { q1: { n: 1, sum: 4, c4: 1 } }, choices: { q2: { o1: 1 } }, texts: { q3: 1 } });
    // Only the day goes out with a comment, never the time.
    expect(r.comments).toEqual([{ branchId: cen, source: 'MEMBER', day: answers.docs[0].get('day'), texts: [{ key: 'q3', text: 'More comics, please.' }] }]);
    expect(answers.docs[0].get('day')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // That the member answered is kept apart, with no time to line it up with the answer.
    const answered = await db.collection(`orgs/${org}/feedbackAnswered`).get();
    expect(answered.docs.map((d) => d.data())).toEqual([{ orgId: org, formId, memberId, branchId: cen }]);
    // Nothing in the audit log says the member answered, or when: a line naming them at that moment would let anyone
    // who reads the log pick out their answer in the results.
    expect(await auditEntries(org, 'feedback.answer')).toEqual([]);
    const log = await db.collection(`orgs/${org}/auditLogs`).get();
    expect(log.docs.filter((d) => d.get('actorUid') === reader.uid)).toEqual([]);
  });

  it('a second answer is refused in plain words, also when two arrive at once', async () => {
    const outcomes = await Promise.allSettled([api('me-feedbackAnswer', input(), reader), api('me-feedbackAnswer', input({ answers: { q1: 2 } }), reader)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(((outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason as { details: { reason: string } }).details.reason).toBe('ALREADY_ANSWERED');
    const again = await refusal(api('me-feedbackAnswer', input(), reader));
    expect(again).toMatchObject({ reason: 'ALREADY_ANSWERED', message: 'You have already answered this form. Thank you for your answers.' });
    expect((await results(seniorC, formId)).branches[0].tally.responses).toBe(1);
  });

  it('refuses someone else’s membership, another home branch, a closed form and an answer that does not fit', async () => {
    expect(await failure(api('me-feedbackAnswer', input(), stranger))).toBe('FORBIDDEN');
    expect(await failure(api('me-feedback', { orgId: org, branchId: cen, memberId }, stranger, null))).toBe('FORBIDDEN');
    const elsewhere = await refusal(api('me-feedbackAnswer', input({ memberId: northMember }), reader));
    expect(elsewhere).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('Feedback goes to your home branch.') });
    // The North member's own branch has no such form.
    expect(await failure(api('me-feedbackAnswer', input({ memberId: northMember, branchId: nth }), reader))).toBe('NOT_FOUND');
    const unfit = await refusal(api('me-feedbackAnswer', input({ answers: { q1: 9 } }), reader));
    expect(unfit.issues?.map((i) => [i.path, i.message])).toEqual([['answers.q1', 'Choose from 1 to 5.']]);
    await close(seniorC, formId);
    expect(await refusal(api('me-feedbackAnswer', input(), reader))).toMatchObject({ reason: 'FORM_CLOSED', message: 'This form is closed and takes no more answers.' });
    expect((await api<{ forms: unknown[] }>('me-feedback', { orgId: org, branchId: cen, memberId }, reader, null)).forms).toEqual([]);
  });

  it('is refused where the module is off at the home branch', async () => {
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { feedback: 'OFF' } });
    expect(await failure(api('me-feedback', { orgId: org, branchId: cen, memberId }, reader, null))).toBe('MODULE_OFF');
    expect(await failure(api('me-feedbackAnswer', input(), reader))).toBe('MODULE_OFF');
  });
});

describe("the website's feedback page", () => {
  const IP = '203.0.113.9';
  const get = async (query: Record<string, string>) => {
    const { r, res } = reply();
    await handleFeedbackPublic({ method: 'GET', path: '/api/feedback', url: '/api/feedback', query, headers: {}, ip: IP } as never, res as never);
    return r;
  };
  const post = async (body: Record<string, unknown>, ip = IP) => {
    const { r, res } = reply();
    await handleFeedbackPublic({ method: 'POST', path: '/api/feedback', url: '/api/feedback', body, headers: { 'x-forwarded-for': ip }, ip } as never, res as never);
    return r;
  };
  let open: string, membersOnly: string;

  beforeEach(async () => {
    await awayFromTheHour();
    open = (await save(seniorC, { title: 'For everyone' })).formId;
    membersOnly = (await save(seniorC, { title: 'Members only', audience: 'MEMBERS' })).formId;
    await publish(seniorC, open);
    await publish(seniorC, membersOnly);
    await save(seniorC, { title: 'Still a draft' });
  });

  it('shows the library and the forms open to everyone at the branch', async () => {
    await db.doc(`orgs/${org}`).update({ branding: { shortName: 'Stories', color: '#1f6f8b' } });
    const r = await get({ o: org, b: cen });
    expect(r.code).toBe(200);
    expect(r.body).toMatchObject({ ok: true, org: { name: 'Stories Corporate' }, branch: { id: cen, name: 'Central' } });
    expect((r.body as { forms: { id: string; title: string }[] }).forms.map((f) => f.title)).toEqual(['For everyone']);
    expect(JSON.stringify(r.body)).not.toContain('tally');
    expect((await get({ o: org, b: nth })).body).toMatchObject({ ok: true, forms: [] });
    expect((await get({ o: org, b: 'nope' })).code).toBe(404);
    expect((await get({ o: org })).code).toBe(404);
  });

  it('keeps an answer, thanks a robot without keeping anything, and says what does not fit', async () => {
    expect(await post({ o: org, b: cen, f: open, answers: { q1: 5, q3: 'Lovely place' } })).toMatchObject({ code: 200, body: { ok: true } });
    expect(await post({ o: org, b: cen, f: open, answers: { q1: 1 }, website: 'http://spam.test' })).toMatchObject({ code: 200, body: { ok: true } });
    const bad = await post({ o: org, b: cen, f: open, answers: { q2: 'Swimming' } });
    expect(bad.code).toBe(400);
    expect((bad.body as { issues: { path: string }[] }).issues.map((i) => i.path)).toEqual(['answers.q1', 'answers.q2']);
    // A form for members only, a form for another branch and a draft are not on the page.
    expect((await post({ o: org, b: cen, f: membersOnly, answers: { q1: 4 } })).code).toBe(404);
    expect((await post({ o: org, b: nth, f: open, answers: { q1: 4 } })).code).toBe(404);
    const saved = await db.collection(`orgs/${org}/feedbackResponses`).get();
    expect(saved.docs.map((d) => [d.get('source'), d.get('answers')])).toEqual([['VISITOR', { q1: 5, q3: 'Lovely place' }]]);
    expect((await results(seniorC, open)).branches[0].tally.responses).toBe(1);
    // Nothing that identifies the visitor is kept, and visitors are not audited.
    expect(JSON.stringify(saved.docs[0].data())).not.toContain(IP);
    expect(await auditEntries(org, 'feedback.answer')).toEqual([]);
    await close(seniorC, open);
    expect(await post({ o: org, b: cen, f: open, answers: { q1: 4 } })).toMatchObject({
      code: 409,
      body: { ok: false, error: 'This form is closed and takes no more answers. Thank you all the same!' },
    });
  });

  it('limits answers per visitor and from everyone together, counting every try', async () => {
    const mine = `feedback-answer:visitor:${visitorKey({ headers: { 'x-forwarded-for': IP }, ip: IP } as never, 'feedback')}`;
    await post({ o: org, b: cen, f: open, answers: {} });
    expect(await tries(mine)).toBe(1);
    await useUp(mine, FEEDBACK_LIMITS.answerPerVisitor);
    const full = await post({ o: org, b: cen, f: open, answers: { q1: 4 } });
    expect(full).toMatchObject({ code: 429, body: { ok: false, error: expect.stringContaining('several answers from here') } });
    expect(await post({ o: org, b: cen, f: open, answers: { q1: 4 } }, '198.51.100.4')).toMatchObject({ code: 200 });
    await useUp(FEEDBACK_KEYS.answerAll, FEEDBACK_LIMITS.answerAll);
    expect(await post({ o: org, b: cen, f: open, answers: { q1: 4 } }, '198.51.100.5')).toMatchObject({ code: 429, body: { error: expect.stringContaining('a lot of answers') } });
    expect((await db.collection(`orgs/${org}/feedbackResponses`).get()).size).toBe(1);
  });

  it('is not there where the module is off, or for an organization that is not active', async () => {
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { feedback: 'OFF' } });
    expect((await get({ o: org, b: cen })).code).toBe(404);
    expect((await post({ o: org, b: cen, f: open, answers: { q1: 4 } })).code).toBe(404);
    expect((await db.collection(`orgs/${org}/feedbackResponses`).get()).size).toBe(0);
  });

  it('reaches the page through the website function', async () => {
    const { r, res } = reply();
    await (fns.sitePublic as unknown as (req: unknown, res: unknown) => Promise<void>)(
      { method: 'GET', path: '/api/feedback', url: `/api/feedback?o=${org}&b=${cen}`, query: { o: org, b: cen }, headers: {}, ip: IP },
      res,
    );
    expect(r).toMatchObject({ code: 200, body: { ok: true, branch: { id: cen } } });
  });
});

describe('results and their export', () => {
  it('sum the answers per branch the reader manages, and page through them for the export', async () => {
    const { formId } = await save(owner, { branchIds: [cen, nth] });
    await publish(owner, formId);
    const answer = async (b: string, q1: number, ip: string) => {
      const { r, res } = reply();
      await handleFeedbackPublic(
        { method: 'POST', path: '/api/feedback', body: { o: org, b, f: formId, answers: { q1, q3: `Note ${q1}` } }, headers: { 'x-forwarded-for': ip }, ip } as never,
        res as never,
      );
      expect(r.code).toBe(200);
    };
    await answer(cen, 5, '198.51.100.10');
    await answer(cen, 3, '198.51.100.11');
    await answer(nth, 1, '198.51.100.12');
    const all = await results(owner, formId);
    expect(all.branches.map((b) => [b.branchId, b.tally.responses, b.tally.ratings.q1.sum])).toEqual([
      [cen, 2, 8],
      [nth, 1, 1],
    ]);
    expect(all.comments).toHaveLength(3);
    const central = await results(seniorC, formId);
    expect(central.branches.map((b) => b.branchId)).toEqual([cen]);
    expect(central.comments.map((c) => c.texts[0].text).sort()).toEqual(['Note 3', 'Note 5']);
    expect(central.form.canEdit).toBe(false);
    type Page = { rows: { answers: Record<string, unknown> }[]; next: string | null };
    const page = await call<Page>(forms.responses, seniorC, { orgId: org, formId, branchId: cen }, null);
    expect(page.rows).toHaveLength(2);
    expect(page.next).toBeNull();
    expect(await failure(call(forms.responses, seniorC, { orgId: org, formId, branchId: nth }, null))).toBe('FORBIDDEN');
    expect(await failure(call(forms.responses, librarian, { orgId: org, formId, branchId: cen }, null))).toBe('FORBIDDEN');
  });

  it('keep every count when a later answer skips a kind of question', async () => {
    const optional = QUESTIONS.map((q) => ({ ...q, required: false }));
    const { formId } = await save(seniorC, { questions: optional });
    await publish(seniorC, formId);
    const answer = async (answers: Record<string, unknown>, ip: string) => {
      const { r, res } = reply();
      await handleFeedbackPublic({ method: 'POST', path: '/api/feedback', body: { o: org, b: cen, f: formId, answers }, headers: { 'x-forwarded-for': ip }, ip } as never, res as never);
      expect(r.code).toBe(200);
    };
    await answer({ q1: 4, q2: 'Reading', q3: 'A quiet corner, please.' }, '198.51.100.20');
    // Each of these leaves out one kind or two: none may undo what the first counted.
    await answer({ q1: 2 }, '198.51.100.21');
    await answer({ q2: 'Borrowing' }, '198.51.100.22');
    await answer({ q3: 'Longer hours.' }, '198.51.100.23');
    const [central] = (await results(seniorC, formId)).branches;
    expect(central.tally).toEqual({ responses: 4, ratings: { q1: { n: 2, sum: 6, c4: 1, c2: 1 } }, choices: { q2: { o1: 1, o0: 1 } }, texts: { q3: 2 } });
  });
});
