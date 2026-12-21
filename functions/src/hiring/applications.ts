// Applications for an opening (docs/HIRING.md §2–4): added by staff or taken in from the website's job form, with the
// CV kept private next to the application; moved through the stages to an offer letter and joining.
import { randomUUID } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { z } from 'zod';

import { discardFile, placeIsFree, readStored, readUpload, savedAs, storedFile, upload } from '../cashbook/files.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { queueEventsNow } from '../core/channels.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { LINKS, type Notice, notifyNew } from '../core/notify.js';
import { channelWanted } from '../core/notifySettings.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { db } from '../core/firebase.js';
import { id, name } from '../core/schemas.js';
import { bucket, saveFile } from '../core/storage.js';
import { dateKeyIST } from '../core/time.js';
import { removeRecordFiles } from '../core/recordDelete.js';
import { planDraftRemoval } from '../hr/delete.js';
import { addDraftEmployee } from '../hr/employees.js';
import { checklistTemplate, EMPLOYMENT_TYPES, employeeFacts, employeeRef, profileRef, startChecklist } from '../hr/model.js';
import { date, optionalEmail, phone } from '../hr/common.js';
import { planJoiningInvite, sendJoiningInvite } from '../organization/invites.js';
import { rolesInput } from '../organization/staff.js';
import { employeeMachine } from '../machines/hr.js';
import { type ApplicationStage, interviewMachine, jobApplicationMachine, jobOpeningMachine } from '../machines/hiring.js';
import {
  applicationKeyRef,
  applicationKeys,
  applicationsCol,
  canAt,
  historyEntry,
  interviewerHere,
  interviewersLeft,
  interviewsCol,
  loadApplication,
  loadOpening,
  openingsCol,
  pushHistory,
  requireAt,
  type StoredCv,
} from './model.js';

const audit = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Earlier applications by the same phone or email (any opening of the organization), shown on the new one. */
async function seenBefore(tx: Transaction, orgId: string, keys: ReturnType<typeof applicationKeys>) {
  const [byPhone, byEmail] = await Promise.all([
    keys.phoneKey ? tx.get(applicationsCol(orgId).where('phoneKey', '==', keys.phoneKey).limit(5)) : null,
    keys.emailKey ? tx.get(applicationsCol(orgId).where('emailKey', '==', keys.emailKey).limit(5)) : null,
  ]);
  const seen = new Map<string, { applicationId: string; openingTitle: string; stage: string }>();
  for (const d of [...(byPhone?.docs ?? []), ...(byEmail?.docs ?? [])]) {
    seen.set(d.id, { applicationId: d.id, openingTitle: d.get('openingTitle') as string, stage: d.get('stage') as string });
  }
  return [...seen.values()];
}

interface NewApplication {
  name: string;
  phone: string;
  email: string;
  note: string;
  source: 'STAFF' | 'WEBSITE';
  submissionId: string | null;
  cv: StoredCv | null;
}

/**
 * Adds an application to an open opening (reads, then writes): refused when the same phone or email applied for it
 * already (one key document per opening and phone, and per opening and email, created here).
 */
