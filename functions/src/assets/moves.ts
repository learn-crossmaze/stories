// What happens to an asset (docs/BRANCH_OPS.md §4): handed to a member of staff and taken back (with its condition),
// moved to another branch, sent for repair and back (or repaired where it is), and disposed of. Each is one entry in
// its history and in the audit log.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { amount, day, doerOf, readActiveBranch, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { LINKS, notifyNew } from '../core/notify.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { type EmployeeStatus, employeesCol, WORKING_STATUSES } from '../hr/model.js';
import { followExitAssets, writtenOffAtExit } from '../hr/resignations.js';
import { assetMachine } from '../machines/branchOps.js';
import { CONDITIONS, type Holder, writeEvent } from './model.js';
import { readManaged } from './register.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const note = z.string().trim().max(300).default('');

interface Told {
  assetId: string;
  /** The member of staff to tell (handed to or taken from), when they sign in. */
  tell: { kind: 'asset.handedOut' | 'asset.returned'; uid: string; title: string; body: string; branchId: string } | null;
}

async function tellHolder(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  const { uid, ...n } = r.tell;
  await notifyNew([{ uid, notice: { orgId: ctx.orgId, ...n, link: LINKS.myAssets, key: ctx.requestId } }], ctx.uid);
}

/** Hands an asset in store to a member of staff at its branch (or of no branch), with its condition. */
export const handOut = command(
  'assets-handOut',
  z.strictObject({ orgId: id, assetId: id, employeeId: id, condition: z.enum(CONDITIONS), note }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
    const employee = await tx.get(employeesCol(input.orgId).doc(input.employeeId));
    if (a.status !== 'IN_STORE') throw errors.conflict('ASSET_BUSY');
    if (!employee.exists || !WORKING_STATUSES.includes(employee.get('status') as EmployeeStatus)) throw errors.invalid('Choose someone who works here.', 'employeeId');
    const at = (employee.get('branchId') as string | null) ?? null;
    if (at !== null && at !== a.branchId) throw errors.invalid('This person works at another branch. Move the asset to their branch first.', 'employeeId');
    const status = assetMachine.assert(a.status, 'ASSIGNED');
    const holder: Holder = { employeeId: employee.id, uid: (employee.get('uid') as string | null) ?? null, name: employee.get('fullName') as string, since: todayIST() };
    // Someone serving notice: their exit checklist's assets item lists this one too (hr/resignations.ts).
    const exit = await followExitAssets(tx, input.orgId, employee, { asset: { assetId: snap.id, tag: a.tag, name: a.name }, held: true });
    tx.update(snap.ref, { status, holder, condition: input.condition, updatedAt: FieldValue.serverTimestamp() });
    exit?.(tx);
    writeEvent(tx, input.orgId, snap.id, a, { kind: 'HANDED_OUT', employeeId: holder.employeeId, name: holder.name, condition: input.condition, note: input.note, by: doerOf(actor) });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'asset.handOut',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      before: { status: a.status, condition: a.condition },
      after: { status, employeeId: holder.employeeId, name: holder.name, condition: input.condition, note: input.note || null },
    });
    return {
      assetId: snap.id,
      tell: holder.uid
        ? { kind: 'asset.handedOut', uid: holder.uid, branchId: a.branchId, title: `Asset handed to you: ${a.name}`, body: `${a.tag} · condition ${input.condition.toLowerCase()}` }
        : null,
    };
  },
  tellHolder,
);

