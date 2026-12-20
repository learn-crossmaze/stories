// Job openings at a branch (docs/HIRING.md §1).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id, name } from '../core/schemas.js';
import { jobOpeningMachine, type OpeningStatus } from '../machines/hiring.js';
import { loadOpening, openingsCol, requireAt } from './model.js';

const audit = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Adds an opening, or changes one (its title, department, job title, places, notes and the website job it is). */
export const saveOpening = command(
  'hiring-saveOpening',
  z.strictObject({
    orgId: id,
    openingId: id.optional(),
    branchId: id,
    title: name,
    departmentId: id.nullable().default(null),
    designationId: id.nullable().default(null),
    positions: z.number().int().min(1).max(50),
    notes: z.string().trim().max(2000).default(''),
    /** The website's job (Website → Jobs) whose applications are for this opening, if any. */
    siteJobId: z.union([z.literal(''), id]).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    await requireAt(actor, 'hiring.manage', input.orgId, input.branchId, tx);
    const before = input.openingId ? await loadOpening(tx, input.orgId, input.openingId) : null;
    if (before && before.get('branchId') !== input.branchId) {
      await requireAt(actor, 'hiring.manage', input.orgId, before.get('branchId') as string, tx);
      // Its applications and interviews belong to the branch they were made at (who sees them, where the person
      // joins): once it has any, the opening stays at its branch. Close it and add one at the other branch instead.
      if (((before.get('applications') as number | undefined) ?? 0) > 0) {
        throw errors.invalid('This opening has applications, so it stays at its branch. Close it and add an opening at the other branch instead.', 'branchId');
      }
    }
    const [branch, dept, desig, job] = await Promise.all([
      tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)),
      input.departmentId ? tx.get(db.doc(`orgs/${input.orgId}/departments/${input.departmentId}`)) : null,
      input.designationId ? tx.get(db.doc(`orgs/${input.orgId}/designations/${input.designationId}`)) : null,
      input.siteJobId ? tx.get(db.doc(`siteJobs/${input.siteJobId}`)) : null,
    ]);
    if (!branch.exists || branch.get('status') !== 'ACTIVE') throw errors.notFound('Branch');
    if (dept && (!dept.exists || dept.get('status') !== 'ACTIVE')) throw errors.notFound('Department');
    if (dept && dept.get('branchId') && dept.get('branchId') !== input.branchId) throw errors.invalid('This department belongs to another branch.', 'departmentId');
    if (desig && (!desig.exists || desig.get('status') !== 'ACTIVE')) throw errors.notFound('Job title');
    if (job && !job.exists) throw errors.notFound('Website job');
    const filled = before ? ((before.get('filled') as number | undefined) ?? 0) : 0;
    if (input.positions < filled) throw errors.invalid(`${filled} ${filled === 1 ? 'person has' : 'people have'} joined already: the places can't be fewer.`, 'positions');
    const fields = {
      orgId: input.orgId,
      branchId: input.branchId,
      branchName: branch.get('name') as string,
      title: input.title,
      titleLower: input.title.toLowerCase(),
      departmentId: input.departmentId,
      departmentName: dept?.get('name') ?? null,
      designationId: input.designationId,
      designationName: desig?.get('name') ?? null,
      positions: input.positions,
      notes: input.notes,
      siteJobId: input.siteJobId || null,
    };
    const ref = before ? before.ref : openingsCol(input.orgId).doc();
    if (before) {
      tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    } else {
      tx.create(ref, {
        ...fields,
        status: jobOpeningMachine.start('OPEN'),
        filled: 0,
        applications: 0,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: actor.uid,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: before ? 'hiring.openingEdit' : 'hiring.openingAdd',
      entityType: 'jobOpening',
      entityId: ref.id,
      branchId: input.branchId,
      before: before ? { title: before.get('title'), positions: before.get('positions'), branchId: before.get('branchId') } : null,
      after: { title: input.title, positions: input.positions, branchId: input.branchId, siteJobId: fields.siteJobId },
    });
    return { openingId: ref.id };
  },
);

/** Puts an opening on hold, closes it or opens it again. */
export const setOpeningStatus = command(
  'hiring-setOpeningStatus',
  z.strictObject({ orgId: id, openingId: id, status: z.enum(['OPEN', 'ON_HOLD', 'CLOSED']), reason: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await loadOpening(tx, input.orgId, input.openingId);
    await requireAt(actor, 'hiring.manage', input.orgId, snap.get('branchId') as string, tx);
    const from = snap.get('status') as OpeningStatus;
    jobOpeningMachine.assert(from, input.status, { action: 'hiring.openingStatus', subject: `The opening ${snap.get('title')}` });
    if (input.status === 'OPEN' && ((snap.get('filled') as number) ?? 0) >= (snap.get('positions') as number)) {
      throw errors.conflict('INVALID_STATE', 'Every place of this opening is filled. Add places to open it again.');
    }
    tx.update(snap.ref, { status: input.status, statusReason: input.reason || null, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'hiring.openingStatus',
      entityType: 'jobOpening',
      entityId: snap.id,
      branchId: snap.get('branchId') as string,
      before: { status: from },
      after: { status: input.status },
      reason: input.reason || null,
    });
    return { openingId: snap.id, status: input.status };
  },
);
