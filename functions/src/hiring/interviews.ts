// Interviews with a candidate (docs/HIRING.md §3): booked with the staff who interview, who are told, and who each give
// their own notes and rating once the interview has started. Interviewers need no hiring permission: being chosen for
// an interview is what lets them see it, the candidate's application and CV, and give feedback.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { LINKS, type Notice, notify, notifyNew } from '../core/notify.js';
import { coversBranch, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { type ApplicationStage, interviewMachine, jobApplicationMachine } from '../machines/hiring.js';
import { applicationsCol, historyEntry, interviewerHere, interviewersLeft, interviewsCol, loadApplication, pushHistory, requireAt } from './model.js';

const audit = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Interviews start at most a year ahead, and not more than an hour in the past (booked just after it began). */
const LATEST_AHEAD_MS = 365 * 86_400_000;
const EARLIEST_BEHIND_MS = 3_600_000;

const whenText = (t: Timestamp) => t.toDate().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * Who may be chosen to interview at a branch: the organization's active staff who work there (all branches
 * included). Asked by those who book interviews, who need not see the staff list itself.
 */
export const interviewers = query('hiring-interviewers', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await requireAt(actor, 'hiring.manage', input.orgId, input.branchId);
  const snap = await db.collectionGroup('memberships').where('orgId', '==', input.orgId).where('status', '==', 'ACTIVE').limit(1000).get();
  return {
    people: snap.docs
      .map((d) => d.data() as Membership)
      .filter((m) => coversBranch(m.branchIds ?? [], input.branchId))
      .map((m) => ({ uid: m.uid, name: m.displayName || m.email || 'Staff' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

/** Books an interview with one to five staff of the organization who work at the application's branch. */
export const bookInterview = command(
  'hiring-bookInterview',
  z.strictObject({
    orgId: id,
    applicationId: id,
    at: z.iso.datetime({ offset: true }),
    minutes: z.number().int().min(10).max(480).default(30),
    place: z.string().trim().min(2).max(200),
    interviewerUids: z
      .array(id)
      .min(1)
      .max(5)
      .refine((v) => new Set(v).size === v.length, 'lists someone twice'),
  }),
  async ({ actor, input, requestId }, tx) => {
    const app = await loadApplication(tx, input.orgId, input.applicationId);
    const branchId = app.get('branchId') as string;
    await requireAt(actor, 'hiring.manage', input.orgId, branchId, tx);
    const from = app.get('stage') as ApplicationStage;
    jobApplicationMachine.assert(from, 'INTERVIEW_BOOKED', { action: 'hiring.interviewBook', subject: `${app.get('name')}'s application` });
    const atMs = Date.parse(input.at);
    const now = Date.now();
    if (atMs < now - EARLIEST_BEHIND_MS || atMs > now + LATEST_AHEAD_MS) throw errors.invalid('Choose a time from now to a year ahead.', 'at');
    const members = await Promise.all(input.interviewerUids.map((uid) => tx.get(db.doc(`users/${uid}/memberships/${input.orgId}`))));
    const people = members.map((m, i) => {
      const data = m.data() as Membership | undefined;
      if (!m.exists || data?.status !== 'ACTIVE' || !coversBranch(data.branchIds ?? [], branchId)) {
        throw errors.invalid('Choose interviewers who work at this branch.', 'interviewerUids');
      }
      return { uid: input.interviewerUids[i], name: (m.get('displayName') as string | undefined) || (m.get('email') as string | undefined) || 'Staff' };
    });
    const ref = interviewsCol(input.orgId).doc();
    const at = Timestamp.fromMillis(atMs);
    const record = {
      orgId: input.orgId,
      branchId,
      applicationId: app.id,
      openingId: app.get('openingId') as string,
      openingTitle: app.get('openingTitle') as string,
      candidateName: app.get('name') as string,
      at,
      minutes: input.minutes,
      place: input.place,
      interviewerUids: input.interviewerUids,
      interviewers: people,
      feedback: {},
      status: interviewMachine.start('BOOKED'),
      bookedBy: actor.uid,
    };
    tx.create(ref, { ...record, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.update(app.ref, {
      stage: 'INTERVIEW_BOOKED',
      interviewId: ref.id,
      interviewerUids: FieldValue.arrayUnion(...input.interviewerUids),
      history: pushHistory(historyEntry(actor, 'INTERVIEW_BOOKED', `${whenText(at)}, ${input.place}`)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    for (const p of people) {
      // My interviews shows in their menu from now on (the console watches their profile; docs/HIRING.md §3).
      tx.set(db.doc(`users/${p.uid}`), { interviewsIn: FieldValue.arrayUnion(input.orgId) }, { merge: true });
      notify(
        tx,
        p.uid,
        {
          orgId: input.orgId,
          kind: 'interview.booked',
          title: `Interview with ${record.candidateName} (${record.openingTitle})`,
          body: `${whenText(at)}, ${input.place}. Give your notes and rating after it under My interviews.`,
          link: LINKS.myInterviews,
          key: requestId,
          branchId,
        },
        actor.uid,
      );
    }
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.interviewBook',
      entityType: 'jobApplication',
      entityId: app.id,
      branchId,
      before: { stage: from },
      after: { stage: 'INTERVIEW_BOOKED', interviewId: ref.id, at: at.toDate().toISOString(), interviewers: people.map((p) => p.name) },
    });
    return { interviewId: ref.id };
  },
);

/** Cancels a booked interview: the application goes back to shortlisted, and the interviewers are told. */
export const cancelInterview = command(
  'hiring-cancelInterview',
  z.strictObject({ orgId: id, interviewId: id, reason: z.string().trim().min(3, 'Please give a reason.').max(500) }),
  async ({ actor, input, requestId }, tx) => {
    const interview = await tx.get(interviewsCol(input.orgId).doc(input.interviewId));
    if (!interview.exists) throw errors.notFound('Interview');
    const branchId = interview.get('branchId') as string;
    await requireAt(actor, 'hiring.manage', input.orgId, branchId, tx);
    interviewMachine.assert(interview.get('status') as string, 'CANCELLED', { action: 'hiring.interviewCancel' });
    const app = await tx.get(applicationsCol(input.orgId).doc(interview.get('applicationId') as string));
    const current = app.exists && app.get('interviewId') === interview.id && app.get('stage') === 'INTERVIEW_BOOKED';
    if (current) jobApplicationMachine.assert('INTERVIEW_BOOKED', 'SHORTLISTED', { action: 'hiring.interviewCancel' });
    // Its interviewers who interview the candidate nowhere else no longer see the application or the CV.
    const left = app.exists ? await interviewersLeft(tx, input.orgId, app.id, interview.id) : [];
    tx.update(interview.ref, { status: 'CANCELLED', cancelReason: input.reason, cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    if (current) {
      tx.update(app.ref, {
        stage: 'SHORTLISTED',
        interviewerUids: left,
        history: pushHistory(historyEntry(actor, 'SHORTLISTED', `Interview cancelled: ${input.reason}`)),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else if (app.exists) {
      tx.update(app.ref, { interviewerUids: left, updatedAt: FieldValue.serverTimestamp() });
    }
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.interviewCancel',
      entityType: 'jobApplication',
      entityId: interview.get('applicationId') as string,
      branchId,
      before: { interviewId: interview.id, status: 'BOOKED' },
      after: { status: 'CANCELLED', stage: current ? 'SHORTLISTED' : (app.get('stage') ?? null) },
      reason: input.reason,
    });
    return {
      interviewId: interview.id,
      tell: { uids: interview.get('interviewerUids') as string[], candidate: interview.get('candidateName') as string, at: (interview.get('at') as Timestamp).toMillis(), branchId },
    };
  },
  async (result, { orgId, uid, requestId }) => {
    const t = result.tell;
    const notice: Notice = {
      orgId,
      kind: 'interview.cancelled',
      title: `Interview with ${t.candidate} cancelled`,
      body: `It was on ${whenText(Timestamp.fromMillis(t.at))}.`,
      link: LINKS.myInterviews,
      key: requestId,
      branchId: t.branchId,
    };
    await notifyNew(
      t.uids.map((u) => ({ uid: u, notice })),
      uid,
    );
  },
);

/**
 * An interviewer's own notes and rating (1 to 5) on an interview they were chosen for, from the time it starts; they
 * may change them until the last interviewer has given theirs, when the interview is done and the application moves
 * on to interviewed.
 */
export const interviewFeedback = command(
  'hiring-interviewFeedback',
  z.strictObject({ orgId: id, interviewId: id, rating: z.number().int().min(1).max(5), notes: z.string().trim().min(3, 'Write a few words about the interview.').max(3000) }),
  async ({ actor, input, requestId }, tx) => {
    const interview = await tx.get(interviewsCol(input.orgId).doc(input.interviewId));
    if (!interview.exists) throw errors.notFound('Interview');
    const uids = (interview.get('interviewerUids') as string[]) ?? [];
    const branchId = interview.get('branchId') as string;
    if (uids.includes(actor.uid)) {
      // One who has left the organization, or no longer works at the branch, gives no feedback.
      if (!(await interviewerHere(actor, input.orgId, branchId, uids, tx))) throw errors.forbidden('You no longer work at this branch, so you cannot give feedback on its interviews.');
      actor.recordDecision();
    } else {
      // Those who see hiring at the branch learn the interview is not theirs; anyone else, that there is none.
      await requireAt(actor, 'hiring.view', input.orgId, branchId, tx).catch(() => {
        throw errors.notFound('Interview');
      });
      throw errors.conflict('NOT_INTERVIEWER', 'Only the interviewers chosen for this interview give feedback on it.');
    }
    if (interview.get('status') !== 'BOOKED') throw errors.conflict('INVALID_STATE', 'This interview is closed: every interviewer has given feedback, or it was cancelled.');
    const at = interview.get('at') as Timestamp;
    if (Date.now() < at.toMillis()) throw errors.conflict('INTERVIEW_AHEAD', `The interview is at ${whenText(at)}. Give your feedback after it has started.`);
    const app = await tx.get(applicationsCol(input.orgId).doc(interview.get('applicationId') as string));
    const feedback = { ...((interview.get('feedback') as Record<string, unknown>) ?? {}) };
    const name = (interview.get('interviewers') as { uid: string; name: string }[]).find((p) => p.uid === actor.uid)?.name ?? actor.email ?? 'Interviewer';
    feedback[actor.uid] = { rating: input.rating, notes: input.notes, name, at: new Date().toISOString() };
    const done = uids.every((u) => feedback[u]);
    const moves = done && app.exists && app.get('interviewId') === interview.id && app.get('stage') === 'INTERVIEW_BOOKED';
    if (done) interviewMachine.assert('BOOKED', 'DONE', { action: 'hiring.interviewFeedback' });
    if (moves) jobApplicationMachine.assert('INTERVIEW_BOOKED', 'INTERVIEWED', { action: 'hiring.interviewFeedback' });
    tx.update(interview.ref, { [`feedback.${actor.uid}`]: feedback[actor.uid], ...(done ? { status: 'DONE', doneAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() });
    if (moves) {
      const ratings = uids.map((u) => (feedback[u] as { rating: number }).rating);
      const average = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
      tx.update(app.ref, {
        stage: 'INTERVIEWED',
        lastRating: average,
        history: pushHistory(historyEntry(actor, 'INTERVIEWED', `Average rating ${average} of 5`)),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.interviewFeedback',
      entityType: 'jobApplication',
      entityId: interview.get('applicationId') as string,
      branchId,
      after: { interviewId: interview.id, rating: input.rating, done, stage: moves ? 'INTERVIEWED' : (app.get('stage') ?? null) },
    });
    return { interviewId: interview.id, done };
  },
);

/** Raise when the profiles must be marked again (a new reading of who "has or had an interview to take"). */
const INTERVIEWERS_MARK = 1;
const interviewersMarkRef = () => db.doc('platform/interviewersMarked');

/**
 * Once (platform/maintenance.ts): marks the profile of everyone booked to interview before booking started doing it
 * (`users/{uid}.interviewsIn`, docs/HIRING.md §3), so their menu keeps offering My interviews after the release that
 * hid it from everyone else. Interviews still booked or done count; a cancelled one gave no interview to take.
 * Safe to repeat; returns how many profiles it marked.
 */
export async function markInterviewers(): Promise<number> {
  if ((await interviewersMarkRef().get()).get('version') === INTERVIEWERS_MARK) return 0;
  const orgs = await db.collection('orgs').select().get();
  let marked = 0;
  // An update, not a set: an interviewer whose profile is gone must not get a profile made of this flag alone.
  const missing = (e: unknown) => {
    if ((e as { code?: unknown }).code !== 5) throw e;
  };
  for (const org of orgs.docs) {
    const snap = await interviewsCol(org.id).where('status', 'in', ['BOOKED', 'DONE']).select('interviewerUids').get();
    const uids = [...new Set(snap.docs.flatMap((d) => (d.get('interviewerUids') as string[] | undefined) ?? []))];
    for (let i = 0; i < uids.length; i += 50) {
      await Promise.all(
        uids.slice(i, i + 50).map((uid) =>
          db
            .doc(`users/${uid}`)
            .update({ interviewsIn: FieldValue.arrayUnion(org.id) })
            .catch(missing),
        ),
      );
    }
    marked += uids.length;
  }
  await interviewersMarkRef().set({ version: INTERVIEWERS_MARK, marked, at: FieldValue.serverTimestamp() });
  if (marked) logger.info('hiring: marked earlier interviewers so their menu offers My interviews', { marked });
  return marked;
}
