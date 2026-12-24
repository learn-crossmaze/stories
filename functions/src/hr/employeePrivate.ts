import { randomUUID } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { bucket, downloadUrl, IMAGE_TYPES } from '../catalogue/covers.js';
import { aadhaarInput } from '../core/aadhaar.js';
import { recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id, name } from '../core/schemas.js';
import { auditCtx, date, optionalEmail, phone } from './common.js';
import { canFor, type ChecklistItem, employeeFacts, idsRef, isOwnRecord, LAST4_FIELD, loadEmployee, profileRef, requireFor, STATUTORY_IDS, statutoryIds } from './model.js';
import { deleteFile, stagedCommand, storeNew } from './staged.js';

/**
 * An employee's private details (docs/HRMS.md §6): personal details and the last four characters of each statutory
 * number (orgs/{o}/employees/{e}/private/profile), the full PAN, UAN and ESI numbers, Aadhaar and bank account
 * (private/ids, private/aadhaar, private/bank: no client reads them, shown through audited queries), and the profile
 * picture.
 */

const bankRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/employees/${employeeId}/private/bank`);
const aadhaarRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/employees/${employeeId}/private/aadhaar`);

/**
 * Self-onboarding: people fill in their own personal details and, once, their
 * salary account (a later change goes through HR, so a taken-over sign-in
 * can't redirect salary). Otherwise the HR permission is needed. Returns
 * whether the caller is the employee.
 */
async function requireSelfOr(actor: Actor, perm: 'employees.privateData' | 'employees.bank' | 'employees.edit', orgId: string, snap: DocumentSnapshot, tx: Transaction) {
  if (snap.get('status') !== 'OFFBOARDED' && isOwnRecord(actor, snap)) return true;
  await requireFor(actor, perm, orgId, snap.get('branchId'), tx);
  return false;
}

/** While joining, ticks the checklist items the details now cover (HR can still untick them). */
export function checklistTicks(snap: DocumentSnapshot, keys: string[], by: string): { onboarding: ChecklistItem[] } | null {
  if (snap.get('status') !== 'ONBOARDING' || !keys.length) return null;
  const items = (snap.get('onboarding') ?? []) as ChecklistItem[];
  if (!items.some((i) => keys.includes(i.key) && !i.done)) return null;
  const at = new Date().toISOString();
  return { onboarding: items.map((i) => (keys.includes(i.key) && !i.done ? { ...i, done: true, doneBy: by, doneAt: at } : i)) };
}

export function tickFromDetails(tx: Transaction, snap: DocumentSnapshot, keys: string[], by: string) {
  const ticks = checklistTicks(snap, keys, by);
  if (ticks) tx.update(snap.ref, { ...ticks, updatedAt: FieldValue.serverTimestamp() });
}

const pan = z
  .union([
    z.literal(''),
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'must be a valid PAN (ABCDE1234F)'),
  ])
  .default('');
const text = (max: number) => z.string().trim().max(max).default('');

const uan = z
  .union([
    z.literal(''),
    z
      .string()
      .trim()
      .regex(/^\d{12}$/, 'must be 12 digits'),
  ])
  .default('');
const esiNumber = z
  .union([
    z.literal(''),
    z
      .string()
      .trim()
      .regex(/^\d{10,17}$/, 'must be 10–17 digits'),
  ])
  .default('');

/**
 * The personal and statutory details a form takes (setPrivate, and a joining link's form, hr/joining.ts). A number
 * left '' keeps the one on file, as for Aadhaar (2026-12-24): screens show only the last four characters, so a form
 * sent back unchanged must not clear what it never showed. private/ids holds the full numbers.
 */
export const privateFields = {
  dob: z.union([z.literal(''), date]).default(''),
  gender: z.enum(['', 'FEMALE', 'MALE', 'OTHER']).default(''),
  bloodGroup: text(4),
  personalEmail: optionalEmail,
  personalPhone: phone,
  currentAddress: text(300),
  permanentAddress: text(300),
  emergencyName: text(80),
  emergencyRelation: text(40),
  emergencyPhone: phone,
  pan,
  /** '' keeps the Aadhaar number on file; only its last four digits are readable (private/aadhaar holds it). */
  aadhaar: aadhaarInput,
  uan,
  esiNumber,
};
const privateSchema = z.strictObject(privateFields);
export type PrivateInput = z.infer<typeof privateSchema>;

