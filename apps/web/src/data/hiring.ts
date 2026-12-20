// Hiring (docs/HIRING.md; docs/DECISIONS.md D66): job openings at a branch, applications with their private CVs,
// interviews and their feedback, the website's job applications, offers and joining. Read from the database where
// the rules allow (hiring.view at the branch, or being an interviewer); every change is an action. Server:
// functions/src/hiring.
import { collection, doc, getDoc, getDocs, limit, orderBy, query, type Timestamp, where } from 'firebase/firestore';

import { call, command } from './api';
import type { Upload } from './cash';
import { db, scoped, toDate } from './common';
import { openFile } from './files';

export const OPENING_STATUSES = ['OPEN', 'ON_HOLD', 'CLOSED'] as const;
export type OpeningStatus = (typeof OPENING_STATUSES)[number];
export const STAGES = ['NEW', 'SHORTLISTED', 'INTERVIEW_BOOKED', 'INTERVIEWED', 'OFFERED', 'JOINED', 'REJECTED'] as const;
export type Stage = (typeof STAGES)[number];
export type InterviewStatus = 'BOOKED' | 'DONE' | 'CANCELLED';

export interface Opening {
  id: string;
  branchId: string;
  branchName: string;
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  designationId: string | null;
  designationName: string | null;
  positions: number;
  filled: number;
  applications: number;
  notes: string;
  siteJobId: string | null;
  status: OpeningStatus;
  statusReason: string | null;
  createdAt: Date | null;
}

export interface HistoryLine {
  stage: Stage;
  at: string;
  byName: string;
  note: string | null;
}

export interface Application {
  id: string;
  branchId: string;
  openingId: string;
  openingTitle: string;
  name: string;
  phone: string;
  email: string | null;
  note: string;
  source: 'STAFF' | 'WEBSITE';
  cv: { fileName: string; contentType: string; size: number } | null;
  seenBefore: { applicationId: string; openingTitle: string; stage: Stage }[];
  stage: Stage;
  rejectReason: string | null;
  interviewId: string | null;
  interviewerUids: string[];
  employeeId: string | null;
  lastRating?: number;
  joiningDate?: string;
  history: HistoryLine[];
  createdAt: Date | null;
}

export interface Feedback {
  rating: number;
  notes: string;
  name: string;
  at: string;
}

export interface Interview {
  id: string;
  branchId: string;
  applicationId: string;
  openingTitle: string;
  candidateName: string;
  at: Date | null;
  minutes: number;
  place: string;
  interviewerUids: string[];
  interviewers: { uid: string; name: string }[];
  feedback: Record<string, Feedback>;
  status: InterviewStatus;
  cancelReason?: string;
}

const toOpening = (id: string, d: Record<string, unknown>) => ({ ...d, id, createdAt: toDate(d.createdAt) }) as Opening;
const toApplication = (id: string, d: Record<string, unknown>) => ({ ...d, id, createdAt: toDate(d.createdAt), history: (d.history as HistoryLine[] | undefined) ?? [] }) as Application;
const toInterview = (id: string, d: Record<string, unknown>) =>
  ({ ...d, id, at: toDate(d.at as Timestamp | undefined), feedback: (d.feedback as Record<string, Feedback> | undefined) ?? {} }) as Interview;

/** Openings at the viewer's branches (all of them: every branch), newest first. */
export async function listOpenings(orgId: string, scope: string[] | 'ALL'): Promise<Opening[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/jobOpenings`), ...scoped('branchId', scope), orderBy('createdAt', 'desc'), limit(300)));
  return snap.docs.map((d) => toOpening(d.id, d.data()));
}

export async function getOpening(orgId: string, openingId: string): Promise<Opening | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/jobOpenings/${openingId}`));
  return snap.exists() ? toOpening(snap.id, snap.data()) : null;
}

const newestFirst = (a: { createdAt: Date | null }, b: { createdAt: Date | null }) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0);

/** An opening's applications, newest first (asked at the opening's branch, which the rules check). */
export async function applicationsFor(orgId: string, opening: Pick<Opening, 'id' | 'branchId'>): Promise<Application[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/jobApplications`), where('openingId', '==', opening.id), where('branchId', '==', opening.branchId), limit(500)));
  return snap.docs.map((d) => toApplication(d.id, d.data())).sort(newestFirst);
}

export async function getApplication(orgId: string, applicationId: string): Promise<Application | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/jobApplications/${applicationId}`));
  return snap.exists() ? toApplication(snap.id, snap.data()) : null;
}

