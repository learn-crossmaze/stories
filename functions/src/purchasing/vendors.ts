// Vendors (docs/PURCHASING.md §2): the organization's list of who it buys from, for every branch. Those who manage
// purchasing for all branches add and change them; everyone who sees purchasing picks from them (by name and terms;
// the contact and bank details are for those who see purchasing for all branches). No two vendors share a
// GSTIN, a PAN or a phone number (index documents made in the same transaction, `vendorKeys`). The bank account is
// sealed (core/secrets.ts, D23): screens and the audit log see only its last 4 digits. Its documents (a cancelled
// cheque, the PAN card, the GST certificate) are kept privately in Storage, one record each under the vendor.
import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { address, id } from '../core/schemas.js';
import { sealSecret } from '../core/secrets.js';
import { saveFile } from '../core/storage.js';
import { discardFile, placeIsFree, readStored, readUpload, savedAs, type StoredFile, storedFile, upload } from '../core/uploads.js';
import { VENDOR_STATUSES, vendorMachine, type VendorStatus } from '../machines/purchasing.js';
import {
  gstinValid,
  MAX_TAGS,
  PAN_RE,
  panOfGstin,
  PAYMENT_TERMS_MAX,
  personOf,
  phoneKey,
  todayIST,
  type Vendor,
  type VendorBank,
  VENDOR_DOC_KINDS,
  vendorDocsCol,
  vendorKeyRef,
  vendorsCol,
  vendorSummary,
  vendorView,
} from './model.js';

const emailOrNone = z
  .string()
  .trim()
  .toLowerCase()
  .max(120)
  .refine((v) => v === '' || z.email().safeParse(v).success, 'must be an email address, like orders@vendor.in');

const saveSchema = z.strictObject({
  orgId: id,
  /** A vendor to change; null for a new one. */
  vendorId: id.nullable().default(null),
  name: z.string().trim().min(2, 'Enter the vendor’s name.').max(100),
  contactName: z.string().trim().max(80).default(''),
  phone: z.string().trim().min(8, 'Enter a phone number with its area code.').max(20),
  email: emailOrNone.default(''),
  gstin: z.string().trim().toUpperCase().max(15).default(''),
  address: address.nullable().default(null),
  paymentTermsDays: z.number().int('must be a whole number of days').min(0).max(PAYMENT_TERMS_MAX).default(30),
  bank: z
    .strictObject({
      accountName: z.string().trim().min(2, 'Enter the name on the account.').max(80),
      bankName: z.string().trim().min(2, 'Enter the bank’s name.').max(80),
      ifsc: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'must be an IFSC like HDFC0001234'),
      /** Empty: keep the account number saved. */
      accountNumber: z
        .string()
        .trim()
        .regex(/^\d{6,18}$/, 'must be 6 to 18 digits')
        .or(z.literal(''))
        .default(''),
    })
    .nullable()
    .default(null),
  notes: z.string().trim().max(500).default(''),
  /** Its PAN: needed for a new vendor (not for a non-resident without one). Left out by an older console: kept. */
  pan: z.string().trim().toUpperCase().max(10).optional(),
  nri: z.boolean().optional(),
  /** Its bills need a purchase order (one without needs a reason). */
  poRequired: z.boolean().optional(),
  /** What work it does, to find it by ("Books", "Repairs"). */
  tags: z.array(z.string().trim().min(1).max(40)).max(MAX_TAGS, `At most ${MAX_TAGS} tags.`).optional(),
});

/** The keys that make a vendor unique: its GSTIN and PAN (when it has them) and its phone number. */
const keysOf = (v: { gstin: string | null; phone: string; pan?: string | null }) => [...(v.gstin ? [`gstin:${v.gstin}`] : []), ...(v.pan ? [`pan:${v.pan}`] : []), `phone:${phoneKey(v.phone)}`];
const keyField = (key: string) => (key.startsWith('gstin:') ? 'gstin' : key.startsWith('pan:') ? 'pan' : 'phone');
const keyWords = { gstin: 'GSTIN', pan: 'PAN', phone: 'phone number' } as const;

/**
 * Adds a vendor or changes one. Refused when another vendor has the same GSTIN or phone number (`DUPLICATE_VENDOR`, at
 * the field), and for a GSTIN that isn't well formed. The bank account number is sealed; left empty on a change, the
 * one saved stays.
 */
