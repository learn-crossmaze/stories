// Vendors (docs/PURCHASING.md §2): the organization's list of who it buys from, for every branch. Those who manage
// purchasing for all branches add and change them; everyone who sees purchasing picks from them (by name and terms;
// the contact and bank details are for those who see purchasing for all branches). No two vendors share a
// GSTIN or a phone number (index documents made in the same transaction, `vendorKeys`). The bank account is sealed
// (core/secrets.ts, D23): screens and the audit log see only its last 4 digits.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { address, id } from '../core/schemas.js';
import { sealSecret } from '../core/secrets.js';
import { VENDOR_STATUSES, vendorMachine, type VendorStatus } from '../machines/purchasing.js';
import { gstinValid, PAYMENT_TERMS_MAX, personOf, phoneKey, type Vendor, type VendorBank, vendorKeyRef, vendorsCol, vendorSummary, vendorView } from './model.js';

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
});

/** The keys that make a vendor unique: its GSTIN (when it has one) and its phone number. */
const keysOf = (v: { gstin: string | null; phone: string }) => [...(v.gstin ? [`gstin:${v.gstin}`] : []), `phone:${phoneKey(v.phone)}`];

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
  const keys = keysOf({ gstin, phone });
  const [existing, ...keySnaps] = await Promise.all([input.vendorId ? tx.get(ref) : Promise.resolve(null), ...keys.map((k) => tx.get(vendorKeyRef(input.orgId, k)))]);
  if (existing && !existing.exists) throw errors.notFound('Vendor');
  const was = existing?.exists ? (existing.data() as Vendor) : null;
  keySnaps.forEach((k, i) => {
    if (k.exists && k.get('vendorId') !== ref.id) {
      const field = keys[i].startsWith('gstin:') ? 'gstin' : 'phone';
      throw errors.conflict('DUPLICATE_VENDOR', `${k.get('name') as string} already has this ${field === 'gstin' ? 'GSTIN' : 'phone number'}. Open that vendor instead.`, field);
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
  const shown = (v: Pick<Vendor, 'name' | 'phone' | 'email' | 'gstin' | 'paymentTermsDays'> & { bank: Pick<VendorBank, 'ifsc' | 'last4'> | null }) => ({
    name: v.name,
    phone: v.phone,
    email: v.email,
    gstin: v.gstin,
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
export const setStatus = command(
  'vendors-setStatus',
  z.strictObject({ orgId: id, vendorId: id, status: z.enum(VENDOR_STATUSES) }),
  async ({ actor, input, requestId }, tx) => {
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
  },
);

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