/** An application's interviews, the latest first (asked at its branch, which the rules check). */
export async function interviewsFor(orgId: string, app: Pick<Application, 'id' | 'branchId'>): Promise<Interview[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/interviews`), where('applicationId', '==', app.id), where('branchId', '==', app.branchId), limit(20)));
  return snap.docs.map((d) => toInterview(d.id, d.data())).sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}

/** The interviews the signed-in person was chosen for that still stand (booked or done; a cancelled one is no longer theirs to see), the latest first. */
export async function myInterviews(orgId: string, uid: string): Promise<Interview[]> {
  const snap = await getDocs(
    query(collection(db(), `orgs/${orgId}/interviews`), where('interviewerUids', 'array-contains', uid), where('status', 'in', ['BOOKED', 'DONE']), orderBy('at', 'desc'), limit(100)),
  );
  return snap.docs.map((d) => toInterview(d.id, d.data()));
}

export interface OpeningInput {
  openingId?: string;
  branchId: string;
  title: string;
  departmentId: string | null;
  designationId: string | null;
  positions: number;
  notes: string;
  siteJobId: string;
}
export const saveOpening = (orgId: string, input: OpeningInput) => command<{ openingId: string }>('hiring-saveOpening', { orgId, ...input });
export const setOpeningStatus = (orgId: string, openingId: string, status: OpeningStatus, reason = '') => command('hiring-setOpeningStatus', { orgId, openingId, status, reason });

export const addApplication = (orgId: string, input: { openingId: string; name: string; phone: string; email: string; note: string; cv: Upload | null }) =>
  command<{ applicationId: string; seenBefore: number }>('hiring-addApplication', { orgId, ...input });
/**
 * Rejected after the offer: the offer's DRAFT employee record is removed with it when nothing else hangs off it
 * (`removed`); otherwise it stays and `keep` says why, and what to do (docs/HIRING.md §4).
 */
export type DraftOutcome = { removed: true } | { removed: false; keep: string | null } | null;
export const moveApplication = (orgId: string, applicationId: string, to: 'SHORTLISTED' | 'REJECTED', reason = '') =>
  command<{ applicationId: string; draft?: DraftOutcome }>('hiring-move', { orgId, applicationId, to, reason });
export const makeOffer = (orgId: string, applicationId: string, joiningDate: string | null) => command<{ employeeId: string }>('hiring-makeOffer', { orgId, applicationId, joiningDate });
/** Whether the joining email went: SENDING, OFF (switched off under Notifications) or NO_EMAIL (no address). */
export type WelcomeEmail = 'SENDING' | 'OFF' | 'NO_EMAIL';
/** The roles and branches a new joiner is invited with (the same as Staff → Invite). */
export interface JoinAccess {
  roles: string[];
  customRoles: string[];
  branchIds: string[];
}
export const markJoined = (orgId: string, applicationId: string, joiningDate: string, access: JoinAccess | null = null) =>
  command<{ employeeId: string; openingClosed: boolean; welcomeEmail: WelcomeEmail; invited: { inviteId: string } | null }>('hiring-joined', { orgId, applicationId, joiningDate, access });
export const openCv = (orgId: string, applicationId: string) => openFile('hiring-cv', { orgId, applicationId });

/** Who may be chosen to interview at a branch: the organization's active staff there (asked of the server, as booking staff need not see the staff list). */
export const listInterviewers = (orgId: string, branchId: string) => call<{ people: { uid: string; name: string }[] }>('hiring-interviewers', { orgId, branchId }).then((r) => r.people);
export const bookInterview = (orgId: string, input: { applicationId: string; at: string; minutes: number; place: string; interviewerUids: string[] }) =>
  command<{ interviewId: string }>('hiring-bookInterview', { orgId, ...input });
export const cancelInterview = (orgId: string, interviewId: string, reason: string) => command('hiring-cancelInterview', { orgId, interviewId, reason });
export const giveFeedback = (orgId: string, interviewId: string, rating: number, notes: string) => command<{ done: boolean }>('hiring-interviewFeedback', { orgId, interviewId, rating, notes });

export interface WebsiteApplication {
  id: string;
  name: string;
  phone: string;
  email: string;
  jobTitle: string | null;
  message: string;
  experience: string;
  hasCv: boolean;
  createdAt: string | null;
  openings: { id: string; title: string; branchName: string; linked: boolean }[];
}
export const websiteInbox = (orgId: string) => call<{ rows: WebsiteApplication[] }>('hiring-websiteInbox', { orgId });
export const takeInWebsite = (orgId: string, openingId: string, submissionId: string) =>
  command<{ applicationId: string; seenBefore: number }>('hiring-fromWebsite', { orgId, openingId, submissionId });

/** An ISO time with India's offset, from a date and a time picked on the page (interviews are booked in India's time). */
export const istIso = (day: string, time: string) => `${day}T${time}:00+05:30`;