export const save = command('vendors-save', saveSchema, async ({ actor, input, requestId }, tx) => {
  // A vendor is the organization's, for every branch: those who manage purchasing for all branches keep the list.
  await actor.require('purchasing.manage', input.orgId, ALL_BRANCHES, tx);
  const ref = input.vendorId ? vendorsCol(input.orgId).doc(input.vendorId) : vendorsCol(input.orgId).doc();
  const phone = phoneKey(input.phone);
  if (!phone) throw errors.invalid('Enter a phone number with its area code, like 98765 43210 or 080 2345 6789.', 'phone');
  const gstin = input.gstin || null;
  if (gstin && !gstinValid(gstin)) throw errors.invalid('This GSTIN isn’t right: check each of its 15 characters.', 'gstin');
  const existing = input.vendorId ? await tx.get(ref) : null;
  if (existing && !existing.exists) throw errors.notFound('Vendor');
  const was = existing?.exists ? (existing.data() as Vendor) : null;
  const nri = input.nri ?? was?.nri ?? false;
  const poRequired = input.poRequired ?? was?.poRequired ?? false;
  const tags = [...new Set(input.tags ?? was?.tags ?? [])];
  const pan = input.pan === undefined ? (was?.pan ?? null) : input.pan || null;
  if (pan && !PAN_RE.test(pan)) throw errors.invalid('A PAN is five letters, four digits and a letter, like AAAPL1234C.', 'pan');
  // A new vendor needs its PAN (TDS on its payments goes against it); a non-resident may have none. One added before
  // PANs were asked for keeps going without one, listed under "Details missing".
  if (!pan && !nri && (!was || was.pan)) throw errors.invalid('Enter the vendor’s PAN.', 'pan');
  if (pan && gstin && panOfGstin(gstin) !== pan) throw errors.invalid('The GSTIN carries the PAN in its 3rd to 12th characters, and this one doesn’t match the PAN.', 'gstin');
  const keys = keysOf({ gstin, phone, pan });
  const keySnaps = await Promise.all(keys.map((k) => tx.get(vendorKeyRef(input.orgId, k))));
  keySnaps.forEach((k, i) => {
    if (k.exists && k.get('vendorId') !== ref.id) {
      const field = keyField(keys[i]);
      throw errors.conflict('DUPLICATE_VENDOR', `${k.get('name') as string} already has this ${keyWords[field]}. Open that vendor instead.`, field);
    }
  });

  let bank: VendorBank | null = null;
  if (input.bank) {
    const keep = !input.bank.accountNumber && was?.bank;
    if (!input.bank.accountNumber && !keep) throw errors.invalid('Enter the account number.', 'bank.accountNumber');
    bank = {
      accountName: input.bank.accountName,
      bankName: input.bank.bankName,
      ifsc: input.bank.ifsc,
      last4: keep ? was.bank!.last4 : input.bank.accountNumber.slice(-4),
      account: keep ? was.bank!.account : sealSecret(input.bank.accountNumber, ref, 'bank.account'),
    };
  }
  const fields = {
    name: input.name,
    nameLower: input.name.toLowerCase(),
    contactName: input.contactName,
    phone: input.phone,
    email: input.email,
    gstin,
    address: input.address,
    paymentTermsDays: input.paymentTermsDays,
    bank,
    notes: input.notes,
    pan,
    nri,
    poRequired,
    tags,
    updatedAt: FieldValue.serverTimestamp(),
  };
  // The index of keys follows the vendor: old ones go, new ones are made (each refused above if another has it).
  const oldKeys = was ? keysOf(was) : [];
  for (const k of oldKeys.filter((k) => !keys.includes(k))) tx.delete(vendorKeyRef(input.orgId, k));
  keys.forEach((k, i) => {
    if (!keySnaps[i].exists) tx.create(vendorKeyRef(input.orgId, k), { vendorId: ref.id, name: input.name });
    else if (keySnaps[i].get('name') !== input.name) tx.update(vendorKeyRef(input.orgId, k), { name: input.name });
  });
  if (was) tx.update(ref, fields);
  else tx.create(ref, { ...fields, status: vendorMachine.start('ACTIVE'), createdBy: personOf(actor), createdAt: FieldValue.serverTimestamp() });

  // What the log keeps: never the account number, only whether it changed and its last digits.
  const shown = (v: Pick<Vendor, 'name' | 'phone' | 'email' | 'gstin' | 'paymentTermsDays' | 'pan' | 'nri' | 'poRequired' | 'tags'> & { bank: Pick<VendorBank, 'ifsc' | 'last4'> | null }) => ({
    name: v.name,
    phone: v.phone,
    email: v.email,
    gstin: v.gstin,
    pan: v.pan ?? null,
    nri: v.nri ?? false,
    poRequired: v.poRequired ?? false,
    tags: v.tags ?? [],
    paymentTermsDays: v.paymentTermsDays,
    bank: v.bank ? `${v.bank.ifsc} ••••${v.bank.last4}` : null,
  });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: was ? 'vendor.update' : 'vendor.create',
    entityType: 'vendor',
    entityId: ref.id,
    branchId: null,
    before: was ? shown(was) : null,
    after: { ...shown({ ...fields, bank }), bankChanged: !!input.bank?.accountNumber || (!!was?.bank && !bank) },
  });
  return { vendorId: ref.id };
});