async function writeApplication(tx: Transaction, actor: Actor, requestId: string, opening: DocumentSnapshot, applicationId: string, a: NewApplication) {
  const orgId = opening.get('orgId') as string;
  if (opening.get('status') !== 'OPEN') throw errors.conflict('OPENING_CLOSED', `The opening ${opening.get('title')} is not taking applications.`);
  const keys = applicationKeys(opening.id, a.phone, a.email);
  if (!keys.phone && !keys.email) throw errors.invalid('Enter a phone number or an email address.', 'phone');
  const [byPhone, byEmail, before] = await Promise.all([
    keys.phone ? tx.get(applicationKeyRef(orgId, keys.phone)) : null,
    keys.email ? tx.get(applicationKeyRef(orgId, keys.email)) : null,
    seenBefore(tx, orgId, keys),
  ]);
  const dup = byPhone?.exists ? { snap: byPhone, field: 'phone' } : byEmail?.exists ? { snap: byEmail, field: 'email' } : null;
  if (dup) {
    throw errors.conflict('DUPLICATE_APPLICATION', `Someone with this ${dup.field === 'phone' ? 'phone number' : 'email'} has applied for ${opening.get('title')} already.`, dup.field);
  }
  const ref = applicationsCol(orgId).doc(applicationId);
  const record = {
    orgId,
    branchId: opening.get('branchId') as string,
    openingId: opening.id,
    openingTitle: opening.get('title') as string,
    name: a.name,
    nameLower: a.name.toLowerCase(),
    phone: a.phone,
    phoneKey: keys.phoneKey,
    email: a.email || null,
    emailKey: keys.emailKey,
    note: a.note,
    source: a.source,
    submissionId: a.submissionId,
    cv: a.cv,
    seenBefore: before,
    stage: jobApplicationMachine.start('NEW'),
    rejectReason: null,
    interviewId: null,
    interviewerUids: [] as string[],
    employeeId: null,
    history: [historyEntry(actor, 'NEW', a.source === 'WEBSITE' ? 'From the website' : null)],
  };
  tx.create(ref, { ...record, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  for (const k of [keys.phone, keys.email]) if (k) tx.create(applicationKeyRef(orgId, k), { applicationId, openingId: opening.id, createdAt: FieldValue.serverTimestamp() });
  tx.update(opening.ref, { applications: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), orgId, {
    action: 'hiring.applicationAdd',
    entityType: 'jobApplication',
    entityId: applicationId,
    branchId: record.branchId,
    after: { openingId: opening.id, name: a.name, source: a.source, cv: a.cv?.fileName ?? null, seenBefore: before.length },
  });
  return { applicationId, seenBefore: before.length };
}

/** Saves an uploaded CV where its application keeps it (before the transaction). */
async function saveCv(orgId: string, applicationId: string, file: z.infer<typeof upload>): Promise<StoredCv> {
  const read = readUpload(file);
  const path = filePath('applicationCv', { orgId, applicationId, file: `cv-${randomUUID()}.${read.ext}` });
  await placeIsFree(path);
  const saved = await saveFile(path, read.bytes, savedAs(read));
  return storedFile(saved, file, read);
}

type Staged = { applicationId: string; cv: StoredCv | null };
type Added = Awaited<ReturnType<typeof writeApplication>>;

const addSchema = z.strictObject({ orgId: id, openingId: id, name, phone, email: optionalEmail, note: z.string().trim().max(2000).default(''), cv: upload.nullable().default(null) });

/** Adds a candidate by hand, with their CV if they gave one. */
export const addApplication = command<typeof addSchema, Added, Staged>(
  'hiring-addApplication',
  addSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const opening = await loadOpening(tx, input.orgId, input.openingId);
    await requireAt(actor, 'hiring.manage', input.orgId, opening.get('branchId') as string, tx);
    return writeApplication(tx, actor, requestId, opening, prepared!.applicationId, {
      name: input.name,
      phone: input.phone,
      email: input.email,
      note: input.note,
      source: 'STAFF',
      submissionId: null,
      cv: prepared!.cv,
    });
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      const opening = await openingsCol(input.orgId).doc(input.openingId).get();
      if (!opening.exists) throw errors.notFound('Job opening');
      await requireAt(actor, 'hiring.manage', input.orgId, opening.get('branchId') as string);
      const applicationId = applicationsCol(input.orgId).doc().id;
      return { applicationId, cv: input.cv ? await saveCv(input.orgId, applicationId, input.cv) : null };
    },
    discard: (p) => discardFile(p.cv),
  },
);

/** Whether this organization takes in the website's job applications: its own branch's, or (head office) all. */
async function takesWebsiteJobs(orgId: string, submissionOrgId: string | null): Promise<boolean> {
  if (submissionOrgId) return submissionOrgId === orgId;
  const org = await db.doc(`orgs/${orgId}`).get();
  return org.get('type') === 'CORPORATE';
}

/** The branch a website application was sent to (null: none chosen, which only those for every branch take in). */
const submissionBranch = (s: DocumentSnapshot) => (s.get('branchId') as string | null | undefined) || null;

/**
 * Refuses a website application the caller may not take into this opening: one sent to a branch goes only into an
 * opening at that branch, and only by someone who manages hiring there; one sent to no branch needs every branch.
 */
async function requireSubmissionAt(actor: Actor, orgId: string, submission: DocumentSnapshot, opening: DocumentSnapshot, tx?: Transaction) {
  const branchId = submissionBranch(submission);
  if (branchId && branchId !== opening.get('branchId')) {
    throw errors.conflict('OTHER_BRANCH', `This application was sent to another branch. Add it to an opening at that branch.`, 'openingId');
  }
  await requireAt(actor, 'hiring.manage', orgId, branchId, tx);
}