/** Takes an asset back from the member of staff who has it, with its condition. */
export const takeBack = command(
  'assets-return',
  z.strictObject({ orgId: id, assetId: id, condition: z.enum(CONDITIONS), note }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
    if (a.status !== 'ASSIGNED' || !a.holder) throw errors.conflict('NOT_PENDING', 'Nobody has this asset.');
    const status = assetMachine.assert(a.status, 'IN_STORE');
    // Someone leaving: their exit checklist's assets item ticks itself once the last one is back (hr/resignations.ts).
    const holderRecord = await tx.get(employeesCol(input.orgId).doc(a.holder.employeeId));
    const exit = holderRecord.exists ? await followExitAssets(tx, input.orgId, holderRecord, { asset: { assetId: snap.id, tag: a.tag, name: a.name }, held: false }) : null;
    tx.update(snap.ref, { status, holder: null, condition: input.condition, updatedAt: FieldValue.serverTimestamp() });
    exit?.(tx);
    writeEvent(tx, input.orgId, snap.id, a, { kind: 'RETURNED', employeeId: a.holder.employeeId, name: a.holder.name, condition: input.condition, note: input.note, by: doerOf(actor) });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'asset.return',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      before: { status: a.status, employeeId: a.holder.employeeId, name: a.holder.name, condition: a.condition },
      after: { status, condition: input.condition, note: input.note || null },
    });
    return {
      assetId: snap.id,
      tell: a.holder.uid
        ? { kind: 'asset.returned', uid: a.holder.uid, branchId: a.branchId, title: `Asset taken back: ${a.name}`, body: `${a.tag} · condition ${input.condition.toLowerCase()}` }
        : null,
    };
  },
  tellHolder,
);

/** Moves an asset in store to another branch (managing assets at both); its tag stays. */
export const move = command('assets-move', z.strictObject({ orgId: id, assetId: id, toBranchId: id, note }), async ({ actor, input, requestId }, tx) => {
  const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
  await actor.require('assets.manage', input.orgId, input.toBranchId, tx);
  await readActiveBranch(tx, input.orgId, input.toBranchId);
  if (a.status !== 'IN_STORE') throw errors.conflict('ASSET_BUSY');
  if (input.toBranchId === a.branchId) throw errors.invalid('The asset is already at this branch.', 'toBranchId');
  tx.update(snap.ref, { branchId: input.toBranchId, updatedAt: FieldValue.serverTimestamp() });
  writeEvent(tx, input.orgId, snap.id, a, { kind: 'MOVED', branchId: input.toBranchId, fromBranchId: a.branchId, toBranchId: input.toBranchId, note: input.note, by: doerOf(actor) });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'asset.move',
    entityType: 'asset',
    entityId: snap.id,
    branchId: input.toBranchId,
    before: { branchId: a.branchId },
    after: { branchId: input.toBranchId, note: input.note || null },
  });
  return { assetId: snap.id, branchId: input.toBranchId };
});

const repairSchema = z
  .strictObject({
    orgId: id,
    assetId: id,
    /** SENT: away for repair (where, and what is wrong); BACK: back from it; FIXED: repaired where it is. */
    step: z.enum(['SENT', 'BACK', 'FIXED']),
    note,
    costMinor: amount.nullable().default(null),
    /** Its condition after the repair (BACK and FIXED). */
    condition: z.enum(CONDITIONS).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.step !== 'BACK' && v.note.length < 3) ctx.addIssue({ code: 'custom', path: ['note'], message: v.step === 'SENT' ? 'Say where it went and what is wrong.' : 'Say what was repaired.' });
    if (v.step !== 'SENT' && !v.condition) ctx.addIssue({ code: 'custom', path: ['condition'], message: 'Choose its condition now.' });
    if (v.step === 'SENT' && v.costMinor !== null) ctx.addIssue({ code: 'custom', path: ['costMinor'], message: 'Enter the cost when it comes back.' });
  });

