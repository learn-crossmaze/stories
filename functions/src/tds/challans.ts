// TDS challans (docs/TDS.md §4): the challan (ITNS 281) TDS deducted was deposited with, as the bank or the tax portal
// gave it, and the deductions whose TDS it deposits. Recorded once (its BSR code, date and serial number make the
// challan identification number: an index document taken in the same transaction), all of one return, one kind of
// deductee and one financial year, its TDS adding up to theirs. Corrected, or deductions added or taken out, with a reason; cancelled with a
// reason, its deductions are to deposit again. Amounts in whole rupees, as the challan has them.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { controlRef } from '../core/control.js';
import { orgTaxOf } from '../core/orgTax.js';
import { type Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { dateKeyIST } from '../core/time.js';
import { tdsChallanMachine } from '../machines/tds.js';
import { branchNames, challanKeyRef, challansCol, coversPlace, type Deduction, deductionsByKey, KEY_RE, linkRef } from './deductions.js';
import { amountsAgree, BSR_RE, CHALLAN_MODES, cinOf, type ChallanMode, majorHeadOf, MINOR_HEADS, type MinorHead, SERIAL_RE, type TdsForm } from './rules.js';

/** A challan deposits at most this many deductions (each is a link written in the same transaction). */
export const MAX_DEDUCTIONS = 150;
const MAX_RUPEES = 100_000_000;
const rupees = z.number().int('must be in whole rupees').min(0).max(MAX_RUPEES);
const realDay = (s: string) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine(realDay, 'must be a real date');

export interface Challan {
  number: string;
  bsrCode: string;
  depositedOn: string;
  serial: string;
  cin: string;
  /** The challan reference number the portal gave, where it did. */
  crn: string;
  form: TdsForm;
  majorHead: '0020' | '0021';
  minorHead: MinorHead;
  /** The section of most of its TDS (the challan names one), and every section of its deductions. */
  section: string;
  sections: string[];
  taxRupees: number;
  surchargeRupees: number;
  cessRupees: number;
  interestRupees: number;
  feeRupees: number;
  othersRupees: number;
  totalRupees: number;
  mode: ChallanMode;
  bank: string;
  remarks: string;
  keys: string[];
  /** Each deduction's TDS (paise) as it was when it was put in. */
  amounts: Record<string, number>;
  /** The branches of its deductions (null: head office's payroll), the years and quarters ("2026-27/Q3"). */
  branchIds: (string | null)[];
  fys: string[];
  periods: string[];
  status: 'RECORDED' | 'CANCELLED';
  recordedBy: { uid: string; name: string };
  corrections: { on: string; by: { uid: string; name: string }; reason: string; before: Record<string, unknown> }[];
  cancellation: { on: string; by: { uid: string; name: string }; reason: string } | null;
}

const fieldsSchema = {
  orgId: id,
  keys: z.array(z.string().regex(KEY_RE, 'must name a deduction')).max(MAX_DEDUCTIONS),
  bsrCode: z.string().trim().regex(BSR_RE, 'must be the 7-digit BSR code'),
  depositedOn: day,
  serial: z.string().trim().regex(SERIAL_RE, 'must be the 5-digit challan serial number'),
  crn: z.string().trim().max(30).default(''),
  minorHead: z.enum(MINOR_HEADS).default('200'),
  taxRupees: rupees,
  surchargeRupees: rupees.default(0),
  cessRupees: rupees.default(0),
  interestRupees: rupees.default(0),
  feeRupees: rupees.default(0),
  othersRupees: rupees.default(0),
  mode: z.enum(CHALLAN_MODES),
  bank: z.string().trim().max(80).default(''),
  remarks: z.string().trim().max(300).default(''),
};
type Fields = z.infer<z.ZodObject<typeof fieldsSchema>>;

const personOf = (actor: Actor) => staffOf(actor);
const today = () => dateKeyIST(new Date());

/**
 * Reads and checks what a challan deposits (in a transaction, reads only): the deductions named, each standing, not in
 * another challan, at a branch the caller records TDS for, all of one return, one kind of deductee and one financial
 * year, deducted on or before the day of deposit, and adding up to the challan's TDS.
 */
async function checkDeposit(tx: Transaction, actor: Actor, f: Fields, challanId: string | null) {
  if (!f.keys.length) throw errors.conflict('NOTHING_TO_DEPOSIT', undefined, 'keys');
  if (new Set(f.keys).size !== f.keys.length) throw errors.invalid('A deduction is listed twice.', 'keys');
  const names = await branchNames(f.orgId);
  const [list, { perms, branchIds: scope }, control] = await Promise.all([deductionsByKey(tx, f.orgId, f.keys, names), actor.permissions(f.orgId, tx), tx.get(controlRef(f.orgId))]);
  if (!perms.has('tds.manage')) throw errors.forbidden();
  if (!orgTaxOf(control).tan) throw errors.conflict('NO_TAN');
  const found: Deduction[] = [];
  for (const d of list) {
    if (!d) throw errors.conflict('NOT_PENDING', 'One of the deductions chosen was reversed or changed meanwhile. Open the list again.', 'keys');
    if (!coversPlace(scope, d.branchId)) throw errors.forbidden();
    if (d.challan && d.challan.id !== challanId) throw errors.conflict('TDS_DEPOSITED', `${d.number} was deposited with ${d.challan.number} already.`, 'keys');
    found.push(d);
  }
  const forms = new Set(found.map((d) => d.form));
  const codes = new Set(found.map((d) => d.deductee.code));
  if (forms.size > 1 || codes.size > 1) throw errors.conflict('TDS_MIXED', undefined, 'keys');
  // A challan is paid for one assessment year, so March's TDS (due 30 April) and April's go on two.
  if (new Set(found.map((d) => d.fy)).size > 1)
    throw errors.conflict('TDS_MIXED', 'One challan deposits the TDS of one financial year: March’s and April’s go on two challans. Record one challan for each year.', 'keys');
  if (f.depositedOn > today()) throw errors.invalid('The day of deposit can’t be in the future.', 'depositedOn');
  // Salary TDS is deducted when the month's pay is paid, which may be before its last day: its first day is the limit.
  const latest = found
    .map((d) => (d.kind === 'SALARY' ? `${d.month}-01` : d.date))
    .sort()
    .at(-1)!;
  if (f.depositedOn < latest) throw errors.invalid('The day of deposit is before one of the deductions was made. Check the date.', 'depositedOn');
  const tdsRupees = f.taxRupees + f.surchargeRupees + f.cessRupees;
  if (
    !amountsAgree(
      tdsRupees,
      found.map((d) => d.tdsMinor),
    )
  )
    throw errors.conflict('TDS_AMOUNTS_DIFFER', undefined, 'taxRupees');
  return found;
}

/** What a challan holds from its fields and deductions. */
function challanOf(f: Fields, found: Deduction[]) {
  const bySection = new Map<string, number>();
  for (const d of found) bySection.set(d.section, (bySection.get(d.section) ?? 0) + d.tdsMinor);
  const section = [...bySection.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const form = found[0].form;
  return {
    bsrCode: f.bsrCode,
    depositedOn: f.depositedOn,
    serial: f.serial,
    cin: cinOf(f.bsrCode, f.depositedOn, f.serial),
    crn: f.crn,
    form,
    majorHead: majorHeadOf(found[0].deductee.code),
    minorHead: f.minorHead,
    section,
    sections: [...bySection.keys()].sort(),
    taxRupees: f.taxRupees,
    surchargeRupees: f.surchargeRupees,
    cessRupees: f.cessRupees,
    interestRupees: f.interestRupees,
    feeRupees: f.feeRupees,
    othersRupees: f.othersRupees,
    totalRupees: f.taxRupees + f.surchargeRupees + f.cessRupees + f.interestRupees + f.feeRupees + f.othersRupees,
    mode: f.mode,
    bank: f.bank,
    remarks: f.remarks,
    keys: found.map((d) => d.key),
    amounts: Object.fromEntries(found.map((d) => [d.key, d.tdsMinor])),
    branchIds: [...new Set(found.map((d) => d.branchId))],
    fys: [...new Set(found.map((d) => d.fy))].sort(),
    periods: [...new Set(found.map((d) => `${d.fy}/Q${d.quarter}`))].sort(),
  } satisfies Partial<Challan>;
}

function writeLinks(tx: Transaction, orgId: string, challanId: string, number: string, depositedOn: string, found: Deduction[]) {
  for (const d of found) {
    tx.set(linkRef(orgId, d.key), { key: d.key, fy: d.fy, month: d.month, branchId: d.branchId, challanId, challanNumber: number, depositedOn, tdsMinor: d.tdsMinor });
  }
}

/** Records a challan: its numbers once, the deductions it deposits linked to it, audited. */
export const record = command('tds-recordChallan', z.strictObject(fieldsSchema), async ({ actor, input, requestId }, tx) => {
  const keyRef = challanKeyRef(input.orgId, input.bsrCode, input.depositedOn, input.serial);
  const [found, key, counter] = await Promise.all([checkDeposit(tx, actor, input, null), tx.get(keyRef), reserveCounter(tx, `orgs/${input.orgId}/counters/tds-challans`)]);
  if (key.exists) throw errors.conflict('CHALLAN_RECORDED', undefined, 'serial');
  const ref = challansCol(input.orgId).doc();
  const number = `TDSC-${pad(counter.value, 5)}`;
  counter.commit();
  const body = challanOf(input, found);
  const challan: Challan = { number, ...body, status: tdsChallanMachine.start('RECORDED'), recordedBy: personOf(actor), corrections: [], cancellation: null };
  tx.create(ref, { ...challan, requestId, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  tx.create(keyRef, { challanId: ref.id });
  writeLinks(tx, input.orgId, ref.id, number, input.depositedOn, found);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'tds.challanRecord',
    entityType: 'tdsChallan',
    entityId: ref.id,
    branchId: body.branchIds.length === 1 ? body.branchIds[0] : null,
    after: { number, cin: body.cin, form: body.form, section: body.section, totalRupees: body.totalRupees, deductions: found.map((d) => d.number) },
  });
  return { challanId: ref.id, number };
});

/** The challan, and whether the caller may change it: who recorded it, or `finance.manageAll`, with `tds.manage` at its branches. */
async function readChangeable(tx: Transaction, actor: Actor, orgId: string, challanId: string) {
  const snap = await tx.get(challansCol(orgId).doc(challanId));
  if (!snap.exists) throw errors.notFound('Challan');
  const c = snap.data() as Challan;
  const { perms, branchIds: scope } = await actor.permissions(orgId, tx);
  if (!perms.has('tds.manage') || !c.branchIds.every((b) => coversPlace(scope, b))) throw errors.forbidden();
  if (c.recordedBy.uid !== actor.uid && !(perms.has('finance.manageAll') && c.branchIds.every((b) => coversPlace(scope, b)))) throw errors.conflict('NOT_YOURS');
  return { snap, c };
}

/**
 * Corrects a challan's numbers or amounts, or the deductions it deposits (added or taken out), with a reason; the
 * challan keeps what it was in its corrections.
 */
export const correct = command('tds-correctChallan', z.strictObject({ ...fieldsSchema, challanId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, c } = await readChangeable(tx, actor, input.orgId, input.challanId);
  if (c.status !== 'RECORDED') throw errors.conflict('ALREADY_DECIDED', 'This challan was cancelled, so it can’t be changed.');
  const moved = c.bsrCode !== input.bsrCode || c.depositedOn !== input.depositedOn || c.serial !== input.serial;
  const newKeyRef = challanKeyRef(input.orgId, input.bsrCode, input.depositedOn, input.serial);
  const [found, newKey] = await Promise.all([checkDeposit(tx, actor, input, snap.id), moved ? tx.get(newKeyRef) : Promise.resolve(null)]);
  if (newKey?.exists) throw errors.conflict('CHALLAN_RECORDED', undefined, 'serial');
  const body = challanOf(input, found);
  const was = {
    bsrCode: c.bsrCode,
    depositedOn: c.depositedOn,
    serial: c.serial,
    crn: c.crn,
    minorHead: c.minorHead,
    taxRupees: c.taxRupees,
    surchargeRupees: c.surchargeRupees,
    cessRupees: c.cessRupees,
    interestRupees: c.interestRupees,
    feeRupees: c.feeRupees,
    othersRupees: c.othersRupees,
    mode: c.mode,
    bank: c.bank,
    remarks: c.remarks,
    keys: c.keys,
  };
  const corrections = [...c.corrections, { on: today(), by: personOf(actor), reason: input.reason, before: was }].slice(-20);
  tx.update(snap.ref, { ...body, status: tdsChallanMachine.assert(c.status, 'RECORDED'), corrections, updatedAt: FieldValue.serverTimestamp() });
  if (moved) {
    tx.delete(challanKeyRef(input.orgId, c.bsrCode, c.depositedOn, c.serial));
    tx.create(newKeyRef, { challanId: snap.id });
  }
  const kept = new Set(found.map((d) => d.key));
  for (const k of c.keys) if (!kept.has(k)) tx.delete(linkRef(input.orgId, k));
  writeLinks(tx, input.orgId, snap.id, c.number, input.depositedOn, found);
  // The audit keeps what was changed, not each deduction's amount (the challan has them).
  const { amounts: _amounts, ...shown } = body;
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'tds.challanCorrect',
    entityType: 'tdsChallan',
    entityId: snap.id,
    branchId: body.branchIds.length === 1 ? body.branchIds[0] : null,
    reason: input.reason,
    before: { ...was, cin: c.cin },
    after: shown,
  });
  return { challanId: snap.id, number: c.number };
});

/** Cancels a challan recorded by mistake, with a reason: its deductions are to deposit again. */
export const cancel = command('tds-cancelChallan', z.strictObject({ orgId: id, challanId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, c } = await readChangeable(tx, actor, input.orgId, input.challanId);
  if (c.status !== 'RECORDED') throw errors.conflict('ALREADY_DECIDED', 'This challan is already cancelled.');
  tx.update(snap.ref, {
    status: tdsChallanMachine.assert(c.status, 'CANCELLED'),
    cancellation: { on: today(), by: personOf(actor), reason: input.reason },
    updatedAt: FieldValue.serverTimestamp(),
  });
  tx.delete(challanKeyRef(input.orgId, c.bsrCode, c.depositedOn, c.serial));
  for (const k of c.keys) tx.delete(linkRef(input.orgId, k));
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'tds.challanCancel',
    entityType: 'tdsChallan',
    entityId: snap.id,
    branchId: c.branchIds.length === 1 ? c.branchIds[0] : null,
    reason: input.reason,
    before: { number: c.number, cin: c.cin, totalRupees: c.totalRupees, deductions: c.keys.length },
  });
  return { challanId: snap.id, number: c.number };
});
