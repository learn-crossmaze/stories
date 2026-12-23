import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { filePath } from '../../src/core/files.js';
import { saveFile } from '../../src/core/storage.js';
import * as applications from '../../src/hiring/applications.js';
import * as interviews from '../../src/hiring/interviews.js';
import * as openings from '../../src/hiring/openings.js';
import { deliverEmail } from '../../src/messaging/email.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as invites from '../../src/organization/invites.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Hiring: openings, applications, interviews, offers and joining (docs/HIRING.md, docs/DECISIONS.md D66).

let sa: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northBm: TestUser, worker: TestUser, worker2: TestUser;
let org: string, central: string, north: string;

const PDF = Buffer.from('%PDF-1.4\n% a candidate CV\n').toString('base64');
const kinds = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).sort();
const application = async (id: string) => (await db.doc(`orgs/${org}/jobApplications/${id}`).get()).data()!;
const opening = async (id: string) => (await db.doc(`orgs/${org}/jobOpenings/${id}`).get()).data()!;

const addOpening = (by: TestUser, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ openingId: string }>(openings.saveOpening, by, { orgId: org, branchId: central, title: 'Children’s librarian', positions: 1, ...extra }, requestId);
const addApplication = (by: TestUser, openingId: string, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ applicationId: string; seenBefore: number }>(
    applications.addApplication,
    by,
    { orgId: org, openingId, name: 'Meera Iyer', phone: '+91 98765 43210', email: 'meera@example.test', ...extra },
    requestId,
  );
const move = (by: TestUser, applicationId: string, to: 'SHORTLISTED' | 'REJECTED', reason = '') => call(applications.move, by, { orgId: org, applicationId, to, reason });
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const book = (by: TestUser, applicationId: string, interviewerUids: string[], at = inHours(2)) =>
  call<{ interviewId: string }>(interviews.bookInterview, by, { orgId: org, applicationId, at, place: 'Central, first floor', interviewerUids });
const feedback = (by: TestUser, interviewId: string, rating = 4, requestId?: string) =>
  call<{ done: boolean }>(interviews.interviewFeedback, by, { orgId: org, interviewId, rating, notes: 'Knows children’s books well.' }, requestId);
