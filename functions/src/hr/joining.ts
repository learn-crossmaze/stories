// Joining links (docs/HRMS.md §18, docs/DECISIONS.md D144): HR sends a new joiner who has no StoryMaze sign-in (a
// rider, a helper, a cleaner) a link by email or WhatsApp, or copies it to send themselves. The joiner opens it on the
// website without signing in (apps/site/join, served by joiningPublic.ts) and fills in their personal details,
// emergency contact, ID and bank details, and uploads their photo and documents: only what Master Control → Staff
// says is collected, and the documents their branch asks for. Nothing reaches the employee record until HR has looked
// at what was sent and accepted it.
//
// The link's code is never stored: it is worked out again from the link's id with the functions' key (a keyed
// digest, core/secrets.ts), so the link can be copied again while it works and nobody who reads the database can make
// one. It works for the days set in Master Control (7 as standard), once (it closes when the form is sent), and HR can
// stop it. The numbers sent (Aadhaar, PAN, UAN, ESI, the bank account) wait sealed (core/secrets.ts) in a document no
// client reads, until HR accepts them into the places setPrivate and setBank keep them, or sends the form back.
import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { channelQueue, type QueuedMessage, type QueueChannel } from '../core/channels.js';
import { controlRef, type DetailLevel, ID_DETAILS, type IdDetail, JOINING_DOCUMENTS, type JoiningDocument, staffSettingsOf } from '../core/control.js';
import { safeEqual } from '../core/crypto.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { holdersAt, holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { primeNotifySettings } from '../core/notifySettings.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { keyedDigest, openSecret, sealSecret } from '../core/secrets.js';
import { bucket, downloadUrl } from '../core/storage.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST, endOfDayIST } from '../core/time.js';
import { hrDocumentMachine, joiningLinkMachine, type JoiningLinkStatus } from '../machines/hr.js';
import { auditCtx } from './common.js';
import { DEFAULT_DOCUMENT_TYPES, documentsCol, type DocumentType, typeRef } from './documents.js';
import { addHistory } from './employees.js';
import { type BankInput, checklistTicks, hasBank, type PrivateInput, readPrivate, writeBank, writePrivate } from './employeePrivate.js';
import { canFor, employeeFacts, isOwnRecord, loadEmployee, profileRef, requireFor } from './model.js';
import { deleteFile, stagedCommand, storeNew, type StoredFile } from './staged.js';

export const joiningLinksCol = (orgId: string) => db.collection(`orgs/${orgId}/joiningLinks`);
export const joiningLinkRef = (orgId: string, linkId: string) => joiningLinksCol(orgId).doc(linkId);
/** The numbers the joiner sent, sealed, until HR decides (no client reads it). */
export const joiningValuesRef = (orgId: string, linkId: string) => db.doc(`orgs/${orgId}/joiningLinks/${linkId}/private/values`);
export const joiningFilesCol = (orgId: string, linkId: string) => db.collection(`orgs/${orgId}/joiningLinks/${linkId}/files`);

/** Statuses in which the joiner can still use the link (until it expires). */
export const OPEN_LINK: readonly JoiningLinkStatus[] = ['SENT', 'OPENED'];

/** The personal details every joining link asks for, and those the form needs before it can be sent. */
export const JOINING_PERSONAL = [
  'dob',
  'gender',
  'bloodGroup',
  'personalEmail',
  'personalPhone',
  'currentAddress',
  'permanentAddress',
  'emergencyName',
  'emergencyRelation',
  'emergencyPhone',
] as const;
export const REQUIRED_PERSONAL: readonly (typeof JOINING_PERSONAL)[number][] = ['dob', 'gender', 'currentAddress', 'emergencyName', 'emergencyPhone'];

/** Largest file a joiner may upload (as HR documents), and a photo (as profile pictures). */
export const MAX_JOINING_FILE_BYTES = 5_000_000;
export const MAX_JOINING_PHOTO_BYTES = 1_000_000;

/** The link's code: a keyed digest of its id, worked out again whenever it is needed (never stored). */
export const joiningCode = (linkId: string) => keyedDigest(linkId, 'joining-link');
export const joiningCodeMatches = (linkId: string, code: string) => safeEqual(code, joiningCode(linkId));

const siteUrl = () => (process.env.STORIES_SITE_URL || 'https://storymaze.in').replace(/\/$/, '');
/** The address the joiner opens: the website's join page with the organisation, the link and its code. */
export const joiningUrl = (orgId: string, linkId: string) => `${siteUrl()}/join?o=${orgId}&l=${linkId}&c=${joiningCode(linkId)}`;

