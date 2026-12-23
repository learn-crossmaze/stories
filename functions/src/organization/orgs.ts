import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id, name } from '../core/schemas.js';

const orgType = z.enum(['CORPORATE', 'FRANCHISE']);

/**
 * The settings "Copy settings from this organisation" copies (D96): each settings document of the source, without
 * what belongs to its branches (`branches`), its save counters (`versions`) and the fields named here, which are the
 * source's own identity or point at its records. Never its records (members, staff, books, money), branding, tax
 * identity (`invoices`), keys (`whatsapp`, `metaLeads`) or figures (`targets`, `detailsIndex`).
 */
export const COPIED_SETTINGS: Record<string, readonly string[]> = {
  circulation: [],
  deposits: [],
  refunds: [],
  attendance: [],
  // Which policy each job title and the organisation use, and their history, name the source's own policies and job titles.
  leave: ['defaultPolicyId', 'jobTitles', 'policyBefore'],
  notifications: [],
  enquiries: [],
  expenses: [],
  discounts: [],
  albums: [],
  details: [],
  modules: [],
  hr: ['noticePeriods.byDesignation'],
  purchasing: ['gstin'],
  // Master Control: everything but the organisation's own name, address and tax numbers.
  control: ['organisation'],
};
const NEVER_COPIED = ['branches', 'versions', 'orgId', 'createdAt', 'updatedAt', 'updatedBy'];

/** A settings document as copied: the source's own fields left out (a dotted name reaches one level down). */
export function copiedSettings(data: Record<string, unknown>, drop: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!NEVER_COPIED.includes(k) && !drop.includes(k)) out[k] = v;
  for (const d of drop) {
    const [top, inner] = d.split('.');
    const nested = out[top];
    if (inner && nested && typeof nested === 'object' && !Array.isArray(nested)) {
      out[top] = Object.fromEntries(Object.entries(nested as Record<string, unknown>).filter(([k]) => k !== inner));
    }
  }
  return out;
}

/**
 * Creates an organization. Super Admin only (`org.manage`). With `copySettingsFrom`, it starts with that
 * organization's settings (`COPIED_SETTINGS`) and employee ID pattern, never its data.
 */
export const create = command('orgs-create', z.strictObject({ name, type: orgType, copySettingsFrom: id.optional() }), async ({ actor, input, requestId }, tx) => {
  actor.requireSuperAdmin();
  const ref = db.collection('orgs').doc();
  const from = input.copySettingsFrom;
  const [source, ...configs] = from ? await Promise.all([tx.get(db.doc(`orgs/${from}`)), ...Object.keys(COPIED_SETTINGS).map((k) => tx.get(db.doc(`orgs/${from}/config/${k}`)))]) : [null];
  if (from && !source?.exists) throw errors.notFound('Organisation to copy from');
  const org = { name: input.name, type: input.type, status: 'ACTIVE' as const };
  const numbering = (source?.get('numbering') as Record<string, unknown> | undefined) ?? null;
  tx.create(ref, { ...org, ...(numbering ? { numbering } : {}), createdBy: actor.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  const copied: string[] = [];
  for (const c of configs) {
    if (!c.exists) continue;
    const data = c.data() ?? {};
    tx.set(db.doc(`orgs/${ref.id}/config/${c.id}`), {
      ...copiedSettings(data, COPIED_SETTINGS[c.id]),
      ...('orgId' in data ? { orgId: ref.id } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    copied.push(c.id);
  }
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, ref.id, {
    action: 'org.create',
    entityType: 'org',
    entityId: ref.id,
    after: { ...org, ...(from ? { copiedFrom: from, copiedSettings: copied } : {}) },
  });
  return { orgId: ref.id };
});

/** Renames or (de)activates an organization. The type is immutable. */
export const update = command('orgs-update', z.strictObject({ orgId: id, name: name.optional(), status: z.enum(['ACTIVE', 'SUSPENDED']).optional() }), async ({ actor, input, requestId }, tx) => {
  actor.requireSuperAdmin();
  const ref = db.doc(`orgs/${input.orgId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Organisation');
  const before = { name: snap.get('name'), status: snap.get('status') };
  const after = { name: input.name ?? before.name, status: input.status ?? before.status };
  tx.update(ref, { ...after, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'org.update',
    entityType: 'org',
    entityId: input.orgId,
    before,
    after,
  });
  return { orgId: input.orgId };
});