/** Moves an interview's start into the past, as if its time had come. */
const started = (interviewId: string) => db.doc(`orgs/${org}/interviews/${interviewId}`).update({ at: Timestamp.fromMillis(Date.now() - 60_000) });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, lib, northBm, worker, worker2] = await Promise.all(['hr', 'bm', 'lib', 'northbm', 'worker', 'worker2'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [lib, ['LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [worker, ['EMPLOYEE'], [central]],
    [worker2, ['EMPLOYEE'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
});

describe('job openings', () => {
  it('are added and changed by those who manage hiring at the branch, audited and replayed', async () => {
    expect(await failure(addOpening(lib))).toBe('FORBIDDEN');
    expect(await failure(addOpening(northBm))).toBe('FORBIDDEN');
    expect(await failure(addOpening(bm, { positions: 0 }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    const { openingId } = await addOpening(bm, {}, requestId);
    expect(await addOpening(bm, {}, requestId)).toEqual({ openingId });
    expect((await db.collection(`orgs/${org}/jobOpenings`).get()).size).toBe(1);
    expect(await opening(openingId)).toMatchObject({ status: 'OPEN', branchId: central, positions: 1, filled: 0, applications: 0 });
    await expectDetailsApart(org, 'hiring.openingAdd', 'hiring.view');
    // Moving it to North needs the right there too.
    expect(await failure(addOpening(bm, { openingId, branchId: north }))).toBe('FORBIDDEN');
    await addOpening(hr, { openingId, branchId: central, positions: 2 });
    expect((await opening(openingId)).positions).toBe(2);
    // Before it has applications it may move; after, it stays at its branch with them.
    await addOpening(hr, { openingId, branchId: north });
    expect((await opening(openingId)).branchId).toBe(north);
    await addOpening(hr, { openingId, branchId: central });
    await addApplication(bm, openingId);
    expect(await failure(addOpening(hr, { openingId, branchId: north }))).toBe('INVALID_INPUT');
    expect((await opening(openingId)).branchId).toBe(central);
  });

  it('take applications only while open; a state they are in already is refused in plain words', async () => {
    const { openingId } = await addOpening(bm);
    await call(openings.setOpeningStatus, bm, { orgId: org, openingId, status: 'ON_HOLD', reason: 'Budget review' });
    expect(await failure(addApplication(bm, openingId))).toBe('OPENING_CLOSED');
    expect(await failure(call(openings.setOpeningStatus, bm, { orgId: org, openingId, status: 'ON_HOLD' }))).toBe('INVALID_TRANSITION');
    expect(await failure(call(openings.setOpeningStatus, northBm, { orgId: org, openingId, status: 'OPEN' }))).toBe('FORBIDDEN');
    await call(openings.setOpeningStatus, bm, { orgId: org, openingId, status: 'OPEN' });
    await addApplication(bm, openingId);
  });

  it('are switched off with the hiring module at their branch', async () => {
    const { openingId } = await addOpening(bm);
    const api = (action: string, data: Record<string, unknown>) => call(fns.api, bm, { action, orgId: org, requestId: randomUUID(), ...data }, null);
    await call(modules.set, sa, { orgId: org, branchId: central, states: { hiring: 'OFF' } });
    expect(await failure(api('hiring-addApplication', { openingId, name: 'Meera Iyer', phone: '+91 98765 43210', email: '' }))).toBe('MODULE_OFF');
    expect(await failure(api('hiring-saveOpening', { branchId: central, title: 'Desk assistant', positions: 1 }))).toBe('MODULE_OFF');
  });
});

describe('applications', () => {
  it('are added with a private CV, audited, replayed, and refused twice for one opening by phone or email', async () => {
    const { openingId } = await addOpening(bm);
    expect(await failure(addApplication(lib, openingId))).toBe('FORBIDDEN');
    expect(await failure(addApplication(northBm, openingId))).toBe('FORBIDDEN');
    expect(await failure(addApplication(bm, openingId, { phone: '', email: '' }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    const first = await addApplication(bm, openingId, { cv: { fileName: 'meera.pdf', content: PDF } }, requestId);
    expect(await addApplication(bm, openingId, { cv: { fileName: 'meera.pdf', content: PDF } }, requestId)).toEqual(first);
    expect(first.seenBefore).toBe(0);
    const a = await application(first.applicationId);
    expect(a).toMatchObject({ stage: 'NEW', branchId: central, source: 'STAFF', phoneKey: '9876543210', cv: { fileName: 'meera.pdf', contentType: 'application/pdf' } });
    expect(a.cv.path).toMatch(new RegExp(`^hiring/${org}/${first.applicationId}/`));
    expect((await opening(openingId)).applications).toBe(1);
    await expectDetailsApart(org, 'hiring.applicationAdd', 'hiring.view');

    // The same number written another way, or the same email in capitals: the same person.
    expect(await failure(addApplication(bm, openingId, { name: 'Meera', phone: '098765 43210', email: '' }))).toBe('DUPLICATE_APPLICATION');
    expect(await failure(addApplication(bm, openingId, { name: 'Meera', phone: '', email: 'MEERA@example.test' }))).toBe('DUPLICATE_APPLICATION');
    // Another opening takes them, and shows they applied before.
    const other = await addOpening(bm, { title: 'Desk assistant' });
    expect((await addApplication(bm, other.openingId)).seenBefore).toBe(1);
  });

  it('two people adding the same candidate at once make one application', async () => {
    const { openingId } = await addOpening(bm);
    const tries = await Promise.allSettled([addApplication(bm, openingId), addApplication(hr, openingId, { name: 'Meera I.' })]);
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((tries.find((t) => t.status === 'rejected') as PromiseRejectedResult).reason))).toBe('DUPLICATE_APPLICATION');
    expect((await db.collection(`orgs/${org}/jobApplications`).get()).size).toBe(1);
    expect((await opening(openingId)).applications).toBe(1);
  });

  it('CVs are read only by those who see hiring at the branch and by the interviewers', async () => {
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId, { cv: { fileName: 'meera.pdf', content: PDF } });
    expect(await call(applications.cv, hr, { orgId: org, applicationId }, null)).toEqual({ fileName: 'meera.pdf', contentType: 'application/pdf', content: PDF });
    for (const u of [lib, northBm, worker]) expect(await failure(call(applications.cv, u, { orgId: org, applicationId }, null))).toBe('FORBIDDEN');
    await move(bm, applicationId, 'SHORTLISTED');
    const { interviewId } = await book(bm, applicationId, [worker.uid]);
    expect((await call<{ content: string }>(applications.cv, worker, { orgId: org, applicationId }, null)).content).toBe(PDF);
    // The interview is cancelled: its interviewer no longer sees the candidate.
    await call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: 'Candidate unwell' });
    expect((await application(applicationId)).interviewerUids).toEqual([]);
    expect(await failure(call(applications.cv, worker, { orgId: org, applicationId }, null))).toBe('FORBIDDEN');
    // Booked again with two; one of them leaves the organization and loses it, the other keeps it.
    await book(bm, applicationId, [worker.uid, worker2.uid]);
    await db.doc(`users/${worker2.uid}/memberships/${org}`).update({ status: 'REVOKED' });
    expect(await failure(call(applications.cv, worker2, { orgId: org, applicationId }, null))).toBe('FORBIDDEN');
    expect((await call<{ content: string }>(applications.cv, worker, { orgId: org, applicationId }, null)).content).toBe(PDF);
  });

  it('move through the stages; rejecting needs a reason and cancels a booked interview, whose interviewers are told', async () => {
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId);
    expect(await failure(move(northBm, applicationId, 'SHORTLISTED'))).toBe('FORBIDDEN');
    await move(bm, applicationId, 'SHORTLISTED');
    expect(await failure(move(bm, applicationId, 'SHORTLISTED'))).toBe('INVALID_TRANSITION');
    const { interviewId } = await book(bm, applicationId, [worker.uid]);
    expect(await failure(move(bm, applicationId, 'REJECTED'))).toBe('INVALID_INPUT');
    await move(bm, applicationId, 'REJECTED', 'Took another job');
    expect(await application(applicationId)).toMatchObject({ stage: 'REJECTED', rejectReason: 'Took another job' });
    expect((await db.doc(`orgs/${org}/interviews/${interviewId}`).get()).get('status')).toBe('CANCELLED');
    expect(await kinds(worker)).toEqual(['interview.booked', 'interview.cancelled']);
    // The cancelled interview's interviewer no longer sees the application.
    expect((await application(applicationId)).interviewerUids).toEqual([]);
    expect((await application(applicationId)).history.map((h: { stage: string }) => h.stage)).toEqual(['NEW', 'SHORTLISTED', 'INTERVIEW_BOOKED', 'REJECTED']);
    await expectDetailsApart(org, 'hiring.move', 'hiring.view');
  });
});

describe('interviews', () => {
  async function shortlisted() {
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId);
    await move(bm, applicationId, 'SHORTLISTED');
    return { openingId, applicationId };
  }

  it('offer as interviewers the staff who work at the branch, to those who book interviews there', async () => {
    const list = (by: TestUser, branchId: string) => call<{ people: { uid: string; name: string }[] }>(interviews.interviewers, by, { orgId: org, branchId }, null);
    expect(await failure(list(lib, central))).toBe('FORBIDDEN');
    expect(await failure(list(northBm, central))).toBe('FORBIDDEN');
    expect(await failure(list(worker, central))).toBe('FORBIDDEN');
    const uids = (await list(bm, central)).people.map((p) => p.uid).sort();
    // Central's staff and HR (all branches); not North's manager.
    expect(uids).toEqual([hr.uid, bm.uid, lib.uid, worker.uid, worker2.uid].sort());
    expect((await list(northBm, north)).people.map((p) => p.uid).sort()).toEqual([hr.uid, northBm.uid].sort());
  });

  it('are booked with staff of the branch, who are told and see it', async () => {
    const { applicationId } = await shortlisted();
    expect(await failure(book(lib, applicationId, [worker.uid]))).toBe('FORBIDDEN');
    expect(await failure(book(northBm, applicationId, [worker.uid]))).toBe('FORBIDDEN');
    // North's manager doesn't work at Central.
    expect(await failure(book(bm, applicationId, [northBm.uid]))).toBe('INVALID_INPUT');
    expect(await failure(book(bm, applicationId, [worker.uid], inHours(-3)))).toBe('INVALID_INPUT');
    const { interviewId } = await book(bm, applicationId, [worker.uid, hr.uid]);
    expect(await application(applicationId)).toMatchObject({ stage: 'INTERVIEW_BOOKED', interviewId, interviewerUids: [worker.uid, hr.uid] });
    expect(await kinds(worker)).toEqual(['interview.booked']);
    expect(await kinds(hr)).toEqual(['interview.booked']);
    expect(await failure(book(bm, applicationId, [worker.uid]))).toBe('INVALID_TRANSITION');
    await expectDetailsApart(org, 'hiring.interviewBook', 'hiring.view');
  });

  // 2026-12-20: booking marks each interviewer's profile, so their menu offers My interviews without looking through
  // the interviews (docs/HIRING.md §1).
  it('mark their interviewers as interviewing in the organization, once each', async () => {
    const interviewsIn = async (u: TestUser) => (await db.doc(`users/${u.uid}`).get()).get('interviewsIn') as string[] | undefined;
    expect(await interviewsIn(worker)).toBeUndefined();
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId);
    await move(bm, applicationId, 'SHORTLISTED');
    const { interviewId } = await book(bm, applicationId, [worker.uid, worker2.uid]);
    expect(await interviewsIn(worker)).toEqual([org]);
    expect(await interviewsIn(worker2)).toEqual([org]);
    expect(await interviewsIn(lib)).toBeUndefined();
    await call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: 'Candidate unwell' });
    await book(bm, applicationId, [worker.uid]);
    expect(await interviewsIn(worker)).toEqual([org]);
  });

  // 2026-12-20: those booked before booking marked them are marked once by the maintenance job, so the release that
  // hides My interviews from everyone else doesn't hide it from them (docs/HIRING.md §1).
  it('of earlier interviews are marked once by the maintenance job; a cancelled interview marks no one', async () => {
    const interviewsIn = async (u: TestUser) => (await db.doc(`users/${u.uid}`).get()).get('interviewsIn') as string[] | undefined;
    const { openingId } = await addOpening(bm);
    const first = await addApplication(bm, openingId);
    const second = await addApplication(bm, openingId, { name: 'Ravi Kumar', phone: '+91 98765 43211', email: 'ravi@example.test' });
    await move(bm, first.applicationId, 'SHORTLISTED');
    await move(bm, second.applicationId, 'SHORTLISTED');
    await book(bm, first.applicationId, [worker.uid]);
    const { interviewId } = await book(bm, second.applicationId, [worker2.uid, lib.uid]);
    await call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: 'Candidate withdrew' });
    // As before the release: nobody's profile marked.
    await Promise.all([worker, worker2, lib].map((u) => db.doc(`users/${u.uid}`).update({ interviewsIn: FieldValue.delete() })));
    expect(await interviews.markInterviewers()).toBe(1);
    expect(await interviewsIn(worker)).toEqual([org]);
    expect(await interviewsIn(worker2)).toBeUndefined();
    expect(await interviewsIn(lib)).toBeUndefined();
    expect((await db.doc('platform/interviewersMarked').get()).get('marked')).toBe(1);
    // Done once: a later run reads nothing more.
    await db.doc(`users/${worker.uid}`).update({ interviewsIn: FieldValue.delete() });
    expect(await interviews.markInterviewers()).toBe(0);
    expect(await interviewsIn(worker)).toBeUndefined();
  });

  it('take feedback from each interviewer once it has started; the last one moves the application on', async () => {
    const { applicationId } = await shortlisted();
    const { interviewId } = await book(bm, applicationId, [worker.uid, worker2.uid]);
    expect(await failure(feedback(worker, interviewId))).toBe('INTERVIEW_AHEAD');
    await started(interviewId);
    // Someone who sees hiring here learns it isn't theirs; anyone else, that there's no such interview.
    expect(await failure(feedback(bm, interviewId))).toBe('NOT_INTERVIEWER');
    expect(await failure(feedback(lib, interviewId))).toBe('NOT_FOUND');
    expect(await failure(feedback(northBm, interviewId))).toBe('NOT_FOUND');
    const requestId = randomUUID();
    expect(await feedback(worker, interviewId, 5, requestId)).toMatchObject({ done: false });
    expect(await feedback(worker, interviewId, 5, requestId)).toMatchObject({ done: false });
    expect((await application(applicationId)).stage).toBe('INTERVIEW_BOOKED');
    // They may change theirs until the last is in.
    await feedback(worker, interviewId, 4);
    expect(await feedback(worker2, interviewId, 3)).toMatchObject({ done: true });
    expect(await application(applicationId)).toMatchObject({ stage: 'INTERVIEWED', lastRating: 3.5 });
    expect((await db.doc(`orgs/${org}/interviews/${interviewId}`).get()).get('status')).toBe('DONE');
    expect(await failure(feedback(worker, interviewId))).toBe('INVALID_STATE');
    await expectDetailsApart(org, 'hiring.interviewFeedback', 'hiring.view');
  });

  it('take no feedback from an interviewer who has left the organization', async () => {
    const { applicationId } = await shortlisted();
    const { interviewId } = await book(bm, applicationId, [worker.uid, worker2.uid]);
    await started(interviewId);
    await db.doc(`users/${worker2.uid}/memberships/${org}`).update({ status: 'REVOKED' });
    expect(await failure(feedback(worker2, interviewId))).toBe('FORBIDDEN');
    expect(await feedback(worker, interviewId)).toMatchObject({ done: false });
  });

  it('two interviewers giving the last feedback at once close it once', async () => {
    const { applicationId } = await shortlisted();
    const { interviewId } = await book(bm, applicationId, [worker.uid, worker2.uid]);
    await started(interviewId);
    const both = await Promise.all([feedback(worker, interviewId, 4), feedback(worker2, interviewId, 2)]);
    expect(both.filter((r) => r.done)).toHaveLength(1);
    expect(await application(applicationId)).toMatchObject({ stage: 'INTERVIEWED', lastRating: 3 });
    expect((await application(applicationId)).history.filter((h: { stage: string }) => h.stage === 'INTERVIEWED')).toHaveLength(1);
  });

  it('are cancelled with a reason: the application is shortlisted again and the interviewers are told', async () => {
    const { applicationId } = await shortlisted();
    const { interviewId } = await book(bm, applicationId, [worker.uid]);
    expect(await failure(call(interviews.cancelInterview, northBm, { orgId: org, interviewId, reason: 'Clash' }))).toBe('FORBIDDEN');
    expect(await failure(call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: '' }))).toBe('INVALID_INPUT');
    await call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: 'Candidate unwell' });
    expect((await application(applicationId)).stage).toBe('SHORTLISTED');
    expect(await kinds(worker)).toEqual(['interview.booked', 'interview.cancelled']);
    expect(await failure(call(interviews.cancelInterview, bm, { orgId: org, interviewId, reason: 'Again' }))).toBe('INVALID_TRANSITION');
    // Booked again.
    await book(bm, applicationId, [worker.uid]);
  });
});