/** 'Thursday, 31 December 2026' → the plain '31 Dec 2026' a message shows. */
const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** What the link asks for: the ID, bank and pay details collected, and the documents of the person's branch. */
export interface JoiningAsks {
  ids: Partial<Record<IdDetail, Exclude<DetailLevel, 'OFF'>>>;
  documents: Partial<Record<JoiningDocument, Exclude<DetailLevel, 'OFF'>>>;
}

export function asksFrom(settings: { idDetails: Record<IdDetail, DetailLevel>; joiningDocuments: Record<JoiningDocument, DetailLevel> }): JoiningAsks {
  const on = <K extends string>(keys: readonly K[], levels: Record<K, DetailLevel>) =>
    Object.fromEntries(keys.flatMap((k) => (levels[k] && levels[k] !== 'OFF' ? [[k, levels[k]]] : []))) as Partial<Record<K, Exclude<DetailLevel, 'OFF'>>>;
  return { ids: on(ID_DETAILS, settings.idDetails), documents: on(JOINING_DOCUMENTS, settings.joiningDocuments) };
}

/** The status a link is in now: one still open past its last day has expired, whatever it says. */
export function linkStatusNow(link: DocumentSnapshot, now = Date.now()): JoiningLinkStatus {
  const status = link.get('status') as JoiningLinkStatus;
  const expires = link.get('expiresAt') as Timestamp | undefined;
  return OPEN_LINK.includes(status) && expires && expires.toMillis() <= now ? 'EXPIRED' : status;
}

/** The link's state as the People list shows it, kept on the employee record. */
const stateOnRecord = (linkId: string, status: JoiningLinkStatus, expiresOn: string) => ({ linkId, status, expiresOn });

/**
 * Who may send, stop, see and decide a person's joining link: HR who see personal details and change employee records
 * at their branch (accepting writes the details, files documents and replaces the photo, which only employees.edit
 * does elsewhere: review 2026-12-24), never their own.
 */
export const JOINING_RIGHTS = ['employees.privateData', 'employees.edit'] as const;
async function requireJoiningHr(actor: Actor, orgId: string, employee: DocumentSnapshot, tx?: Transaction) {
  const branchId = (employee.get('branchId') as string | null) ?? null;
  for (const right of JOINING_RIGHTS) await requireFor(actor, right, orgId, branchId, tx);
  if (isOwnRecord(actor, employee) && !actor.isSuperAdmin) throw errors.forbidden("You can't send or decide your own joining link. Ask HR or another manager.");
}

/** The person's current link (null: none was ever sent). */
async function currentLink(tx: Transaction, orgId: string, employee: DocumentSnapshot) {
  const linkId = employee.get('joiningLink.linkId') as string | undefined;
  if (!linkId) return null;
  const link = await tx.get(joiningLinkRef(orgId, linkId));
  return link.exists ? link : null;
}

// ---------------------------------------------------------------- send, copy, stop

/** The ways a link may be sent: email to the address on the record, WhatsApp to the mobile on it. */
const ways = { email: z.boolean().default(false), whatsapp: z.boolean().default(false) };

/**
 * Sends a joining link (D144): a new link, which stops the one before if it still worked. By email and/or WhatsApp
 * after the commit (through the notification registry, `joining_link`, with the link sealed on the queued message),
 * or by neither: HR copies it (employees-joiningLink). Refused while a form sent back waits for HR.
 */
