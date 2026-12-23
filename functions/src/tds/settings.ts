// The organisation's TDS settings (TDS → Settings; docs/TDS.md §2): the deductor's address and the person responsible
// for deducting, and the sections it deducts under with their rates and limits. No legal entities: the TAN, the PAN
// and the registered name are the organisation's own, kept on it (Master control → Branding, core/orgTax.ts), so they
// are there whether TDS is on or not; these settings read them. One document, config/tds.
import { type DocumentSnapshot, FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { controlRef } from '../core/control.js';
import { orgTaxOf } from '../core/orgTax.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { DEFAULT_SECTIONS, SECTION_RE, type TdsSection } from './rules.js';

/** What TDS → Settings keeps of the deductor. */
export interface DeductorDetails {
  address: string;
  /** The person responsible for deducting, who signs the returns, and their designation. */
  responsible: string;
  designation: string;
}

export interface Deductor extends DeductorDetails {
  /** As registered for the TAN (the returns carry it): the organisation's registered name, else its name. */
  name: string;
  tan: string;
  pan: string;
}

export interface TdsSettings {
  deductor: Deductor;
  sections: TdsSection[];
}

export const tdsSettingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/tds`);

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * The settings stored, or the standard ones (the standard sections), with the organisation's TAN, PAN and registered
 * name (its name until one is set) from Master Control → Organisation (`control`) and `org`, the organisation's document.
 */
export function tdsSettingsOf(snap: DocumentSnapshot | undefined, org: DocumentSnapshot | undefined, control: DocumentSnapshot | undefined): TdsSettings {
  const d = snap?.exists ? (snap.get('deductor') as Partial<DeductorDetails> | undefined) : undefined;
  const sections = snap?.exists ? (snap.get('sections') as TdsSection[] | undefined) : undefined;
  const tax = orgTaxOf(control);
  return {
    deductor: {
      name: tax.legalName || ((org?.get('name') as string | undefined) ?? ''),
      tan: tax.tan,
      pan: tax.pan,
      address: text(d?.address),
      responsible: text(d?.responsible),
      designation: text(d?.designation),
    },
    sections: sections?.length ? sections : DEFAULT_SECTIONS.map((s) => ({ ...s, tags: [...s.tags] })),
  };
}

/** The settings, read outside a transaction. */
export async function readTdsSettings(orgId: string): Promise<TdsSettings> {
  const [snap, org, control] = await Promise.all([tdsSettingsRef(orgId).get(), db.doc(`orgs/${orgId}`).get(), controlRef(orgId).get()]);
  return tdsSettingsOf(snap, org, control);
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
const field = (max: number) => z.string().trim().max(max);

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
    address: field(300),
    responsible: field(80),
    designation: field(80),
  }),
  sections: z.array(sectionSchema).min(1).max(30),
});

/**
 * Saves the deductor's address and person responsible, and the sections (for all branches: one TAN files them all; the
 * TAN and PAN themselves are the organisation's, core/orgTax.ts). A section's code appears once; a section used on
 * payments keeps its code on them whatever changes here (each payment keeps its own section and rate).
 */
export const save = command('tds-saveSettings', settingsSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('tds.manage', input.orgId, ALL_BRANCHES, tx);
  const codes = input.sections.map((s) => s.code);
  const twice = codes.find((c, i) => codes.indexOf(c) !== i);
  if (twice) throw errors.invalid(`Section ${twice} is listed twice.`, 'sections');
  const [snap, org, control] = await Promise.all([tx.get(tdsSettingsRef(input.orgId)), tx.get(db.doc(`orgs/${input.orgId}`)), tx.get(controlRef(input.orgId))]);
  const before = tdsSettingsOf(snap, org, control);
  const sections = input.sections.map((s) => ({ ...s, tags: [...new Set(s.tags)] }));
  tx.set(tdsSettingsRef(input.orgId), { deductor: input.deductor, sections, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  const after: TdsSettings = { deductor: { ...before.deductor, ...input.deductor }, sections };
  const shown = (d: Deductor) => ({ address: d.address, responsible: d.responsible, designation: d.designation });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'config.tds',
    entityType: 'config',
    entityId: 'tds',
    before: { deductor: shown(before.deductor), sections: before.sections.map((s) => `${s.code} ${s.rateBp / 100}%${s.active ? '' : ' (off)'}`) },
    after: { deductor: shown(after.deductor), sections: after.sections.map((s) => `${s.code} ${s.rateBp / 100}%${s.active ? '' : ' (off)'}`) },
  });
  return { settings: after };
});