describe('offer and joining', () => {
  async function interviewed(positions = 1) {
    const { openingId } = await addOpening(bm, { positions });
    const { applicationId } = await addApplication(bm, openingId);
    await move(bm, applicationId, 'SHORTLISTED');
    return { openingId, applicationId };
  }

  it('Make offer adds the candidate to People as a draft at the opening’s branch', async () => {
    const { applicationId } = await interviewed();
    expect(await failure(call(applications.makeOffer, northBm, { orgId: org, applicationId }))).toBe('FORBIDDEN');
    expect(await failure(call(applications.makeOffer, lib, { orgId: org, applicationId }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const made = await call<{ employeeId: string }>(applications.makeOffer, bm, { orgId: org, applicationId, joiningDate: '2027-01-04' }, requestId);
    expect(await call(applications.makeOffer, bm, { orgId: org, applicationId, joiningDate: '2027-01-04' }, requestId)).toEqual(made);
    expect((await db.doc(`orgs/${org}/employees/${made.employeeId}`).get()).data()).toMatchObject({ status: 'DRAFT', branchId: central, fullName: 'Meera Iyer', source: 'HIRING' });
    expect(await application(applicationId)).toMatchObject({ stage: 'OFFERED', employeeId: made.employeeId });
    expect(await failure(call(applications.makeOffer, bm, { orgId: org, applicationId }))).toBe('INVALID_TRANSITION');
    await expectDetailsApart(org, 'hiring.offer', 'hiring.view');
  });

  it('Joined starts onboarding and fills the place (closing the opening); it needs the lifecycle right across the organization', async () => {
    const { openingId, applicationId } = await interviewed();
    const { employeeId } = await call<{ employeeId: string }>(applications.makeOffer, bm, { orgId: org, applicationId });
    // The branch's manager may make offers but not start someone's employment.
    expect(await failure(call(applications.joined, bm, { orgId: org, applicationId, joiningDate: '2027-01-04' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await call(applications.joined, hr, { orgId: org, applicationId, joiningDate: '2027-01-04' }, requestId);
    expect(await call(applications.joined, hr, { orgId: org, applicationId, joiningDate: '2027-01-04' }, requestId)).toEqual(r);
    // Like every email, the joining email is off until the organization switches it on: the console says so.
    expect(r).toMatchObject({ employeeId, openingClosed: true, welcomeEmail: 'OFF' });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).data()).toMatchObject({ status: 'ONBOARDING', joiningDate: '2027-01-04' });
    expect(await opening(openingId)).toMatchObject({ status: 'CLOSED', filled: 1 });
    expect((await application(applicationId)).stage).toBe('JOINED');
    expect(await failure(call(applications.joined, hr, { orgId: org, applicationId, joiningDate: '2027-01-04' }))).toBe('INVALID_TRANSITION');
    // A closed opening with every place filled opens again only with more places.
    expect(await failure(call(openings.setOpeningStatus, bm, { orgId: org, openingId, status: 'OPEN' }))).toBe('INVALID_STATE');
    await expectDetailsApart(org, 'hiring.joined', 'hiring.view');
  });
});

// 2026-12-20: Joined with the roles HR chose invites the person in the same change (docs/HIRING.md §4, D85).
describe('joining with an invitation', () => {
  const MEERA = 'meera@example.test';
  async function offered(over: Record<string, unknown> = {}) {
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId, over);
    await move(bm, applicationId, 'SHORTLISTED');
    const { employeeId } = await call<{ employeeId: string }>(applications.makeOffer, bm, { orgId: org, applicationId });
    return { openingId, applicationId, employeeId };
  }
  type Joined = { employeeId: string; welcomeEmail: string; invited: { inviteId: string; linkNo: number } | null };
  // HR gives the Employee role (docs/RBAC.md, grantable).
  const access = { roles: ['EMPLOYEE'], customRoles: [], branchIds: [] as string[] };
  const joined = (by: TestUser, applicationId: string, extra: Record<string, unknown> = {}, requestId?: string) =>
    call<Joined>(applications.joined, by, { orgId: org, applicationId, joiningDate: '2027-01-04', access: { ...access, branchIds: [central] }, ...extra }, requestId);
  async function emailOn() {
    await call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
    await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'ON' } });
    await call(notifications.set, sa, { orgId: org, branchId: null, events: { joining_welcome: { email: true } } });
    forgetModules();
    clearNotifySettingsCache();
  }
  beforeEach(() => {
    logOnlyEmail.reset();
    forgetModules();
    clearNotifySettingsCache();
  });

  it('refuses in plain words while the joining email can\u2019t go, and changes nothing', async () => {
    const { openingId, applicationId, employeeId } = await offered();
    const refused = joined(hr, applicationId);
    expect(await failure(refused)).toBe('INVITE_EMAIL_OFF');
    expect((await application(applicationId)).stage).toBe('OFFERED');
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('status')).toBe('DRAFT');
    expect((await opening(openingId)).filled).toBe(0);
    expect((await db.collection('invites').get()).size).toBe(0);
    // Marked joined without it, as before.
    expect(await joined(hr, applicationId, { access: null })).toMatchObject({ invited: null, welcomeEmail: 'OFF' });
  });

  it('sends the invitation in the joining email; accepting links the sign-in to the same employee record', async () => {
    await emailOn();
    const { applicationId, employeeId } = await offered();
    // Giving roles is for those who give roles: the branch's manager may not mark joined at all, a librarian neither.
    expect(await failure(joined(bm, applicationId))).toBe('FORBIDDEN');
    expect(await failure(joined(lib, applicationId))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await joined(hr, applicationId, {}, requestId);
    expect(await joined(hr, applicationId, {}, requestId)).toEqual(r);
    expect(r).toMatchObject({ employeeId, welcomeEmail: 'SENDING', invited: { inviteId: expect.any(String), linkNo: 1 } });
    const invite = (await db.doc(`invites/${r.invited!.inviteId}`).get()).data()!;
    expect(invite).toMatchObject({
      kind: 'STAFF',
      status: 'PENDING',
      email: MEERA,
      roles: ['EMPLOYEE'],
      branchIds: [central],
      source: 'HIRING',
      employeeId,
      applicationId,
      sentLinkNo: 1,
      sentWith: 'joining_welcome',
    });
    // One email: the joining email, carrying the invitation's link (no invitation email of its own). It is sent
    // from Invite, not queued, so the link is kept nowhere (only its digest, on the invitation).
    expect(logOnlyEmail.sent.filter((m) => m.to === MEERA)).toHaveLength(1);
    const sent = logOnlyEmail.sent.find((m) => m.to === MEERA)!;
    expect(sent.subject).toBe('Welcome to Stories Corporate: your joining details');
    expect((await db.collection(`orgs/${org}/emailOutbox`).get()).size).toBe(0);
    const text = sent.text;
    expect(text).toContain('This link is your invitation: accepting it links your sign-in to your employee record.');
    const url = new URL(/https:\/\/\S+\/invite\?\S+/.exec(text)![0]);
    expect(url.searchParams.get('i')).toBe(r.invited!.inviteId);
    expect((await auditEntries(org, 'invite.create'))[0].after).toMatchObject({ email: MEERA, source: 'HIRING', employeeId });
    expect((await auditEntries(org, 'hiring.joined'))[0].after).toMatchObject({ inviteId: r.invited!.inviteId });

    const meera = await createUser(MEERA);
    await call(invites.accept, meera, { inviteId: url.searchParams.get('i')!, token: url.searchParams.get('t')! });
    expect((await db.doc(`users/${meera.uid}/memberships/${org}`).get()).data()).toMatchObject({ status: 'ACTIVE', roles: ['EMPLOYEE'], branchIds: [central] });
    // One person, one record: the employee made by the offer is theirs now; no second record.
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('uid')).toBe(meera.uid);
    expect((await db.collection(`orgs/${org}/employees`).where('email', '==', MEERA).get()).size).toBe(1);
  });

  // 2026-12-20: without the invitation nothing links their sign-in until HR gives access, and the email says so.
  it('without access, emails where to sign up and that HR links the sign-in afterwards', async () => {
    await emailOn();
    const { applicationId } = await offered();
    expect(await joined(hr, applicationId, { access: null })).toMatchObject({ invited: null, welcomeEmail: 'SENDING' });
    expect((await db.collection('invites').get()).size).toBe(0);
    await deliverEmail(org, `joining_${applicationId}`);
    const sent = logOnlyEmail.sent.filter((m) => m.to === MEERA);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('/me/complete-profile');
    expect(sent[0].text).toContain('If you have no StoryMaze sign-in yet, sign up there first. Once you have signed up, HR links your sign-in to your employee record.');
    expect(sent[0].text).not.toContain('invitation');
  });

  it('refuses someone who is staff already, or has an invitation waiting, and needs their email', async () => {
    await emailOn();
    // Someone with a sign-in who works here already (given roles since the offer): changed under Staff instead.
    const zara = await createUser('zara@stories.test');
    const staffAlready = await offered({ email: zara.email, phone: '+91 98765 00001', name: 'Zara Khan' });
    await db.doc(`users/${zara.uid}/memberships/${org}`).set({ orgId: org, roles: ['LIBRARIAN'], customRoles: [], branchIds: [central], status: 'ACTIVE' });
    expect(await failure(joined(hr, staffAlready.applicationId))).toBe('ALREADY_STAFF');
    await call(invites.create, hr, { orgId: org, name: 'Meera Iyer', email: MEERA, roles: ['EMPLOYEE'], branchIds: [central] });
    const waiting = await offered({ phone: '+91 98765 00002' });
    expect(await failure(joined(hr, waiting.applicationId))).toBe('INVITE_PENDING');
    const noEmail = await offered({ email: '', phone: '+91 98765 00003', name: 'Kiran Das' });
    expect(await failure(joined(hr, noEmail.applicationId))).toBe('INVALID_INPUT');
    expect((await application(noEmail.applicationId)).stage).toBe('OFFERED');
  });
});

