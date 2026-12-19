import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id, name, reason } from '../core/schemas.js';
import { LINE_LIMITS, lineSettingsOf } from './approvalLine.js';
import { auditCtx } from './common.js';
import { DEFAULT_REQUIRED_FIELDS, hrConfigRef, NOTICE_MAX_DAYS, noticeSettingsOf, PROFILE_FIELDS } from './model.js';

/** Designations (job titles) are org-wide: orgs/{o}/designations/{d}. */
export const createDesignation = command(
  'designations-create',
  z.strictObject({ orgId: id, name }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const dup = await tx.get(db.collection(`orgs/${input.orgId}/designations`).where('nameLower', '==', input.name.toLowerCase()).limit(1));
    if (!dup.empty) throw errors.conflict('DUPLICATE', 'A designation with this name already exists.');
    const ref = db.collection(`orgs/${input.orgId}/designations`).doc();
    const data = { orgId: input.orgId, name: input.name, nameLower: input.name.toLowerCase(), status: 'ACTIVE' };
    tx.create(ref, { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, { action: 'designation.create', entityType: 'designation', entityId: ref.id, after: data });
    return { designationId: ref.id };
  },
);

export const renameDesignation = command(
  'designations-rename',
  z.strictObject({ orgId: id, designationId: id, name }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const ref = db.doc(`orgs/${input.orgId}/designations/${input.designationId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Designation');
    const dup = await tx.get(db.collection(`orgs/${input.orgId}/designations`).where('nameLower', '==', input.name.toLowerCase()).limit(1));
    if (!dup.empty && dup.docs[0].id !== input.designationId) throw errors.conflict('DUPLICATE', 'A designation with this name already exists.');
    // Employee records keep the name they were given (their history says when it changed).
    tx.update(ref, { name: input.name, nameLower: input.name.toLowerCase(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'designation.rename',
      entityType: 'designation',
      entityId: input.designationId,
      before: { name: snap.get('name') },
      after: { name: input.name },
    });
    return { designationId: input.designationId };
  },
);

export const archiveDesignation = command(
  'designations-archive',
  z.strictObject({ orgId: id, designationId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const ref = db.doc(`orgs/${input.orgId}/designations/${input.designationId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Designation');
    if (snap.get('status') === 'ARCHIVED') throw errors.conflict('ARCHIVED', 'This designation is already archived.');
    tx.update(ref, { status: 'ARCHIVED', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'designation.archive',
      entityType: 'designation',
      entityId: input.designationId,
      before: { status: snap.get('status') },
      after: { status: 'ARCHIVED' },
      reason: input.reason,
    });
    return { designationId: input.designationId };
  },
);

const checklist = z
  .array(
    z.strictObject({
      key: z.string().trim().regex(/^[a-z0-9-]{1,40}$/, 'must be lower-case letters, digits or dashes'),
      label: z.string().trim().min(2).max(100),
      required: z.boolean(),
    }),
  )
  .min(1)
  .max(30)
  .refine((items) => new Set(items.map((i) => i.key)).size === items.length, 'has an item twice');

/**
 * Onboarding and offboarding checklist templates (orgs/{o}/config/hr). New
 * checklists copy the template; checklists already started keep theirs.
 */
export const setChecklists = command(
  'hr-setChecklists',
  z.strictObject({ orgId: id, onboarding: checklist, offboarding: checklist }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const before = await tx.get(hrConfigRef(input.orgId));
    tx.set(hrConfigRef(input.orgId), { onboarding: input.onboarding, offboarding: input.offboarding, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'hr.setChecklists',
      entityType: 'hrConfig',
      entityId: 'hr',
      before: before.exists ? { onboarding: before.get('onboarding') ?? null, offboarding: before.get('offboarding') ?? null } : null,
      after: { onboarding: input.onboarding, offboarding: input.offboarding },
    });
    return { ok: true };
  },
);

/**
 * Which personal details staff must fill in themselves (self-onboarding).
 * Required documents are set per document type.
 */
export const setSelfOnboarding = command(
  'hr-setSelfOnboarding',
  z.strictObject({
    orgId: id,
    requiredFields: z
      .array(z.enum(PROFILE_FIELDS))
      .max(PROFILE_FIELDS.length)
      .refine((v) => new Set(v).size === v.length, 'lists a field twice'),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const before = await tx.get(hrConfigRef(input.orgId));
    tx.set(hrConfigRef(input.orgId), { selfOnboardingFields: input.requiredFields, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'hr.setSelfOnboarding',
      entityType: 'hrConfig',
      entityId: 'hr',
      before: { requiredFields: (before.exists ? before.get('selfOnboardingFields') : null) ?? DEFAULT_REQUIRED_FIELDS },
      after: { requiredFields: input.requiredFields },
    });
    return { ok: true };
  },
);

/** Reporting lines (docs/HRMS.md §15, D64): whether requests go to the person's manager first, and for how long. */
export const setApprovalLine = command(
  'hr-setApprovalLine',
  z.strictObject({
    orgId: id,
    on: z.boolean(),
    escalateAfterHours: z.number().int().min(LINE_LIMITS.minEscalateHours).max(LINE_LIMITS.maxEscalateHours),
    remindBeforeHours: z.number().int().min(0).max(LINE_LIMITS.maxRemindHours),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    if (input.remindBeforeHours >= input.escalateAfterHours) {
      throw errors.invalid('The reminder has to come before the request moves on: make it fewer hours than the time the manager has.', 'remindBeforeHours');
    }
    const before = await tx.get(hrConfigRef(input.orgId));
    const after = { on: input.on, escalateAfterHours: input.escalateAfterHours, remindBeforeHours: input.remindBeforeHours };
    tx.set(hrConfigRef(input.orgId), { approvalLine: after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'hr.setApprovalLine',
      entityType: 'hrConfig',
      entityId: 'hr',
      before: { ...lineSettingsOf(before.exists ? before.data() : undefined) },
      after,
    });
    return { ok: true };
  },
);

/** Notice periods for resignations (docs/HRMS.md §16, D65): the organization's days, and other days per job title. */
export const setNoticePeriods = command(
  'hr-setNoticePeriods',
  z.strictObject({
    orgId: id,
    defaultDays: z.number().int().min(0).max(NOTICE_MAX_DAYS),
    byDesignation: z.record(id, z.number().int().min(0).max(NOTICE_MAX_DAYS)).refine((v) => Object.keys(v).length <= 200, 'lists too many job titles'),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const ids = Object.keys(input.byDesignation);
    const titles = ids.length ? await tx.getAll(...ids.map((d) => db.doc(`orgs/${input.orgId}/designations/${d}`))) : [];
    const missing = titles.find((s) => !s.exists);
    if (missing) throw errors.notFound('Job title');
    const before = await tx.get(hrConfigRef(input.orgId));
    const after = { defaultDays: input.defaultDays, byDesignation: input.byDesignation };
    tx.set(hrConfigRef(input.orgId), { noticePeriods: after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'hr.setNoticePeriods',
      entityType: 'hrConfig',
      entityId: 'hr',
      before: { ...noticeSettingsOf(before.exists ? before.data() : undefined) },
      after,
    });
    return { ok: true };
  },
);