/** Takes in an application from the website's job form (Website → Submissions), copying the CV to the application. */
const fromWebsiteSchema = z.strictObject({ orgId: id, openingId: id, submissionId: id });

export const fromWebsite = command<typeof fromWebsiteSchema, Added, Staged>(
  'hiring-fromWebsite',
  fromWebsiteSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const [opening, submission] = await Promise.all([loadOpening(tx, input.orgId, input.openingId), tx.get(db.doc(`siteSubmissions/${input.submissionId}`))]);
    await requireAt(actor, 'hiring.manage', input.orgId, opening.get('branchId') as string, tx);
    if (!submission.exists || submission.get('form') !== 'JOB' || !(await takesWebsiteJobs(input.orgId, (submission.get('orgId') as string | null) ?? null))) {
      throw errors.notFound('Website application');
    }
    await requireSubmissionAt(actor, input.orgId, submission, opening, tx);
    if (submission.get('hiringApplicationId')) throw errors.conflict('ALREADY_TAKEN_IN', 'This website application has been added to Hiring already.');
    const r = await writeApplication(tx, actor, requestId, opening, prepared!.applicationId, {
      name: String(submission.get('name') ?? '').slice(0, 120) || 'Applicant',
      phone: String(submission.get('phone') ?? ''),
      email: String(submission.get('email') ?? '').toLowerCase(),
      note: [submission.get('experience'), submission.get('message')].filter(Boolean).join('\n\n').slice(0, 2000),
      source: 'WEBSITE',
      submissionId: submission.id,
      cv: prepared!.cv,
    });
    tx.update(submission.ref, {
      handled: true,
      handledBy: { uid: actor.uid, name: actor.profile?.displayName || actor.email || 'Staff' },
      handledAt: FieldValue.serverTimestamp(),
      hiringApplicationId: r.applicationId,
      hiringOrgId: input.orgId,
    });
    return r;
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      const [opening, submission] = await Promise.all([openingsCol(input.orgId).doc(input.openingId).get(), db.doc(`siteSubmissions/${input.submissionId}`).get()]);
      if (!opening.exists) throw errors.notFound('Job opening');
      await requireAt(actor, 'hiring.manage', input.orgId, opening.get('branchId') as string);
      const applicationId = applicationsCol(input.orgId).doc().id;
      const resume = submission.get('resume') as { path: string; name: string; type: string } | null | undefined;
      if (!submission.exists || submission.get('form') !== 'JOB' || !(await takesWebsiteJobs(input.orgId, (submission.get('orgId') as string | null) ?? null))) {
        throw errors.notFound('Website application');
      }
      // Checked before the CV is copied: nobody copies another branch's applicant's CV (the handler checks again).
      await requireSubmissionAt(actor, input.orgId, submission, opening);
      if (!resume?.path) return { applicationId, cv: null };
      // The website keeps its copy (its managers may delete the submission); the application gets its own.
      const ext = resume.path.split('.').pop() ?? 'pdf';
      const path = filePath('applicationCv', { orgId: input.orgId, applicationId, file: `cv-${randomUUID()}.${ext}` });
      await placeIsFree(path);
      const [exists] = await bucket().file(resume.path).exists();
      if (!exists) return { applicationId, cv: null };
      const [bytes] = await bucket().file(resume.path).download();
      const saved = await saveFile(path, bytes, savedAs({ type: resume.type }));
      const cv: StoredCv = { path: saved.name, bucket: saved.bucket.name, contentType: resume.type, size: bytes.length, fileName: resume.name };
      return { applicationId, cv };
    },
    discard: (p) => discardFile(p.cv),
  },
);

/** The most website applications the inbox lists from each read (newest first). */
const INBOX_LIMIT = 100;
const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * The website's job applications not followed up yet, for an organization that takes them in (head office), each with
 * the openings linked to its website job that the caller may add it to. Only those sent to a branch where the caller
 * manages hiring are listed (sent to no branch: for those who manage hiring at every branch), as on Website →
 * Submissions, where only the branch's own staff see them.
 */