export const send = command(
  'employees-joiningSend',
  z.strictObject({ orgId: id, employeeId: id, ...ways }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireJoiningHr(actor, input.orgId, employee, tx);
    const name = employee.get('fullName') as string;
    const status = employee.get('status') as string;
    if (!['DRAFT', 'ONBOARDING', 'ACTIVE'].includes(status)) {
      throw errors.conflict('INVALID_STATE', `${name} is leaving or has left, so a joining link can't be sent.`);
    }
    if (input.email && !employee.get('email')) throw errors.invalid(`There is no email on ${name}'s record. Add it, or send the link by WhatsApp or copy it.`, 'email');
    if (input.whatsapp && !employee.get('phone')) throw errors.invalid(`There is no mobile number on ${name}'s record. Add it, or send the link by email or copy it.`, 'whatsapp');
    const branchId = (employee.get('branchId') as string | null) ?? null;
    const [previous, control] = await Promise.all([currentLink(tx, input.orgId, employee), tx.get(controlRef(input.orgId))]);
    const before = previous ? linkStatusNow(previous) : null;
    if (before === 'SUBMITTED') {
      throw errors.conflict('JOINING_WAITING', `${name} has sent their details back. Accept them or send them back before sending a new link.`);
    }
    const settings = staffSettingsOf(control, branchId);
    const ref = joiningLinksCol(input.orgId).doc();
    // It works to the end of its last day in India, the day the message, the page and the People list show.
    const expiresOn = dateKeyIST(new Date(Date.now() + settings.joiningLinkDays * 86_400_000));
    const expiresAt = endOfDayIST(expiresOn);
    // The link before stops: replaced while it worked, or recorded as expired.
    if (previous && before && OPEN_LINK.includes(before)) {
      tx.update(previous.ref, {
        status: joiningLinkMachine.assert(previous.get('status') as string, 'REVOKED', { action: 'employee.joining.revoke' }),
        revokedAt: FieldValue.serverTimestamp(),
        revokedBy: actor.uid,
        revokeReason: 'Replaced by a new link',
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else if (previous && before === 'EXPIRED' && previous.get('status') !== 'EXPIRED') {
      tx.update(previous.ref, { status: joiningLinkMachine.assert(previous.get('status') as string, 'EXPIRED'), updatedAt: FieldValue.serverTimestamp() });
    }
    tx.create(ref, {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeName: name,
      employeeCode: (employee.get('code') as string | null) ?? null,
      branchId,
      status: joiningLinkMachine.start('SENT'),
      asks: asksFrom(settings),
      expiresAt: Timestamp.fromMillis(expiresAt),
      expiresOn,
      sentBy: actor.uid,
      sentByEmail: actor.email,
      ways: { email: input.email, whatsapp: input.whatsapp },
      submitted: null,
      // Until what was uploaded on it is deleted once it closes (deleteLinkFiles; the hourly expireLinks catches any left).
      filesCleared: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(employee.ref, { joiningLink: { ...stateOnRecord(ref.id, 'SENT', expiresOn), sentAt: new Date().toISOString() }, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'employee.joining.send',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      after: { linkId: ref.id, expiresOn, email: input.email, whatsapp: input.whatsapp, replaced: previous && before && OPEN_LINK.includes(before) ? previous.id : null },
    });
    return {
      linkId: ref.id,
      expiresOn,
      email: input.email,
      whatsapp: input.whatsapp,
      // The link before is closed now, however it closed (replaced, expired, stopped, decided): what was uploaded on it
      // goes (review 2026-12-24: an expired link's ID scans stayed).
      replacedLinkId: previous ? previous.id : null,
    };
  },
  async (result, { orgId }) => {
    if (result.replacedLinkId) await deleteLinkFiles(orgId, result.replacedLinkId);
    if (result.email || result.whatsapp) await sendLink(orgId, result.linkId, { email: result.email, whatsapp: result.whatsapp });
  },
);

/**
 * Queues the link's message on the ways chosen (after the commit; safe to run again: each message has a fixed id, and
 * one already queued is left alone). The link goes sealed (`secretVars`), so the outbox never holds it readable.
 * Records on the link which ways took it, for the screen to say when a way is switched off.
 */
async function sendLink(orgId: string, linkId: string, chosen: { email: boolean; whatsapp: boolean }) {
  const link = await joiningLinkRef(orgId, linkId).get();
  if (!link.exists || !OPEN_LINK.includes(linkStatusNow(link))) return;
  const [employee, org] = await Promise.all([db.doc(`orgs/${orgId}/employees/${link.get('employeeId')}`).get(), db.doc(`orgs/${orgId}`).get()]);
  if (!employee.exists) return;
  const name = employee.get('fullName') as string;
  const base: QueuedMessage = {
    orgId,
    branchId: (link.get('branchId') as string | null) ?? null,
    event: 'joining_link',
    vars: { name, organization_name: String(org.get('name') ?? ''), expires_on: dayText(link.get('expiresOn') as string) },
    secretVars: { link: joiningUrl(orgId, linkId) },
    ref: { employeeId: employee.id, linkId },
  };
  await primeNotifySettings(orgId);
  const plans: { key: QueueChannel; m: QueuedMessage & { id: string } }[] = [];
  if (chosen.email && employee.get('email')) plans.push({ key: 'email', m: { ...base, id: `joining-${linkId}-email`, to: { email: employee.get('email') as string, name } } });
  if (chosen.whatsapp && employee.get('phone')) plans.push({ key: 'whatsapp', m: { ...base, id: `joining-${linkId}-whatsapp`, employeeId: employee.id } });
  const outcome: Record<string, 'QUEUED' | 'OFF'> = {};
  const batch = db.batch();
  for (const { key, m } of plans) {
    const channel = channelQueue(key);
    if (!channel) continue;
    const there = await channel.ref(orgId, m.id).get();
    outcome[key] = there.exists || channel.queue(batch, m) ? 'QUEUED' : 'OFF';
  }
  await batch.commit();
  if (Object.keys(outcome).length) await link.ref.update({ sent: outcome });
}

/**
 * The link to copy (and send some other way) while it works: worked out again, never stored. A query, so no stored
 * result keeps it; each copy is recorded.
 */
export const linkOf = query('employees-joiningLink', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const { employee, link } = await db.runTransaction(
    async (tx) => {
      const employee = await loadEmployee(tx, input.orgId, input.employeeId);
      await requireJoiningHr(actor, input.orgId, employee, tx);
      return { employee, link: await currentLink(tx, input.orgId, employee) };
    },
    { readOnly: true },
  );
  actor.assertDecided();
  if (!link || !OPEN_LINK.includes(linkStatusNow(link))) throw errors.conflict('INVALID_STATE', 'This joining link no longer works. Send a new one.');
  await recordAuditNow(auditCtx(actor), input.orgId, {
    action: 'employee.joining.copy',
    entityType: 'employee',
    entityId: employee.id,
    branchId: (employee.get('branchId') as string | null) ?? null,
    after: { linkId: link.id },
  });
  return { url: joiningUrl(input.orgId, link.id), expiresOn: link.get('expiresOn') as string };
});

/** Stops the person's link while it works (the joiner sees "not available"); what they uploaded is deleted. */
export const revoke = command(
  'employees-joiningRevoke',
  z.strictObject({ orgId: id, employeeId: id }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireJoiningHr(actor, input.orgId, employee, tx);
    const link = await currentLink(tx, input.orgId, employee);
    if (!link) throw errors.notFound('Joining link');
    const now = linkStatusNow(link);
    if (!OPEN_LINK.includes(now)) throw errors.conflict('INVALID_STATE', now === 'SUBMITTED' ? 'The form has been sent already: accept it or send it back.' : 'This joining link no longer works.');
    tx.update(link.ref, {
      status: joiningLinkMachine.assert(link.get('status') as string, 'REVOKED', { action: 'employee.joining.revoke' }),
      revokedAt: FieldValue.serverTimestamp(),
      revokedBy: actor.uid,
      revokeReason: 'Stopped by HR',
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(employee.ref, { 'joiningLink.status': 'REVOKED', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'employee.joining.revoke',
      entityType: 'employee',
      entityId: employee.id,
      branchId: (employee.get('branchId') as string | null) ?? null,
      before: { status: link.get('status') },
      after: { status: 'REVOKED', linkId: link.id },
    });
    return { linkId: link.id };
  },
  async (result, { orgId }) => deleteLinkFiles(orgId, result.linkId),
);

/**
 * Deletes a closed link's uploads (records and files): after a decision, a stop, a replacement or its last day (the
 * maintenance job, expireLinks). Safe to repeat.
 */
export async function deleteLinkFiles(orgId: string, linkId: string) {
  const files = await joiningFilesCol(orgId, linkId).get();
  await Promise.all(
    files.docs.map((f) =>
      bucket()
        .file(f.get('path') as string)
        .delete({ ignoreNotFound: true }),
    ),
  );
  const batch = db.batch();
  for (const f of files.docs) batch.delete(f.ref);
  batch.delete(joiningValuesRef(orgId, linkId));
  await batch.commit();
  // The link itself may be gone (its employee record deleted with it): nothing is left to mark then.
  await joiningLinkRef(orgId, linkId)
    .update({ filesCleared: true })
    .catch((e: unknown) => {
      if ((e as { code?: number }).code !== NOT_FOUND) throw e;
    });
}

/** Firestore's "not found" error code. */
const NOT_FOUND = 5;

/**
 * Records a link that is past its last day as expired (the People list then says so), in its own transaction: the
 * status is read again, so a form sent a moment before is left alone. Then what was uploaded on it is deleted (review
 * 2026-12-24: ID scans stayed on a link left to expire). True if the link has expired.
 */
export async function expireLink(orgId: string, linkId: string, now = Date.now()) {
  const expired = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(joiningLinkRef(orgId, linkId));
    if (!fresh.exists) return false;
    if (fresh.get('status') === 'EXPIRED') return true;
    if (!OPEN_LINK.includes(fresh.get('status') as never) || linkStatusNow(fresh, now) !== 'EXPIRED') return false;
    const employee = await tx.get(db.doc(`orgs/${orgId}/employees/${fresh.get('employeeId')}`));
    tx.update(fresh.ref, { status: joiningLinkMachine.assert(fresh.get('status') as string, 'EXPIRED'), updatedAt: FieldValue.serverTimestamp() });
    if (employee.exists && employee.get('joiningLink.linkId') === linkId) tx.update(employee.ref, { 'joiningLink.status': 'EXPIRED' });
    return true;
  });
  if (expired) await deleteLinkFiles(orgId, linkId);
  return expired;
}

/**
 * Hourly (staffHourly): every link past its last day whose uploads are still kept, in any organisation, is recorded as
 * expired and its uploads deleted, whether or not anyone opened it again. Whatever the People switch: it only deletes
 * what a closed link kept. A form sent back and waiting for HR (SUBMITTED) keeps its files until HR decides.
 */
export async function expireLinks(now = Date.now()) {
  const due = db
    .collectionGroup('joiningLinks')
    .where('status', 'in', [...OPEN_LINK, 'EXPIRED'])
    .where('filesCleared', '==', false)
    .where('expiresAt', '<=', Timestamp.fromMillis(now));
  const swept = await sweep('joiningLinks', due, async (link) => expireLink(link.get('orgId') as string, link.id, now), { concurrency: 4 });
  (swept.failed ? logger.warn : logger.info)(`joining links: ${swept.changed} expired and cleared`, { job: 'joiningLinks', ...swept });
  return { expired: swept.changed, failed: swept.failed };
}

// ---------------------------------------------------------------- what was sent, and HR's decision

/** The numbers a joiner sent (opened from their sealed document). */
export interface JoiningValues {
  pan?: string;
  aadhaar?: string;
  uan?: string;
  esiNumber?: string;
  bank?: BankInput | null;
}

const VALUES_FIELD = 'values';
export const sealValues = (orgId: string, linkId: string, values: JoiningValues) => sealSecret(JSON.stringify(values), joiningValuesRef(orgId, linkId), VALUES_FIELD);
const openValues = (snap: DocumentSnapshot): JoiningValues => {
  const stored = snap.get(VALUES_FIELD);
  return typeof stored === 'string' && stored ? (JSON.parse(openSecret(stored, snap.ref, VALUES_FIELD)) as JoiningValues) : {};
};

/** One uploaded file as HR's screens list it. */
const fileRow = (f: DocumentSnapshot) => ({
  fileId: f.id,
  kind: f.get('kind') as JoiningDocument,
  fileName: f.get('fileName') as string,
  contentType: f.get('contentType') as string,
  size: f.get('size') as number,
});

/**
 * The person's joining link for HR: its status and, once sent back, what the joiner filled in (personal details in
 * full, the numbers by their last four characters only) and the files they uploaded.
 */
export const review = query('employees-joiningReview', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const { link, files } = await db.runTransaction(
    async (tx) => {
      const employee = await loadEmployee(tx, input.orgId, input.employeeId);
      await requireJoiningHr(actor, input.orgId, employee, tx);
      const link = await currentLink(tx, input.orgId, employee);
      return { link, files: link ? await tx.get(joiningFilesCol(input.orgId, link.id)) : null };
    },
    { readOnly: true },
  );
  if (!link) return { link: null };
  const ms = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);
  return {
    link: {
      linkId: link.id,
      status: linkStatusNow(link),
      expiresOn: link.get('expiresOn') as string,
      asks: link.get('asks') as JoiningAsks,
      ways: (link.get('ways') as { email: boolean; whatsapp: boolean } | undefined) ?? { email: false, whatsapp: false },
      sent: (link.get('sent') as Record<string, string> | undefined) ?? null,
      sentByEmail: (link.get('sentByEmail') as string | null) ?? null,
      sentAt: ms(link.get('createdAt')),
      openedAt: ms(link.get('openedAt')),
      submittedAt: ms(link.get('submittedAt')),
      decidedAt: ms(link.get('decidedAt')),
      decidedByEmail: (link.get('decidedByEmail') as string | null) ?? null,
      note: (link.get('note') as string | null) ?? null,
      submitted: (link.get('submitted') as Record<string, unknown> | null) ?? null,
      files: (files?.docs ?? []).map(fileRow),
    },
  };
});

/** Opens one uploaded file for HR (base64, as documents-open), recorded like opening a document. */
export const openFile = query('employees-joiningFile', z.strictObject({ orgId: id, employeeId: id, fileId: id }), async ({ actor, input }) => {
  const { employee, file } = await db.runTransaction(
    async (tx) => {
      const employee = await loadEmployee(tx, input.orgId, input.employeeId);
      await requireJoiningHr(actor, input.orgId, employee, tx);
      const link = await currentLink(tx, input.orgId, employee);
      const file = link ? await tx.get(joiningFilesCol(input.orgId, link.id).doc(input.fileId)) : null;
      if (!file?.exists) throw errors.notFound('File');
      return { employee, file };
    },
    { readOnly: true },
  );
  actor.assertDecided();
  const [bytes] = await getStorage()
    .bucket(file.get('bucket') as string)
    .file(file.get('path') as string)
    .download();
  await recordAuditNow(auditCtx(actor), input.orgId, {
    action: 'employee.joining.openFile',
    entityType: 'employee',
    entityId: employee.id,
    branchId: (employee.get('branchId') as string | null) ?? null,
    after: { fileId: file.id, kind: file.get('kind') },
  });
  return { fileName: file.get('fileName') as string, contentType: file.get('contentType') as string, content: bytes.toString('base64') };
});

/** A copy made before HR's acceptance commits: a document onto the employee's file, or their profile picture. */
interface Copied {
  documents: { fileId: string; documentId: string; kind: JoiningDocument; fileName: string; contentType: string; size: number; storagePath: string; storageBucket: string }[];
  photo: { fileId: string; photoUrl: string; photoPath: string } | null;
}

/** The employee statuses a joining form can be accepted in (review 2026-12-24). */
const ACCEPTING = ['DRAFT', 'ONBOARDING', 'ACTIVE'];

/** Reads what accepting needs, for the step before the transaction and again inside it. */
async function checkAccept(tx: Transaction, actor: Actor, orgId: string, employeeId: string) {
  const employee = await loadEmployee(tx, orgId, employeeId);
  await requireJoiningHr(actor, orgId, employee, tx);
  const link = await currentLink(tx, orgId, employee);
  if (!link) throw errors.notFound('Joining link');
  if (linkStatusNow(link) !== 'SUBMITTED') throw errors.conflict('INVALID_STATE', 'There is no form waiting: the joiner has not sent it, or it was decided already.');
  // Someone leaving or gone keeps their record as it is (as employees-update does): the form can only go back.
  if (!ACCEPTING.includes(employee.get('status') as string)) {
    throw errors.conflict('INVALID_STATE', `${employee.get('fullName')} is leaving or has left, so their details can't be accepted. Send the form back instead.`);
  }
  const [files, values] = await Promise.all([tx.get(joiningFilesCol(orgId, link.id)), tx.get(joiningValuesRef(orgId, link.id))]);
  const opened = openValues(values);
  // A salary account goes onto the record only for someone who may see bank details there.
  if (opened.bank && !(await canFor(actor, 'employees.bank', orgId, (employee.get('branchId') as string | null) ?? null, tx))) {
    throw errors.forbidden('The form has bank details, and you may not see bank details here. Ask HR or Finance to accept it.');
  }
  return { employee, link, files, values, opened };
}

/**
 * HR accepts what the joiner sent (D144): the personal details and numbers go where the profile keeps them (as
 * setPrivate and setBank write them), the photo becomes their profile picture, and each document is filed waiting for
 * verification (by anyone who verifies documents, the accepting person included: they didn't upload it). The joining
 * link's copies are deleted after the commit. The files are copied before the transaction (and the copies deleted if
 * it does not commit), as every upload is.
 */
export const accept = stagedCommand(
  'employees-joiningAccept',
  z.strictObject({ orgId: id, employeeId: id }),
  async ({ actor, input }) => {
    const { files } = await db.runTransaction((tx) => checkAccept(tx, actor, input.orgId, input.employeeId), { readOnly: true });
    const made: StoredFile[] = [];
    const copied: Copied = { documents: [], photo: null };
    try {
      for (const f of files.docs) {
        const [bytes] = await getStorage()
          .bucket(f.get('bucket') as string)
          .file(f.get('path') as string)
          .download();
        const ext = String(f.get('path')).split('.').pop() ?? 'bin';
        const contentType = f.get('contentType') as string;
        if (f.get('kind') === 'photo') {
          const token = randomUUID();
          const file = await storeNew(filePath('employeePhoto', { orgId: input.orgId, employeeId: input.employeeId, file: `${randomUUID()}.${ext}` }), bytes, contentType, {
            cacheControl: 'private, max-age=31536000, immutable',
            metadata: { firebaseStorageDownloadTokens: token },
          });
          made.push(file);
          copied.photo = { fileId: f.id, photoUrl: downloadUrl(file.bucket.name, file.name, token), photoPath: file.name };
        } else {
          const documentId = documentsCol(input.orgId, input.employeeId).doc().id;
          const file = await storeNew(filePath('hrFile', { orgId: input.orgId, employeeId: input.employeeId, file: `${documentId}.${ext}` }), bytes, contentType);
          made.push(file);
          copied.documents.push({
            fileId: f.id,
            documentId,
            kind: f.get('kind') as JoiningDocument,
            fileName: f.get('fileName') as string,
            contentType,
            size: bytes.length,
            storagePath: file.name,
            storageBucket: file.bucket.name,
          });
        }
      }
    } catch (e) {
      await Promise.all(made.map(deleteFile));
      throw e;
    }
    return { value: copied, discard: async () => void (await Promise.all(made.map(deleteFile))) };
  },
  async ({ actor, input, requestId }, tx, copied) => {
    const { employee, link, files, values, opened } = await checkAccept(tx, actor, input.orgId, input.employeeId);
    // The files must be the ones copied: a change since (none is possible once sent, but the check costs nothing).
    const fileIds = new Set(files.docs.map((f) => f.id));
    const copiedIds = [...copied.documents.map((d) => d.fileId), ...(copied.photo ? [copied.photo.fileId] : [])];
    if (copiedIds.length !== fileIds.size || copiedIds.some((f) => !fileIds.has(f))) throw errors.conflict('RETRY', 'Something changed while this was saved. Please try again.');
    const kinds = [...new Set(copied.documents.map((d) => d.kind))];
    const types = await Promise.all(kinds.map((k) => tx.get(typeRef(input.orgId, k))));
    const typeOf = new Map(kinds.map((k, i) => [k, types[i].exists ? (types[i].data() as DocumentType) : DEFAULT_DOCUMENT_TYPES[k]]));
    const reads = await readPrivate(tx, input.orgId, employee.id);
    const bankBefore = opened.bank ? await hasBank(tx, input.orgId, employee.id) : false;
    const profileBefore = await tx.get(profileRef(input.orgId, employee.id));
    const submitted = (link.get('submitted') as Record<string, string> | null) ?? {};
    const branchId = (employee.get('branchId') as string | null) ?? null;

    // Writes.
    // Only what the joiner filled in: a field left empty keeps what the record already has (writePrivate writes the
    // keys it is given, and a number given as '' keeps the one on file).
    const details = Object.fromEntries([
      ...JOINING_PERSONAL.flatMap((k) => (typeof submitted[k] === 'string' && submitted[k] !== '' ? [[k, submitted[k]]] : [])),
      ['pan', opened.pan ?? ''],
      ['aadhaar', opened.aadhaar ?? ''],
      ['uan', opened.uan ?? ''],
      ['esiNumber', opened.esiNumber ?? ''],
    ]) as PrivateInput;
    const written = writePrivate(tx, actor, input.orgId, employee.id, reads, details);
    const masked = opened.bank ? writeBank(tx, actor, input.orgId, employee.id, opened.bank) : null;
    const previousPhoto = copied.photo ? ((employee.get('photoPath') as string | null | undefined) ?? null) : null;
    const picture = copied.photo ? { photoUrl: copied.photo.photoUrl, photoPath: copied.photo.photoPath } : {};
    const profileAfter = { ...profileBefore.data(), ...written.after, ...(masked ? { bank: masked } : {}) };
    const ticks = checklistTicks(
      employee,
      [...(written.full.pan ? ['pan'] : []), ...(written.emergency ? ['emergency-contact'] : []), ...(masked ? ['bank'] : []), ...(copied.photo ? ['photo'] : [])],
      actor.email ?? actor.uid,
    );
    tx.update(employee.ref, {
      ...picture,
      ...employeeFacts({ ...employee.data(), ...picture }, profileAfter),
      ...(ticks ?? {}),
      'joiningLink.status': 'ACCEPTED',
      updatedAt: FieldValue.serverTimestamp(),
    });
    for (const d of copied.documents) {
      const type = typeOf.get(d.kind);
      tx.create(documentsCol(input.orgId, employee.id).doc(d.documentId), {
        orgId: input.orgId,
        employeeId: employee.id,
        employeeName: employee.get('fullName'),
        employeeCode: employee.get('code'),
        employeeUid: employee.get('uid') ?? null,
        branchId,
        typeId: d.kind,
        typeName: type?.name ?? d.kind,
        category: type?.category ?? 'OTHER',
        fileName: d.fileName,
        contentType: d.contentType,
        size: d.size,
        storagePath: d.storagePath,
        storageBucket: d.storageBucket,
        number: '',
        issuedOn: null,
        expiresOn: null,
        status: hrDocumentMachine.start('PENDING'),
        // Uploaded by the joiner on their link: nobody at StoryMaze uploaded it, so anyone who verifies documents may.
        uploadedBy: 'joining-link',
        uploadedByEmail: null,
        selfUploaded: true,
        joiningLinkId: link.id,
        verifiedBy: null,
        verifiedByEmail: null,
        verifiedAt: null,
        rejectReason: null,
        uploadedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    tx.update(link.ref, {
      status: joiningLinkMachine.assert(link.get('status') as string, 'ACCEPTED', { action: 'employee.joining.accept' }),
      decidedAt: FieldValue.serverTimestamp(),
      decidedBy: actor.uid,
      decidedByEmail: actor.email,
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (values.exists) tx.delete(values.ref);
    for (const f of files.docs) tx.delete(f.ref);
    addHistory(tx, actor, input.orgId, employee.id, {
      type: 'DETAILS',
      effectiveDate: dateKeyIST(new Date()),
      changes: { joiningDetails: { from: null, to: 'accepted' } },
      note: 'Details and documents from the joining link accepted',
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'employee.joining.accept',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      // Which details and documents went onto the record, never the details themselves.
      after: { linkId: link.id, fields: written.fields, bank: !!masked, bankReplaced: bankBefore && !!masked, photo: !!copied.photo, documents: copied.documents.map((d) => d.kind) },
    });
    return {
      employeeId: employee.id,
      linkId: link.id,
      documents: copied.documents.length,
      // The joiner's uploads, deleted once this has committed (the copies stay).
      oldPaths: [...files.docs.map((f) => f.get('path') as string), ...(previousPhoto && previousPhoto !== copied.photo?.photoPath ? [previousPhoto] : [])],
    };
  },
  async ({ oldPaths }) => {
    await Promise.all(oldPaths.map((p) => bucket().file(p).delete({ ignoreNotFound: true })));
  },
);

/**
 * HR sends the form back (D144): nothing goes onto the record, what the joiner sent is deleted, and the note says why
 * (for the record: the joiner has no sign-in to be told). HR sends a new link to have it filled in again.
 */
export const returnIt = command(
  'employees-joiningReturn',
  z.strictObject({ orgId: id, employeeId: id, note: reason }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireJoiningHr(actor, input.orgId, employee, tx);
    const link = await currentLink(tx, input.orgId, employee);
    if (!link) throw errors.notFound('Joining link');
    if (linkStatusNow(link) !== 'SUBMITTED') throw errors.conflict('INVALID_STATE', 'There is no form waiting: the joiner has not sent it, or it was decided already.');
    tx.update(link.ref, {
      status: joiningLinkMachine.assert(link.get('status') as string, 'RETURNED', { action: 'employee.joining.return' }),
      note: input.note,
      submitted: null,
      decidedAt: FieldValue.serverTimestamp(),
      decidedBy: actor.uid,
      decidedByEmail: actor.email,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(employee.ref, { 'joiningLink.status': 'RETURNED', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'employee.joining.return',
      entityType: 'employee',
      entityId: employee.id,
      branchId: (employee.get('branchId') as string | null) ?? null,
      before: { status: 'SUBMITTED' },
      after: { status: 'RETURNED', linkId: link.id },
      reason: input.note,
    });
    return { linkId: link.id };
  },
  async (result, { orgId }) => deleteLinkFiles(orgId, result.linkId),
);

// ---------------------------------------------------------------- for the public page (joiningPublic.ts)

/** Tells whoever sent the link, and HR who may decide it at the person's branch (JOINING_RIGHTS), that the form came back. */
export async function tellSubmitted(orgId: string, link: DocumentSnapshot) {
  const branchId = (link.get('branchId') as string | null) ?? null;
  const holders = (right: (typeof JOINING_RIGHTS)[number]) => (branchId ? holdersAt(orgId, branchId, right) : holdersInOrg(orgId, right));
  const [seers, editors] = await Promise.all(JOINING_RIGHTS.map(holders));
  const hr = seers.filter((uid) => editors.includes(uid));
  const people = new Set([...(link.get('sentBy') ? [link.get('sentBy') as string] : []), ...hr]);
  const name = link.get('employeeName') as string;
  await notifyNew(
    [...people].map((uid) => ({
      uid,
      notice: {
        orgId,
        kind: 'joining.submitted' as const,
        title: `${name} sent their joining details`,
        body: 'Check them on their profile and accept them, or send them back.',
        link: `${LINKS.employee}/${link.get('employeeId')}`,
        key: `joining-submitted-${link.id}`,
        branchId,
      },
    })),
  );
}