/** Logs a repair: sent away and back (an asset in store), or repaired where it is. */
export const repair = command('assets-repair', repairSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
  const by = doerOf(actor);
  if (input.step === 'SENT') {
    if (a.status !== 'IN_STORE') throw errors.conflict('ASSET_BUSY');
    const status = assetMachine.assert(a.status, 'IN_REPAIR');
    tx.update(snap.ref, { status, updatedAt: FieldValue.serverTimestamp() });
    writeEvent(tx, input.orgId, snap.id, a, { kind: 'REPAIR_SENT', note: input.note, by });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'asset.repairSent',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      before: { status: a.status },
      after: { status, note: input.note },
    });
    return { assetId: snap.id, status };
  }
  if (input.step === 'BACK') {
    if (a.status !== 'IN_REPAIR') throw errors.conflict('NOT_PENDING', 'This asset is not away for repair.');
    const status = assetMachine.assert(a.status, 'IN_STORE');
    tx.update(snap.ref, { status, condition: input.condition!, updatedAt: FieldValue.serverTimestamp() });
    writeEvent(tx, input.orgId, snap.id, a, { kind: 'REPAIR_BACK', note: input.note, costMinor: input.costMinor, condition: input.condition, by });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'asset.repairBack',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      before: { status: a.status, condition: a.condition },
      after: { status, condition: input.condition, costMinor: input.costMinor, note: input.note || null },
    });
    return { assetId: snap.id, status };
  }
  if (a.status === 'DISPOSED') throw errors.conflict('NOT_OPEN', 'This asset was disposed of.');
  tx.update(snap.ref, { condition: input.condition!, updatedAt: FieldValue.serverTimestamp() });
  writeEvent(tx, input.orgId, snap.id, a, { kind: 'REPAIRED', note: input.note, costMinor: input.costMinor, condition: input.condition, employeeId: a.holder?.employeeId, name: a.holder?.name, by });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'asset.repair',
    entityType: 'asset',
    entityId: snap.id,
    branchId: a.branchId,
    before: { condition: a.condition },
    after: { condition: input.condition, costMinor: input.costMinor, note: input.note },
  });
  return { assetId: snap.id, status: a.status };
});

/**
 * Disposes of an asset not with anyone, with the date, the reason and what it fetched. Its record stays. 2026-12-20:
 * also one still with someone who has left when their exit checklist wrote it off (hr/resignations.ts
 * `writtenOffAtExit`): there is nothing to take back, and nobody holds it afterwards.
 */
export const dispose = command('assets-dispose', z.strictObject({ orgId: id, assetId: id, on: day, reason, valueMinor: amount.nullable().default(null) }), async ({ actor, input, requestId }, tx) => {
  const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
  const writtenOff = a.status === 'ASSIGNED' && a.holder ? await writtenOffAtExit((r) => tx.get(r), input.orgId, a.holder.employeeId, snap.id) : null;
  if (a.status === 'ASSIGNED' && !writtenOff) throw errors.conflict('ASSET_BUSY', 'Someone has this asset. Take it back first.');
  if (a.status === 'DISPOSED') throw errors.conflict('NOT_OPEN', 'This asset was already disposed of.');
  if (input.on > todayIST()) throw errors.invalid("The date can't be in the future.", 'on');
  const status = assetMachine.assert(a.status, 'DISPOSED');
  const by = doerOf(actor);
  tx.update(snap.ref, {
    status,
    disposal: { on: input.on, reason: input.reason, valueMinor: input.valueMinor, by },
    ...(writtenOff ? { holder: null } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });
  writeEvent(tx, input.orgId, snap.id, a, {
    kind: 'DISPOSED',
    note: input.reason,
    costMinor: input.valueMinor,
    by,
    ...(writtenOff && a.holder ? { employeeId: a.holder.employeeId, name: a.holder.name } : {}),
  });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'asset.dispose',
    entityType: 'asset',
    entityId: snap.id,
    branchId: a.branchId,
    reason: input.reason,
    before: { status: a.status, ...(writtenOff ? { holder: a.holder?.name ?? null } : {}) },
    after: { status, on: input.on, valueMinor: input.valueMinor, ...(writtenOff ? { writtenOffAtExit: true } : {}) },
  });
  return { assetId: snap.id, status };
});