export const websiteInbox = query('hiring-websiteInbox', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  // Deciding needs no opening: one who manages hiring nowhere in the organization is refused.
  if (!(await actor.can('hiring.manage', input.orgId))) throw errors.forbidden();
  actor.recordDecision();
  const manages = new Map<string, boolean>();
  const managesAt = async (branchId: string | null) => {
    const key = branchId ?? '';
    if (!manages.has(key)) manages.set(key, await canAt(actor, 'hiring.manage', input.orgId, branchId));
    return manages.get(key)!;
  };
  const openings = await openingsCol(input.orgId).where('status', '==', 'OPEN').limit(300).get();
  const mine: DocumentSnapshot[] = [];
  for (const o of openings.docs) if (await managesAt(o.get('branchId') as string)) mine.push(o);
  const org = await db.doc(`orgs/${input.orgId}`).get();
  const corporate = org.get('type') === 'CORPORATE';
  // 2026-12-20: only what the caller may take in is read, newest first: the organization's own (and, for head office,
  // those sent to no organization), and for someone who manages hiring at some branches only, those branches'.
  const { branchIds } = await actor.permissions(input.orgId);
  const everywhere = actor.isSuperAdmin || branchIds.includes(ALL_BRANCHES);
  const theirs = everywhere ? null : (await Promise.all(branchIds.map(async (b) => ((await managesAt(b)) ? b : null)))).filter((b): b is string => !!b);
  const open = db.collection('siteSubmissions').where('form', '==', 'JOB').where('handled', '==', false);
  const newest = (q: FirebaseFirestore.Query) => q.orderBy('createdAt', 'desc').limit(INBOX_LIMIT).get();
  const reads = theirs
    ? chunks(theirs, 30).map((part) => newest(open.where('orgId', '==', input.orgId).where('branchId', 'in', part)))
    : [newest(open.where('orgId', '==', input.orgId)), ...(corporate ? [newest(open.where('orgId', '==', null))] : [])];
  const found = (await Promise.all(reads)).flatMap((q) => q.docs);
  const seen = (await Promise.all(found.map(async (d) => ((await managesAt(submissionBranch(d))) ? d : null)))).filter((d) => d !== null);
  const rows = seen
    .map((d) => {
      const jobId = (d.get('jobId') as string | null) ?? null;
      const branchId = submissionBranch(d);
      return {
        id: d.id,
        name: d.get('name') as string,
        phone: d.get('phone') as string,
        email: d.get('email') as string,
        jobTitle: (d.get('jobTitle') as string | null) ?? null,
        message: (d.get('message') as string) ?? '',
        experience: (d.get('experience') as string) ?? '',
        hasCv: !!d.get('resume'),
        createdAt: (d.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
        openings: mine
          .filter((o) => !branchId || o.get('branchId') === branchId)
          .filter((o) => !jobId || o.get('siteJobId') === jobId || !o.get('siteJobId'))
          .map((o) => ({ id: o.id, title: o.get('title') as string, branchName: o.get('branchName') as string, linked: !!jobId && o.get('siteJobId') === jobId })),
      };
    })
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, INBOX_LIMIT);
  return { rows };
});

/** Cancels the interview booked for an application, if one is (reads first; returns the write). */
async function cancelBooked(tx: Transaction, orgId: string, app: DocumentSnapshot) {
  const interviewId = (app.get('interviewId') as string | null) ?? null;
  if (!interviewId || app.get('stage') !== 'INTERVIEW_BOOKED') return null;
  const interview = await tx.get(interviewsCol(orgId).doc(interviewId));
  if (!interview.exists || interview.get('status') !== 'BOOKED') return null;
  interviewMachine.assert('BOOKED', 'CANCELLED', { action: 'hiring.move' });
  const left = await interviewersLeft(tx, orgId, app.id, interview.id);
  return { interview, left, write: () => tx.update(interview.ref, { status: 'CANCELLED', cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }) };
}