/** The salary account a form takes (setBank, and a joining link's form). */
export const bankFields = {
  accountHolder: name,
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{9,18}$/, 'must be 9–18 digits'),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'must be a valid IFSC (e.g. HDFC0001234)'),
  bankName: name,
};
export type BankInput = { accountHolder: string; accountNumber: string; ifsc: string; bankName: string };

/** What writing the personal and statutory details needs read first (before any write of the transaction). */
export const readPrivate = (tx: Transaction, orgId: string, employeeId: string) => Promise.all([tx.get(profileRef(orgId, employeeId)), tx.get(idsRef(orgId, employeeId))]);

/**
 * Writes the personal and statutory details (writes only): the full numbers to private/ids and private/aadhaar, the
 * rest and the last four characters to private/profile. Returns the profile as it is after (for `employeeFacts`), the
 * personal fields given, the numbers given and the full numbers now on file.
 */
export function writePrivate(tx: Transaction, actor: Actor, orgId: string, employeeId: string, [before, idsBefore]: [DocumentSnapshot, DocumentSnapshot], input: PrivateInput) {
  const { aadhaar, pan, uan, esiNumber, ...profile } = input;
  const given = { pan, uan, esiNumber };
  const ids = STATUTORY_IDS.filter((k) => given[k] !== '');
  // Moving a profile written before the numbers were kept apart: whatever it still holds goes to private/ids too.
  const held = statutoryIds(idsBefore, before);
  const full = Object.fromEntries(STATUTORY_IDS.map((k) => [k, given[k] || held[k]]).filter(([, v]) => v)) as Record<string, string>;
  const tails = Object.fromEntries(Object.entries(full).map(([k, v]) => [LAST4_FIELD[k as keyof typeof LAST4_FIELD], v.slice(-4)]));
  const changes = { ...profile, ...tails, ...(aadhaar ? { aadhaarLast4: aadhaar.slice(-4) } : {}) };
  if (aadhaar) tx.set(aadhaarRef(orgId, employeeId), { number: aadhaar, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  if (Object.keys(full).length) tx.set(idsRef(orgId, employeeId), { ...full, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  const cleared = Object.fromEntries(STATUTORY_IDS.filter((k) => before.get(k) !== undefined).map((k) => [k, FieldValue.delete()]));
  tx.set(profileRef(orgId, employeeId), { ...changes, ...cleared, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  const kept = Object.fromEntries(Object.entries(before.data() ?? {}).filter(([k]) => !(STATUTORY_IDS as readonly string[]).includes(k)));
  return {
    after: { ...kept, ...changes } as Record<string, unknown>,
    fields: [...Object.keys(profile).filter((k) => (profile as Record<string, string>)[k] !== ''), ...ids, ...(aadhaar ? ['aadhaar'] : [])],
    full,
    emergency: !!(profile.emergencyName && profile.emergencyPhone),
  };
}

/** Writes the salary account (writes only): the full number to private/bank, the rest masked on private/profile. */
export function writeBank(tx: Transaction, actor: Actor, orgId: string, employeeId: string, bank: BankInput) {
  const masked = { accountHolder: bank.accountHolder, bankName: bank.bankName, ifsc: bank.ifsc, last4: bank.accountNumber.slice(-4) };
  tx.set(bankRef(orgId, employeeId), { ...bank, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  tx.set(profileRef(orgId, employeeId), { bank: masked, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return masked;
}

/** Whether a salary account is on file (read before any write). */
export const hasBank = async (tx: Transaction, orgId: string, employeeId: string) => (await tx.get(bankRef(orgId, employeeId))).exists;

/** Personal and statutory details (orgs/{o}/employees/{e}/private/profile). */
export const setPrivate = command('employees-setPrivate', z.strictObject({ orgId: id, employeeId: id, ...privateFields }), async ({ actor, input, requestId }, tx) => {
  const snap = await loadEmployee(tx, input.orgId, input.employeeId);
  const self = await requireSelfOr(actor, 'employees.privateData', input.orgId, snap, tx);
  const { orgId, employeeId, ...details } = input;
  const reads = await readPrivate(tx, orgId, employeeId);
  const written = writePrivate(tx, actor, orgId, employeeId, reads, details);
  // The birthday and missing-details lists' fields on the record (the day and month of birth, never the year).
  tx.update(snap.ref, employeeFacts(snap.data() ?? {}, written.after));
  tickFromDetails(tx, snap, [...(written.full.pan ? ['pan'] : []), ...(written.emergency ? ['emergency-contact'] : [])], actor.email ?? actor.uid);
  // The audit trail records that personal data changed, not the data itself.
  recordAudit(tx, auditCtx(actor, requestId), orgId, {
    action: 'employee.setPrivate',
    entityType: 'employee',
    entityId: employeeId,
    branchId: snap.get('branchId'),
    after: { fields: written.fields, self },
  });
  return { employeeId };
});

/** Largest profile picture accepted; the console shrinks photos to ~50 KB before sending. */
export const MAX_PHOTO_BYTES = 1_000_000;

/**
 * Sets (image: base64 JPEG/PNG/WebP) or removes (image: null) an employee's
 * profile picture: the person themselves (self-service) or HR who may edit
 * employees at the branch. Stored at employee-photos/{orgId}/{employeeId}/…
 * under a random name (uploaded before the transaction, deleted if the change
 * does not commit) and shown through a download-token URL on the employee
 * record; the old file is deleted once the change commits. While joining, it
 * ticks "Photo collected".
 */
export const setPhoto = stagedCommand(
  'employees-setPhoto',
  z.strictObject({
    orgId: id,
    employeeId: id,
    image: z
      .string()
      .max(Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 4)
      .nullable(),
  }),
  async ({ actor, input }) => {
    // Checked first, also for a removal that stages nothing: a step before the transaction must decide who is asking.
    await db.runTransaction(async (tx) => requireSelfOr(actor, 'employees.edit', input.orgId, await loadEmployee(tx, input.orgId, input.employeeId), tx), { readOnly: true });
    if (input.image === null) return { value: null, discard: async () => {} };
    const bytes = Buffer.from(input.image, 'base64');
    const kind = IMAGE_TYPES.find((t) => t.matches(bytes));
    if (!kind) throw errors.invalid('The photo must be a JPEG, PNG or WebP image.');
    if (bytes.length > MAX_PHOTO_BYTES) throw errors.invalid('The photo is too large (1 MB at most).');
    const token = randomUUID();
    const file = await storeNew(filePath('employeePhoto', { orgId: input.orgId, employeeId: input.employeeId, file: `${randomUUID()}.${kind.ext}` }), bytes, kind.type, {
      cacheControl: 'private, max-age=31536000, immutable',
      metadata: { firebaseStorageDownloadTokens: token },
    });
    return { value: { photoUrl: downloadUrl(file.bucket.name, file.name, token), photoPath: file.name }, discard: () => deleteFile(file) };
  },
  async ({ actor, input, requestId }, tx, photo) => {
    const snap = await loadEmployee(tx, input.orgId, input.employeeId);
    const self = await requireSelfOr(actor, 'employees.edit', input.orgId, snap, tx);
    const previousPath = (snap.get('photoPath') as string | undefined) ?? null;
    if (!photo && !previousPath) return { employeeId: input.employeeId, photoUrl: null, previousPath: null };
    const profile = await tx.get(profileRef(input.orgId, input.employeeId));
    const picture = { photoUrl: photo?.photoUrl ?? null, photoPath: photo?.photoPath ?? null };
    tx.update(snap.ref, {
      ...picture,
      ...employeeFacts({ ...snap.data(), ...picture }, profile.data()),
      ...(photo ? checklistTicks(snap, ['photo'], actor.email ?? actor.uid) : null),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: photo ? 'employee.photo.set' : 'employee.photo.remove',
      entityType: 'employee',
      entityId: input.employeeId,
      branchId: snap.get('branchId'),
      after: { self },
    });
    return { employeeId: input.employeeId, photoUrl: photo?.photoUrl ?? null, previousPath: previousPath === photo?.photoPath ? null : previousPath };
  },
  async ({ previousPath }) => {
    if (previousPath) await bucket().file(previousPath).delete({ ignoreNotFound: true });
  },
);

/**
 * Shows the full Aadhaar number to HR with access to personal data, or to the
 * employee, and records that they did. A query, not a command: a command's
 * result is kept for replays, which would keep the number too.
 */
export const revealAadhaar = query('employees-revealAadhaar', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const { employee, doc } = await db.runTransaction(async (tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireSelfOr(actor, 'employees.privateData', input.orgId, employee, tx);
    return { employee, doc: await tx.get(aadhaarRef(input.orgId, input.employeeId)) };
  });
  actor.assertDecided();
  if (!doc.exists) throw errors.notFound('Aadhaar number');
  await recordAuditNow(auditCtx(actor), input.orgId, { action: 'employee.revealAadhaar', entityType: 'employee', entityId: input.employeeId, branchId: employee.get('branchId') ?? null });
  return { aadhaar: doc.get('number') as string };
});

/**
 * "Show the values" on the profile's Identity, bank & pay tab (docs/HRMS.md §6): the full PAN, Aadhaar, UAN and ESI
 * numbers to HR with access to personal data, or to the employee, and the full account number too to those who may
 * see bank details; every reveal is recorded with the numbers it showed (never the numbers themselves). A query, like
 * revealAadhaar, so no replay record keeps them.
 */
export const revealIds = query('employees-revealIds', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const { employee, ids, profile, aadhaar, bank } = await db.runTransaction(async (tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireSelfOr(actor, 'employees.privateData', input.orgId, employee, tx);
    const seesBank = await canFor(actor, 'employees.bank', input.orgId, employee.get('branchId') ?? null, tx);
    const [ids, profile, aadhaar, bank] = await Promise.all([
      tx.get(idsRef(input.orgId, input.employeeId)),
      tx.get(profileRef(input.orgId, input.employeeId)),
      tx.get(aadhaarRef(input.orgId, input.employeeId)),
      seesBank ? tx.get(bankRef(input.orgId, input.employeeId)) : null,
    ]);
    return { employee, ids, profile, aadhaar, bank };
  });
  actor.assertDecided();
  const values = {
    ...statutoryIds(ids, profile),
    aadhaar: (aadhaar.get('number') as string | undefined) ?? null,
    accountNumber: (bank?.get('accountNumber') as string | undefined) ?? null,
  };
  const shown = Object.entries(values)
    .filter(([, v]) => v)
    .map(([k]) => k);
  if (!shown.length) throw errors.notFound('Identity numbers');
  await recordAuditNow(auditCtx(actor), input.orgId, {
    action: 'employee.revealIds',
    entityType: 'employee',
    entityId: input.employeeId,
    branchId: employee.get('branchId') ?? null,
    after: { fields: shown },
  });
  return values;
});

/**
 * Salary account. The full number is kept in private/bank (no client can read
 * it); the profile shows it masked, and revealing it is audited.
 */
export const setBank = command('employees-setBank', z.strictObject({ orgId: id, employeeId: id, ...bankFields }), async ({ actor, input, requestId }, tx) => {
  const snap = await loadEmployee(tx, input.orgId, input.employeeId);
  const self = await requireSelfOr(actor, 'employees.bank', input.orgId, snap, tx);
  if (self && (await hasBank(tx, input.orgId, input.employeeId))) {
    throw errors.conflict('BANK_ON_FILE', 'Your salary account is already recorded. Ask HR to change it.');
  }
  const { orgId, employeeId, ...bank } = input;
  const profile = await tx.get(profileRef(orgId, employeeId));
  const masked = writeBank(tx, actor, orgId, employeeId, bank);
  tx.update(snap.ref, employeeFacts(snap.data() ?? {}, { ...profile.data(), bank: masked }));
  tickFromDetails(tx, snap, ['bank'], actor.email ?? actor.uid);
  recordAudit(tx, auditCtx(actor, requestId), orgId, { action: 'employee.setBank', entityType: 'employee', entityId: employeeId, branchId: snap.get('branchId'), after: { ...masked, self } });
  return { employeeId };
});

/** Shows the full account number to someone allowed to see it, and records that they did. A query, like revealAadhaar. */
export const revealBank = query('employees-revealBank', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const { employee, bank } = await db.runTransaction(async (tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireFor(actor, 'employees.bank', input.orgId, employee.get('branchId'), tx);
    return { employee, bank: await tx.get(bankRef(input.orgId, input.employeeId)) };
  });
  actor.assertDecided();
  if (!bank.exists) throw errors.notFound('Bank account');
  await recordAuditNow(auditCtx(actor), input.orgId, { action: 'employee.revealBank', entityType: 'employee', entityId: input.employeeId, branchId: employee.get('branchId') ?? null });
  return { accountNumber: bank.get('accountNumber') as string };
});
