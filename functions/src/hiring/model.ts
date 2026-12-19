// Hiring (docs/HIRING.md, docs/DECISIONS.md D66): job openings at a branch, candidates' applications with their CVs,
// interviews and their feedback. Everything is at the opening's branch: `hiring.view` there to see it, `hiring.manage`
// to change it; an interviewer sees and gives feedback on their own interviews without either.
import { createHash } from 'node:crypto';

import { type DocumentData, type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';

import { ALL_BRANCHES, type Actor, coversBranch } from '../core/rbac.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Permission } from '../generated/rbac.js';
import type { ApplicationStage } from '../machines/hiring.js';

export const openingsCol = (orgId: string) => db.collection(`orgs/${orgId}/jobOpenings`);
export const applicationsCol = (orgId: string) => db.collection(`orgs/${orgId}/jobApplications`);
export const interviewsCol = (orgId: string) => db.collection(`orgs/${orgId}/interviews`);
/** One per opening and phone number, and per opening and email: the same person can't apply twice for one opening. */
export const applicationKeyRef = (orgId: string, key: string) => db.doc(`orgs/${orgId}/jobApplicationKeys/${key}`);

/** A phone number as compared: its last ten digits (the Indian number without +91 or a leading 0). */
export function phoneKey(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-10) : null;
}

/** An email as compared, hashed so the key document's name holds nothing of it. */
export const emailKey = (email: string): string | null => (email ? createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32) : null);

/** The key documents of an application for one opening (null where it has no phone or email). */
export const applicationKeys = (openingId: string, phone: string, email: string) => {
  const p = phoneKey(phone);
  const e = emailKey(email);
  return { phone: p ? `${openingId}_p_${p}` : null, email: e ? `${openingId}_e_${e}` : null, phoneKey: p, emailKey: e };
};

/** Requires `perm` at a record's branch (head office records: across every branch). */
export async function requireAt(actor: Actor, perm: Permission, orgId: string, branchId: string | null, tx?: Transaction) {
  await actor.require(perm, orgId, branchId ?? undefined, tx);
  if (!branchId && !actor.asSuperAdmin()) {
    const m = await actor.membership(orgId, tx);
    if (!m?.branchIds.includes(ALL_BRANCHES)) throw errors.forbidden();
  }
}

export async function canAt(actor: Actor, perm: Permission, orgId: string, branchId: string | null, tx?: Transaction): Promise<boolean> {
  try {
    await requireAt(actor, perm, orgId, branchId, tx);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the caller is among a record's interviewers and still staff at its branch (an active sign-in in the
 * organization covering it): one who left, or moved away, no longer sees the candidate.
 */
export async function interviewerHere(actor: Actor, orgId: string, branchId: string | null, uids: readonly string[] | null | undefined, tx?: Transaction): Promise<boolean> {
  if (!(uids ?? []).includes(actor.uid)) return false;
  const m = await actor.membership(orgId, tx);
  if (!m) return false;
  return branchId ? coversBranch(m.branchIds ?? [], branchId) : (m.branchIds ?? []).includes(ALL_BRANCHES);
}

/**
 * The interviewers an application keeps once one of its interviews is cancelled (reads only): those of its other
 * interviews still booked or done. The cancelled one's interviewers who interview it nowhere else lose sight of it.
 */
export async function interviewersLeft(tx: Transaction, orgId: string, applicationId: string, cancelledId: string): Promise<string[]> {
  const others = await tx.get(interviewsCol(orgId).where('applicationId', '==', applicationId).limit(50));
  const left = new Set<string>();
  for (const d of others.docs) {
    if (d.id === cancelledId || d.get('status') === 'CANCELLED') continue;
    for (const u of (d.get('interviewerUids') as string[] | undefined) ?? []) left.add(u);
  }
  return [...left];
}

export async function loadOpening(tx: Transaction, orgId: string, openingId: string): Promise<DocumentSnapshot> {
  const snap = await tx.get(openingsCol(orgId).doc(openingId));
  if (!snap.exists) throw errors.notFound('Job opening');
  return snap;
}

export async function loadApplication(tx: Transaction, orgId: string, applicationId: string): Promise<DocumentSnapshot> {
  const snap = await tx.get(applicationsCol(orgId).doc(applicationId));
  if (!snap.exists) throw errors.notFound('Application');
  return snap;
}

/** One line of an application's history: each stage it reached, by whom, with the note. */
export function historyEntry(actor: Actor, stage: ApplicationStage, note: string | null = null) {
  return { stage, at: new Date().toISOString(), by: actor.uid, byName: actor.profile?.displayName || actor.email || 'Staff', note };
}

/** Appends to an application's history (an array of at most a few dozen moves). */
export const pushHistory = (entry: ReturnType<typeof historyEntry>) => FieldValue.arrayUnion(entry);

/** Where a CV is kept with its application, and what the application keeps of it. */
export interface StoredCv {
  path: string;
  bucket: string;
  contentType: string;
  size: number;
  fileName: string;
}

/** The fields of an application the console lists. */
export type ApplicationData = DocumentData & { stage: ApplicationStage; branchId: string | null; openingId: string; name: string };