/** Shortlists an application, or rejects it with the reason (an interview booked for it is cancelled). */
export const move = command(
  'hiring-move',
  z.strictObject({ orgId: id, applicationId: id, to: z.enum(['SHORTLISTED', 'REJECTED']), reason: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const app = await loadApplication(tx, input.orgId, input.applicationId);
    await requireAt(actor, 'hiring.manage', input.orgId, app.get('branchId') as string, tx);
    const from = app.get('stage') as ApplicationStage;
    jobApplicationMachine.assert(from, input.to, { action: 'hiring.move', subject: `${app.get('name')}'s application` });
    if (input.to === 'REJECTED' && input.reason.length < 3) throw errors.invalid('Please give a reason.', 'reason');
    const cancel = input.to === 'REJECTED' ? await cancelBooked(tx, input.orgId, app) : null;
    // Rejected after Make offer: the draft employee record goes too while nothing else hangs off it (hr/delete.ts).
    const employeeId = (app.get('employeeId') as string | null) ?? null;
    const draft = input.to === 'REJECTED' && from === 'OFFERED' && employeeId ? await planDraftRemoval(tx, actor, input.orgId, employeeId) : null;
    cancel?.write();
    const removed = draft && 'write' in draft ? draft.write() : null;
    if (removed) {
      recordAudit(tx, audit(actor, requestId), input.orgId, {
        action: 'employee.delete',
        entityType: 'employee',
        entityId: employeeId!,
        branchId: app.get('branchId') as string,
        reason: `Candidate rejected after the offer: ${input.reason}`,
        before: { code: removed.code, fullName: app.get('name') as string, source: 'HIRING' },
        after: { deleted: true, numberReused: removed.numberReused, applicationId: app.id },
      });
    }
    tx.update(app.ref, {
      stage: input.to,
      rejectReason: input.to === 'REJECTED' ? input.reason : null,
      ...(cancel ? { interviewerUids: cancel.left } : {}),
      ...(removed ? { employeeId: null } : {}),
      history: pushHistory(historyEntry(actor, input.to, input.reason || null)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.move',
      entityType: 'jobApplication',
      entityId: app.id,
      branchId: app.get('branchId') as string,
      before: { stage: from },
      after: { stage: input.to, interviewCancelled: cancel?.interview.id ?? null, draftRemoved: removed ? employeeId : null },
      reason: input.reason || null,
    });
    return {
      applicationId: app.id,
      stage: input.to,
      /** After an offer: whether the draft employee record went with the rejection, or why it stays (plain words). */
      draft: !draft ? null : removed ? { removed: true as const, files: removed.files, folders: removed.folders } : { removed: false as const, keep: (draft as { keep: string }).keep || null },
      cancelledInterview: cancel
        ? { id: cancel.interview.id, uids: cancel.interview.get('interviewerUids') as string[], candidate: app.get('name') as string, branchId: app.get('branchId') as string }
        : null,
    };
  },
  // The interviewers of an interview cancelled with the rejection are told it is off; a draft removed with it loses its
  // stored files (its offer letters' PDFs).
  async (result, { orgId, uid, requestId }) => {
    if (result.draft?.removed) await removeRecordFiles({ number: '', numberReused: false, files: result.draft.files, folders: result.draft.folders });
    const c = result.cancelledInterview;
    if (!c) return;
    const notice: Notice = {
      orgId,
      kind: 'interview.cancelled',
      title: `Interview with ${c.candidate} cancelled`,
      body: 'The application was closed.',
      link: LINKS.myInterviews,
      key: requestId,
      branchId: c.branchId,
    };
    await notifyNew(
      c.uids.map((u) => ({ uid: u, notice })),
      uid,
    );
  },
);

/**
 * Make offer: adds the candidate to People as a draft employee at the opening's branch, department and job title
 * (the offer letter is then made from that record, as for anyone: Offer letter on the employee's page).
 */
export const makeOffer = command(
  'hiring-makeOffer',
  z.strictObject({ orgId: id, applicationId: id, joiningDate: date.nullable().default(null), employmentType: z.enum(EMPLOYMENT_TYPES).default('FULL_TIME') }),
  async ({ actor, input, requestId }, tx) => {
    const app = await loadApplication(tx, input.orgId, input.applicationId);
    const branchId = app.get('branchId') as string;
    await requireAt(actor, 'hiring.manage', input.orgId, branchId, tx);
    await requireAt(actor, 'employees.add', input.orgId, branchId, tx);
    const from = app.get('stage') as ApplicationStage;
    jobApplicationMachine.assert(from, 'OFFERED', { action: 'hiring.offer', subject: `${app.get('name')}'s application` });
    const opening = await loadOpening(tx, input.orgId, app.get('openingId') as string);
    const phoneText = String(app.get('phone') ?? '');
    const made = await addDraftEmployee(
      tx,
      actor,
      requestId,
      {
        orgId: input.orgId,
        fullName: app.get('name') as string,
        email: (app.get('email') as string | null) ?? '',
        phone: /^\+?[0-9 ]{8,16}$/.test(phoneText) ? phoneText : '',
        branchId,
        departmentId: (opening.get('departmentId') as string | null) ?? null,
        designationId: (opening.get('designationId') as string | null) ?? null,
        managerId: null,
        employmentType: input.employmentType,
        joiningDate: input.joiningDate,
      },
      'HIRING',
    );
    tx.update(app.ref, { stage: 'OFFERED', employeeId: made.employeeId, history: pushHistory(historyEntry(actor, 'OFFERED')), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.offer',
      entityType: 'jobApplication',
      entityId: app.id,
      branchId,
      before: { stage: from },
      after: { stage: 'OFFERED', employeeId: made.employeeId, code: made.code },
    });
    return { applicationId: app.id, employeeId: made.employeeId };
  },
);

/** The joining email's `access_note` (core/notifyRegistry.ts), true to each path: who links the sign-in, and when. */
const JOINING_NOTE = {
  invited: 'This link is your invitation: accepting it links your sign-in to your employee record.',
  signUp: 'If you have no StoryMaze sign-in yet, sign up there first. Once you have signed up, HR links your sign-in to your employee record.',
};

/**
 * Joined: the candidate's employee record starts onboarding with the joining date (the organization's onboarding
 * checklist), the opening counts the place filled (and closes when the last one is), and the candidate is emailed how
 * to sign in and fill in their details, once (where email is set up).
 */
export const joined = command(
  'hiring-joined',
  z.strictObject({
    orgId: id,
    applicationId: id,
    joiningDate: date,
    /**
     * 2026-12-20: the roles and branches the person will sign in with. Given, an invitation is made for their email in
     * the same change and its link goes in the joining email (organization/invites.ts `planJoiningInvite`); left out,
     * the email says how to sign up and HR gives access from People afterwards, as before.
     */
    access: z.strictObject(rolesInput).nullable().default(null),
  }),
  async ({ actor, input, requestId }, tx) => {
    const app = await loadApplication(tx, input.orgId, input.applicationId);
    const branchId = app.get('branchId') as string;
    await requireAt(actor, 'hiring.manage', input.orgId, branchId, tx);
    await requireAt(actor, 'employees.lifecycle', input.orgId, branchId, tx);
    jobApplicationMachine.assert(app.get('stage') as string, 'JOINED', { action: 'hiring.joined', subject: `${app.get('name')}'s application` });
    const employeeId = app.get('employeeId') as string;
    const [employee, opening] = await Promise.all([tx.get(employeeRef(input.orgId, employeeId)), loadOpening(tx, input.orgId, app.get('openingId') as string)]);
    if (!employee.exists) throw errors.notFound('Employee');
    employeeMachine.assert(employee.get('status') as string, 'ONBOARDING', { action: 'hiring.joined', subject: employee.get('fullName') as string });
    const [template, profile] = await Promise.all([checklistTemplate(tx, input.orgId, 'onboarding'), tx.get(profileRef(input.orgId, employeeId))]);
    // The places are counted on the opening in this transaction: two people marked joined at once can't both take
    // the last one (the second reads the first one's count when its transaction runs again).
    const positions = opening.get('positions') as number;
    const filledBefore = (opening.get('filled') as number | undefined) ?? 0;
    if (filledBefore >= positions) {
      throw errors.conflict('OPENING_FULL', `Every place of ${opening.get('title')} is filled (${filledBefore} of ${positions}). Add places to the opening first.`);
    }
    const filled = filledBefore + 1;
    const closes = filled >= positions && opening.get('status') === 'OPEN';
    if (closes) jobOpeningMachine.assert('OPEN', 'CLOSED', { action: 'hiring.joined' });
    const email = (employee.get('email') as string | null) ?? (app.get('email') as string | null) ?? null;
    // The invitation with the access HR chose: refused in plain words, as on Staff, when it can't be (email off, an
    // invitation already waiting, someone who is staff already), so HR marks them joined without it and gives access
    // from People once they have signed up.
    if (input.access && !email) throw errors.invalid(`${app.get('name')} has no email, so they can't be invited. Add it on their employee record, or mark them joined without access.`, 'access');
    const invite =
      input.access && email
        ? await planJoiningInvite(tx, actor, { orgId: input.orgId, name: app.get('name') as string, email, ...input.access, at: branchId, employeeId, applicationId: app.id })
        : null;

    tx.update(app.ref, {
      stage: 'JOINED',
      joiningDate: input.joiningDate,
      history: pushHistory(historyEntry(actor, 'JOINED', `Joins on ${input.joiningDate}`)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(employee.ref, {
      status: 'ONBOARDING',
      statusChangedAt: FieldValue.serverTimestamp(),
      joiningDate: input.joiningDate,
      onboarding: startChecklist(template),
      ...employeeFacts({ ...employee.data(), status: 'ONBOARDING' }, profile.data()),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.create(db.collection(`orgs/${input.orgId}/employees/${employeeId}/history`).doc(), {
      type: 'STATUS',
      effectiveDate: dateKeyIST(new Date()),
      changes: { status: { from: 'DRAFT', to: 'ONBOARDING' } },
      note: `Joined through Hiring (${opening.get('title')}), joining on ${input.joiningDate}`,
      by: actor.uid,
      byEmail: actor.email,
      at: FieldValue.serverTimestamp(),
    });
    tx.update(opening.ref, { filled, ...(closes ? { status: 'CLOSED', statusReason: 'Every place filled' } : {}), updatedAt: FieldValue.serverTimestamp() });
    invite?.write(requestId);
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.joined',
      entityType: 'jobApplication',
      entityId: app.id,
      branchId,
      before: { stage: 'OFFERED', employeeStatus: employee.get('status') },
      after: { stage: 'JOINED', employeeId, employeeStatus: 'ONBOARDING', joiningDate: input.joiningDate, openingClosed: closes, inviteId: invite?.inviteId ?? null },
    });
    // Whether the joining email goes (like every email it is off until the organization switches it on, D33), so the
    // console can say so and HR tells the person themselves when it doesn't. With an invitation it was checked above.
    const welcomeEmail: 'SENDING' | 'OFF' | 'NO_EMAIL' = !email ? 'NO_EMAIL' : invite || channelWanted(input.orgId, branchId, 'joining_welcome', 'email') ? 'SENDING' : 'OFF';
    return {
      applicationId: app.id,
      employeeId,
      openingClosed: closes,
      welcomeEmail,
      invited: invite ? { inviteId: invite.inviteId, linkNo: invite.linkNo } : null,
      welcome: email
        ? { email, name: app.get('name') as string, jobTitle: (opening.get('designationName') as string | null) ?? (opening.get('title') as string), joiningDate: input.joiningDate, branchId }
        : null,
    };
  },
  async (result, { orgId }) => {
    const w = result.welcome;
    if (!w || result.welcomeEmail !== 'SENDING') return;
    const vars = { name: w.name.split(/\s+/)[0] ?? w.name, job_title: w.jobTitle, joining_date: w.joiningDate };
    // With access given, the joining email carries the invitation's link: sent from Invite (organization/invites.ts),
    // which keeps no link, only its digest. Without, it is queued with where to sign up. Each says what happens to
    // their sign-in on that path (`access_note`): nothing links it without the invitation until HR gives access.
    if (result.invited) {
      await sendJoiningInvite(result.invited.inviteId, result.invited.linkNo, { ...vars, access_note: JOINING_NOTE.invited });
      return;
    }
    await queueEventsNow([
      {
        id: `joining_${result.applicationId}`,
        orgId,
        branchId: w.branchId,
        event: 'joining_welcome',
        to: { email: w.email, name: w.name },
        vars: { ...vars, link: '/me/complete-profile', access_note: JOINING_NOTE.signUp },
        ref: { applicationId: result.applicationId, employeeId: result.employeeId },
      },
    ]);
  },
);

/** A candidate's CV, for those who see the application at its branch and its interviewers (sent as data). */
export const cv = query('hiring-cv', z.strictObject({ orgId: id, applicationId: id }), async ({ actor, input }) => {
  const snap = await applicationsCol(input.orgId).doc(input.applicationId).get();
  if (!snap.exists) throw errors.notFound('Application');
  const branchId = (snap.get('branchId') as string | null) ?? null;
  // An interviewer of a booked or done interview (a cancelled one's are dropped from the application) who still
  // works at the branch; anyone else needs hiring.view there.
  if (await interviewerHere(actor, input.orgId, branchId, snap.get('interviewerUids') as string[] | undefined)) actor.recordDecision();
  else await requireAt(actor, 'hiring.view', input.orgId, branchId);
  const stored = snap.get('cv') as StoredCv | null;
  if (!stored) throw errors.notFound('CV');
  actor.assertDecided();
  const [exists] = await getStorage().bucket(stored.bucket).file(stored.path).exists();
  if (!exists) throw errors.notFound('CV');
  return readStored(stored);
});