// 2026-12-20: the places of an opening are counted in the joining's transaction (docs/HIRING.md §4).
describe('the places of an opening', () => {
  it('two candidates marked joined at once for the last place: one takes it, the other is told in plain words', async () => {
    const { openingId } = await addOpening(bm, { positions: 2 });
    const offers: { applicationId: string }[] = [];
    for (const [name, phone, email] of [
      ['Asha Rao', '+91 98765 10001', 'asha@example.test'],
      ['Bela Shah', '+91 98765 10002', 'bela@example.test'],
      ['Kiran Das', '+91 98765 10003', 'kiran@example.test'],
    ]) {
      const { applicationId } = await addApplication(bm, openingId, { name, phone, email });
      await move(bm, applicationId, 'SHORTLISTED');
      await call(applications.makeOffer, bm, { orgId: org, applicationId });
      offers.push({ applicationId });
    }
    await call(applications.joined, hr, { orgId: org, applicationId: offers[0].applicationId, joiningDate: '2027-01-04' });
    const both = await Promise.allSettled(offers.slice(1).map((o) => call(applications.joined, hr, { orgId: org, applicationId: o.applicationId, joiningDate: '2027-01-04' })));
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r): r is PromiseRejectedResult => r.status === 'rejected')!;
    expect((refused.reason as { details?: { reason?: string } }).details?.reason).toBe('OPENING_FULL');
    expect(await opening(openingId)).toMatchObject({ filled: 2, positions: 2, status: 'CLOSED' });
    expect((await Promise.all(offers.map((o) => application(o.applicationId)))).filter((a) => a.stage === 'JOINED')).toHaveLength(2);
  });
});

