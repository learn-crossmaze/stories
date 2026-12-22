// The organisation's TDS settings (TDS → Settings; docs/TDS.md §2): the deductor (its TAN and PAN, the name and
// address the returns carry, the person responsible for deducting), and the sections it deducts under with their
// rates and limits. No legal entities: the TAN and PAN are the organisation's own. One document, config/tds.
import { type DocumentSnapshot, FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { DEFAULT_SECTIONS, PAN_RE, SECTION_RE, TAN_RE, type TdsSection } from './rules.js';

export interface Deductor {
  /** As registered for the TAN (the returns carry it). */
  name: string;
  tan: string;
  pan: string;
  address: string;
  /** The person responsible for deducting, who signs the returns, and their designation. */
  responsible: string;
  designation: string;
}

export interface TdsSettings {
  deductor: Deductor;
  sections: TdsSection[];
}

export const tdsSettingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/tds`);

const EMPTY_DEDUCTOR: Deductor = { name: '', tan: '', pan: '', address: '', responsible: '', designation: '' };

/** The settings stored, or the standard ones (no TAN yet, the standard sections). */
export function tdsSettingsOf(snap: DocumentSnapshot | undefined, orgName = ''): TdsSettings {
  const d = snap?.exists ? (snap.get('deductor') as Partial<Deductor> | undefined) : undefined;
  const sections = snap?.exists ? (snap.get('sections') as TdsSection[] | undefined) : undefined;
  return {
    deductor: { ...EMPTY_DEDUCTOR, name: orgName, ...d },
    sections: sections?.length ? sections : DEFAULT_SECTIONS.map((s) => ({ ...s, tags: [...s.tags] })),
  };
}

/** The settings, read outside a transaction (the organisation's name stands in until the deductor's is saved). */
export async function readTdsSettings(orgId: string): Promise<TdsSettings> {
  const [snap, org] = await Promise.all([tdsSettingsRef(orgId).get(), db.doc(`orgs/${orgId}`).get()]);
  return tdsSettingsOf(snap, (org.get('name') as string | undefined) ?? '');
}

/** The organisation's settings and the standard sections. Those who see TDS read them (the pay form and the page do). */
export const get = query('tds-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  if (!(await actor.can('tds.view', input.orgId)) && !(await actor.can('expenses.pay', input.orgId))) throw errors.forbidden();
  const settings = await readTdsSettings(input.orgId);
  return { settings, defaults: DEFAULT_SECTIONS, canManage: await actor.can('tds.manage', input.orgId, ALL_BRANCHES) };
});

const MAX_PAISE = 1_000_000_000_00;
const paise = z.number().int('must be in paise').min(0).max(MAX_PAISE);
const bp = z.number().int().min(0).max(5000);
const text = (max: number) => z.string().trim().max(max);

const sectionSchema = z.strictObject({
  code: z.string().trim().toUpperCase().regex(SECTION_RE, 'must be a section like 194C, 194JB or 194I(B)'),
  name: z.string().trim().min(3).max(140),
  rateBp: bp,
  individualBp: bp.nullable(),
  noPanBp: bp,
  perPaymentMinor: paise,
  perYearMinor: paise,
  perMonthMinor: paise,
  aboveOnly: z.boolean(),
  nri: z.boolean(),
  tags: z.array(z.string().trim().toLowerCase().min(2).max(40)).max(30),
  active: z.boolean(),
});

const settingsSchema = z.strictObject({
  orgId: id,
  deductor: z.strictObject({
    name: z.string().trim().min(2).max(120),
    tan: z.string().trim().toUpperCase().regex(TAN_RE, 'must be a TAN: 4 letters, 5 digits, a letter').or(z.literal('')),
    pan: z.string().trim().toUpperCase().regex(PAN_RE, 'must be a PAN: 5 letters, 4 digits, a letter').or(z.literal('')),
    address: text(300),
    responsible: text(80),
    designation: text(80),
  }),
  sections: z.array(sectionSchema).min(1).max(30),
});

/**
 * Saves the deductor and the sections (for all branches: one TAN files them all). A section's code appears once; a
 * section used on payments keeps its code on them whatever changes here (each payment keeps its own section and rate).
 */
export const save = command('tds-saveSettings', settingsSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('tds.manage', input.orgId, ALL_BRANCHES, tx);
  const codes = input.sections.map((s) => s.code);
  const twice = codes.find((c, i) => codes.indexOf(c) !== i);
  if (twice) throw errors.invalid(`Section ${twice} is listed twice.`, 'sections');
  const [snap, org] = await Promise.all([tx.get(tdsSettingsRef(input.orgId)), tx.get(db.doc(`orgs/${input.orgId}`))]);
  const before = tdsSettingsOf(snap, (org.get('name') as string | undefined) ?? '');
  const after: TdsSettings = { deductor: input.deductor, sections: input.sections.map((s) => ({ ...s, tags: [...new Set(s.tags)] })) };
  tx.set(tdsSettingsRef(input.orgId), { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'config.tds',
    entityType: 'config',
    entityId: 'tds',
    before: { deductor: before.deductor, sections: before.sections.map((s) => `${s.code} ${s.rateBp / 100}%${s.active ? '' : ' (off)'}`) },
    after: { deductor: after.deductor, sections: after.sections.map((s) => `${s.code} ${s.rateBp / 100}%${s.active ? '' : ' (off)'}`) },
  });
  return { settings: after };
});