/** Makes a vendor inactive (new orders can't name it) or active again. */
export const setStatus = command('vendors-setStatus', z.strictObject({ orgId: id, vendorId: id, status: z.enum(VENDOR_STATUSES) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('purchasing.manage', input.orgId, ALL_BRANCHES, tx);
  const snap = await tx.get(vendorsCol(input.orgId).doc(input.vendorId));
  if (!snap.exists) throw errors.notFound('Vendor');
  const from = snap.get('status') as VendorStatus;
  if (from === input.status) return { vendorId: snap.id, status: from };
  const status = vendorMachine.assert(from, input.status);
  tx.update(snap.ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: status === 'INACTIVE' ? 'vendor.deactivate' : 'vendor.activate',
    entityType: 'vendor',
    entityId: snap.id,
    branchId: null,
    before: { status: from },
    after: { status },
  });
  return { vendorId: snap.id, status };
});

/**
 * Who may see the vendors, and how much: anyone who sees purchasing at some branch picks from them (their name, status
 * and payment terms); a vendor belongs to no branch, so its contact, address, GSTIN and bank details are for those who
 * see purchasing for all branches, or keep the list (D52).
 */
async function viewerOf(actor: Actor, orgId: string) {
  const { perms } = await actor.permissions(orgId);
  if (!perms.has('purchasing.view')) throw errors.forbidden();
  const [canManage, allBranches] = await Promise.all([
    perms.has('purchasing.manage') ? actor.can('purchasing.manage', orgId, ALL_BRANCHES) : Promise.resolve(false),
    actor.can('purchasing.view', orgId, ALL_BRANCHES),
  ]);
  return { canManage, details: canManage || allBranches };
}

/** The organization's vendors by name: those in use, or all. */
export const list = query('vendors-list', z.strictObject({ orgId: id, all: z.boolean().default(false) }), async ({ actor, input }) => {
  const { canManage, details } = await viewerOf(actor, input.orgId);
  const q = input.all ? vendorsCol(input.orgId) : vendorsCol(input.orgId).where('status', '==', 'ACTIVE');
  const snap = await q.orderBy('nameLower').limit(500).get();
  return { vendors: snap.docs.map(details ? vendorView : vendorSummary), details, canManage };
});

/** One vendor. */
export const get = query('vendors-get', z.strictObject({ orgId: id, vendorId: id }), async ({ actor, input }) => {
  const { canManage, details } = await viewerOf(actor, input.orgId);
  const snap = await vendorsCol(input.orgId).doc(input.vendorId).get();
  if (!snap.exists) throw errors.notFound('Vendor');
  return { vendor: details ? vendorView(snap) : vendorSummary(snap), details, canManage };
});

// ------------------------------------------------------------------ documents

const docKind = z.enum(VENDOR_DOC_KINDS);
const docSchema = z.strictObject({ orgId: id, vendorId: id, kind: docKind, file: upload });

interface DocStaged {
  fileId: string;
  stored: StoredFile;
}

/** What a document's change leaves to remove once it committed: the file it replaced. */
interface DocChanged {
  vendorId: string;
  removed: Pick<StoredFile, 'path' | 'bucket'> | null;
}