// 2026-12-20: rejected after Make offer, the offer's draft employee record goes with it while nothing else hangs off
// it (docs/HIRING.md §4).
describe('rejected after the offer', () => {
  async function offered(phone: string) {
    const { openingId } = await addOpening(bm);
    const { applicationId } = await addApplication(bm, openingId, { phone, email: '' });
    await move(bm, applicationId, 'SHORTLISTED');
    const { employeeId } = await call<{ employeeId: string }>(applications.makeOffer, bm, { orgId: org, applicationId });
    return { applicationId, employeeId };
  }
  type Moved = { draft: { removed: boolean; keep?: string | null } | null };

  it('removes the draft employee record in the same change, audited, replayed', async () => {
    const { applicationId, employeeId } = await offered('+91 98765 20001');
    expect(await failure(move(northBm, applicationId, 'REJECTED', 'Took another job'))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await call<Moved>(applications.move, bm, { orgId: org, applicationId, to: 'REJECTED', reason: 'Took another job' }, requestId);
    expect(await call(applications.move, bm, { orgId: org, applicationId, to: 'REJECTED', reason: 'Took another job' }, requestId)).toEqual(r);
    expect(r.draft).toMatchObject({ removed: true });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).exists).toBe(false);
    expect(await application(applicationId)).toMatchObject({ stage: 'REJECTED', employeeId: null });
    const [entry] = await auditEntries(org, 'employee.delete');
    expect(entry).toMatchObject({ entityId: employeeId, reason: 'Candidate rejected after the offer: Took another job' });
    expect((await auditEntries(org, 'hiring.move')).find((e) => e.after?.stage === 'REJECTED')!.after).toMatchObject({ draftRemoved: employeeId });
  });

  it('keeps the record when something else hangs off it, and says so in plain words', async () => {
    const { applicationId, employeeId } = await offered('+91 98765 20002');
    await db.doc(`orgs/${org}/employees/${employeeId}/documents/doc_pan`).set({ typeId: 'pan', status: 'PENDING' });
    const r = await call<Moved>(applications.move, hr, { orgId: org, applicationId, to: 'REJECTED', reason: 'Took another job' });
    expect(r.draft).toEqual({ removed: false, keep: expect.stringMatching(/documents were added to it.*added by mistake/) });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('status')).toBe('DRAFT');
    expect(await application(applicationId)).toMatchObject({ stage: 'REJECTED', employeeId });
    expect(await auditEntries(org, 'employee.delete')).toEqual([]);
  });

  // Review 2026-12-20: what passes in a few minutes refuses the rejection, to be tried again, rather than keeping the
  // record for a Super Admin to delete.
  it('is refused, changing nothing, while attendance at the branch is being finalized; tried again, the draft goes', async () => {
    const { applicationId, employeeId } = await offered('+91 98765 20004');
    const lock = db.doc(`orgs/${org}/attendanceLocks/2026-11_${central}`);
    await lock.set({ orgId: org, month: '2026-11', branchId: central, status: 'FINALIZING', finalizeId: 'f1', finalizingAt: Timestamp.now() });
    const reject = () => call<Moved>(applications.move, hr, { orgId: org, applicationId, to: 'REJECTED', reason: 'Took another job' });
    const refused = await reject().then(
      () => null,
      (e: { details?: { reason?: string }; message: string }) => e,
    );
    expect(refused?.details?.reason).toBe('RECORD_IN_USE');
    expect(refused?.message).toMatch(/nothing was changed.*being finalized right now\. Try again in a few minutes\./);
    expect(await application(applicationId)).toMatchObject({ stage: 'OFFERED', employeeId });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).exists).toBe(true);
    await lock.update({ status: 'FINALIZED' });
    expect((await reject()).draft).toMatchObject({ removed: true });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}`).get()).exists).toBe(false);
  });

  it('leaves an employee who has started onboarding alone (only an offered application can be rejected that way)', async () => {
    const { applicationId } = await offered('+91 98765 20003');
    await call(applications.joined, hr, { orgId: org, applicationId, joiningDate: '2027-01-04' });
    expect(await failure(move(hr, applicationId, 'REJECTED', 'Changed their mind'))).toBe('INVALID_TRANSITION');
  });
});

describe("the website's job applications", () => {
  async function submission(id: string, over: Record<string, unknown> = {}) {
    const path = filePath('cv', { submissionId: id, file: 'resume.pdf' });
    await saveFile(path, Buffer.from(PDF, 'base64'), { contentType: 'application/pdf' });
    await db.doc(`siteSubmissions/${id}`).set({
      form: 'JOB',
      name: 'Ravi Kumar',
      phone: '98765 11111',
      email: 'ravi@example.test',
      message: 'I love books.',
      experience: 'Two years at a school library',
      branchId: null,
      branchName: null,
      orgId: null,
      jobId: null,
      jobTitle: 'Librarian',
      resume: { path, name: 'ravi.pdf', type: 'application/pdf' },
      handled: false,
      createdAt: Timestamp.now(),
      ...over,
    });
  }

  it('are listed for those who manage hiring at the branch they were sent to, and taken in once, with a copy of the CV', async () => {
    const { openingId } = await addOpening(bm);
    await submission('web_job', { orgId: org, branchId: central, branchName: 'Central' });
    await submission('web_north', { orgId: org, branchId: north, branchName: 'North', phone: '98765 22222', email: 'asha@example.test', name: 'Asha Rao' });
    await submission('web_ho', { phone: '98765 33333', email: 'kiran@example.test', name: 'Kiran Das' });
    expect(await failure(call(applications.websiteInbox, lib, { orgId: org }, null))).toBe('FORBIDDEN');
    type Inbox = { rows: { id: string; hasCv: boolean; openings: { id: string }[] }[] };
    const inbox = (by: TestUser) => call<Inbox>(applications.websiteInbox, by, { orgId: org }, null);
    // Central's manager sees Central's only; North's, North's only; HR (every branch) all three, with only the
    // openings at the branch each was sent to.
    expect((await inbox(bm)).rows).toMatchObject([{ id: 'web_job', hasCv: true, openings: [{ id: openingId }] }]);
    expect((await inbox(northBm)).rows.map((r) => r.id)).toEqual(['web_north']);
    const all = (await inbox(hr)).rows;
    expect(all.map((r) => r.id).sort()).toEqual(['web_ho', 'web_job', 'web_north']);
    expect(all.find((r) => r.id === 'web_north')!.openings).toEqual([]);
    expect(all.find((r) => r.id === 'web_ho')!.openings.map((o) => o.id)).toEqual([openingId]);

    expect(await failure(call(applications.fromWebsite, northBm, { orgId: org, openingId, submissionId: 'web_job' }))).toBe('FORBIDDEN');
    // Another branch's applicant goes into no opening here, nor does head office's by one branch's manager.
    expect(await failure(call(applications.fromWebsite, hr, { orgId: org, openingId, submissionId: 'web_north' }))).toBe('OTHER_BRANCH');
    expect(await failure(call(applications.fromWebsite, bm, { orgId: org, openingId, submissionId: 'web_ho' }))).toBe('FORBIDDEN');
    expect((await db.collection(`orgs/${org}/jobApplications`).get()).size).toBe(0);
    expect((await db.doc('siteSubmissions/web_north').get()).get('handled')).toBe(false);

    const made = await call<{ applicationId: string }>(applications.fromWebsite, bm, { orgId: org, openingId, submissionId: 'web_job' });
    const a = await application(made.applicationId);
    expect(a).toMatchObject({ source: 'WEBSITE', submissionId: 'web_job', name: 'Ravi Kumar', cv: { fileName: 'ravi.pdf' } });
    expect(a.cv.path).toMatch(new RegExp(`^hiring/${org}/${made.applicationId}/`));
    expect((await db.doc('siteSubmissions/web_job').get()).data()).toMatchObject({ handled: true, hiringApplicationId: made.applicationId });
    expect(await failure(call(applications.fromWebsite, bm, { orgId: org, openingId, submissionId: 'web_job' }))).toBe('ALREADY_TAKEN_IN');
    expect((await inbox(bm)).rows).toEqual([]);
    expect((await call<{ content: string }>(applications.cv, bm, { orgId: org, applicationId: made.applicationId }, null)).content).toBe(PDF);
    // Head office's, by HR, into a branch's opening.
    await call(applications.fromWebsite, hr, { orgId: org, openingId, submissionId: 'web_ho' });
    expect((await inbox(hr)).rows.map((r) => r.id)).toEqual(['web_north']);
  });

  it("are not another organization's, nor a membership enquiry", async () => {
    const { openingId } = await addOpening(bm);
    await submission('web_other', { orgId: 'org_someone_else' });
    await submission('web_member', { form: 'MEMBERSHIP' });
    for (const submissionId of ['web_other', 'web_member']) {
      expect(await failure(call(applications.fromWebsite, bm, { orgId: org, openingId, submissionId }))).toBe('NOT_FOUND');
    }
    expect((await db.collection(`orgs/${org}/jobApplications`).get()).size).toBe(0);
  });
});