const afterDocChange = async (r: DocChanged, _ctx: AfterContext<{ orgId: string }>) => discardFile(r.removed);

/**
 * Keeps one of a vendor's documents (a cancelled cheque or passbook page, its PAN card, its GST certificate), replacing
 * the one kept before: those who keep the vendor list. The file is stored before the transaction (removed if the
 * change does not commit); the one it replaces is removed after the commit.
 */
export const saveDocument = command<typeof docSchema, DocChanged, DocStaged>(
  'vendors-saveDocument',
  docSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('purchasing.manage', input.orgId, ALL_BRANCHES, tx);
    const ref = vendorsCol(input.orgId).doc(input.vendorId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Vendor');
    const v = snap.data() as Vendor;
    const had = v.documents?.[input.kind] ?? null;
    const oldRef = had ? vendorDocsCol(input.orgId, input.vendorId).doc(had.fileId) : null;
    const old = oldRef ? await tx.get(oldRef) : null;
    const { fileId, stored } = prepared!;
    const on = todayIST();
    tx.create(vendorDocsCol(input.orgId, input.vendorId).doc(fileId), { kind: input.kind, ...stored, by: personOf(actor), at: FieldValue.serverTimestamp() });
    if (old?.exists) tx.delete(old.ref);
    tx.update(ref, { [`documents.${input.kind}`]: { fileId, fileName: stored.fileName, contentType: stored.contentType, on }, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'vendor.document',
      entityType: 'vendor',
      entityId: ref.id,
      branchId: null,
      before: had ? { [input.kind]: had.fileName } : null,
      after: { [input.kind]: stored.fileName },
    });
    return { vendorId: ref.id, removed: old?.exists ? { path: old.get('path') as string, bucket: old.get('bucket') as string } : null };
  },
  afterDocChange,
  {
    prepare: async ({ actor, input }) => {
      await actor.require('purchasing.manage', input.orgId, ALL_BRANCHES);
      const read = readUpload(input.file);
      const fileId = randomUUID();
      const path = filePath('vendorDocument', { orgId: input.orgId, vendorId: input.vendorId, file: `${fileId}.${read.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, read.bytes, savedAs(read));
      return { fileId, stored: storedFile(saved, input.file, read) };
    },
    discard: (staged) => discardFile(staged.stored),
  },
);

/** Removes one of a vendor's documents (kept by mistake): those who keep the vendor list. */
export const removeDocument = command(
  'vendors-removeDocument',
  z.strictObject({ orgId: id, vendorId: id, kind: docKind }),
  async ({ actor, input, requestId }, tx): Promise<DocChanged> => {
    await actor.require('purchasing.manage', input.orgId, ALL_BRANCHES, tx);
    const ref = vendorsCol(input.orgId).doc(input.vendorId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Vendor');
    const had = (snap.data() as Vendor).documents?.[input.kind] ?? null;
    if (!had) return { vendorId: ref.id, removed: null };
    const old = await tx.get(vendorDocsCol(input.orgId, input.vendorId).doc(had.fileId));
    if (old.exists) tx.delete(old.ref);
    tx.update(ref, { [`documents.${input.kind}`]: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'vendor.document',
      entityType: 'vendor',
      entityId: ref.id,
      branchId: null,
      before: { [input.kind]: had.fileName },
      after: { [input.kind]: null },
    });
    return { vendorId: ref.id, removed: old.exists ? { path: old.get('path') as string, bucket: old.get('bucket') as string } : null };
  },
  afterDocChange,
);

/** One of a vendor's documents (base64), for those who see the vendors' details (purchasing for all branches). */
export const document = query('vendors-document', z.strictObject({ orgId: id, vendorId: id, kind: docKind }), async ({ actor, input }) => {
  const { details } = await viewerOf(actor, input.orgId);
  if (!details) throw errors.forbidden();
  const snap = await vendorsCol(input.orgId).doc(input.vendorId).get();
  if (!snap.exists) throw errors.notFound('Vendor');
  const had = (snap.data() as Vendor).documents?.[input.kind];
  if (!had) throw errors.notFound('Document');
  const file = await vendorDocsCol(input.orgId, input.vendorId).doc(had.fileId).get();
  if (!file.exists) throw errors.notFound('Document');
  actor.assertDecided();
  return readStored(file.data() as StoredFile);
});
