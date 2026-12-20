// The password vault's entries (docs/VAULT.md, D82): the list (never a value), adding and changing an entry and its
// value (sealed, core/secrets.ts; no history kept), archiving and bringing back, who may be chosen, and the access
// report of every showing. Showing a value is show.ts.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { sealSecret } from '../core/secrets.js';
import { branchStaff, staffAtBranch, staffOf, type StaffRef } from '../core/staff.js';
import { ROLES } from '../generated/rbac.js';
import { vaultEntryMachine } from '../machines/vault.js';
import { entriesCol, entryRow, KINDS, loadEntry, MAX_PEOPLE, MAX_ROLES, MAX_VALUE, secretRef, showsCol, VALUE_FIELD, type VaultEntry } from './model.js';

const doer = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The ready-made roles an entry may name: those held at a branch (a Super Admin is not on a branch's staff). */
const BRANCH_ROLES = (Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((r) => ROLES[r].scope !== 'platform');

/** The custom roles collection (organization/roles.ts), read here only to check that a role named on an entry exists. */
const customRole = (roleId: string) => db.doc(`roles/${roleId}`);

/**
 * The entries of a branch, by name, never with their values. Those who keep the vault there see every entry (archived
 * ones with `show: ARCHIVED`) and who may see each; anyone else working at the branch sees the active entries shared
 * with them (by one of their roles or by name), and nothing else.
 */
export const list = query(
  'vault-list',
  z.strictObject({ orgId: id, branchId: id, show: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE') }),
  async ({ actor, input }) => {
    const manage = await actor.can('vault.manage', input.orgId, input.branchId);
    const m = manage ? null : await actor.membership(input.orgId);
    if (!manage && !(m && coversBranch(m.branchIds ?? [], input.branchId))) throw errors.forbidden();
    if (!manage && input.show === 'ARCHIVED') throw errors.forbidden('Only those who keep the vault see archived entries.');
    const snap = await entriesCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', input.show).orderBy('name').limit(300).get();
    if (manage) return { entries: snap.docs.map((d) => entryRow(d, true)), canManage: true };
    // Their own roles and name pick what they see: an ownership decision.
    actor.recordDecision();
    const held = new Set<string>([...(m!.roles ?? []), ...(m!.customRoles ?? [])]);
    const mine = snap.docs.filter((d) => {
      const e = d.data() as VaultEntry;
      return e.peopleUids.includes(actor.uid) || e.roles.some((r) => held.has(r));
    });
    return { entries: mine.map((d) => entryRow(d, false)), canManage: false };
  },
);

const saveSchema = z.strictObject({
  orgId: id,
  branchId: id,
  /** null: a new entry. */
  vaultEntryId: id.nullable().default(null),
  name: z.string().trim().min(2, 'Give it a name people will recognise.').max(80),
  kind: z.enum(KINDS),
  username: z.string().trim().max(200).default(''),
  url: z.string().trim().max(300).default(''),
  notes: z.string().trim().max(1000).default(''),
  roles: z.array(z.string().trim().min(1).max(64)).max(MAX_ROLES).default([]),
  peopleUids: z.array(id).max(MAX_PEOPLE).default([]),
  /** The password: needed for a new entry; on a change, left out to keep the one stored. Never stored as written. */
  value: z.string().min(1, 'Enter the password.').max(MAX_VALUE).optional(),
});

/**
 * Adds an entry to a branch's vault, or changes one (not while archived), by those who keep the vault there. The value
 * is sealed for its own document before it is written (core/secrets.ts); a new value replaces the old one, which is
 * not kept anywhere. The audit records that the value changed, never what it is; the result is only the entry's id.
 */
export const save = command(
  'vault-save',
  saveSchema,
  async ({ actor, input, requestId }, tx) => {
    const { orgId, branchId } = input;
    await actor.require('vault.manage', orgId, branchId, tx);
    const ref = input.vaultEntryId ? entriesCol(orgId).doc(input.vaultEntryId) : entriesCol(orgId).doc();
    const existing = input.vaultEntryId ? await tx.get(ref) : null;
    const was = existing?.exists ? (existing.data() as VaultEntry) : null;
    if (existing && !was) throw errors.notFound('Entry');
    if (was && was.branchId !== branchId) throw errors.invalid('An entry stays at the branch it was made for.', 'branchId');
    if (was && was.status !== 'ACTIVE') throw errors.conflict('VAULT_ARCHIVED');
    if (!was && input.value === undefined) throw errors.invalid('Enter the password.', 'value');

    const roles = [...new Set(input.roles)];
    const custom = roles.filter((r) => !(BRANCH_ROLES as string[]).includes(r));
    const customSnaps = custom.length ? await tx.getAll(...custom.map(customRole)) : [];
    for (const s of customSnaps) {
      const roleOrg = s.get('orgId') as string | null | undefined;
      if (!s.exists || s.get('status') !== 'ACTIVE' || (roleOrg !== null && roleOrg !== orgId)) throw errors.invalid('Choose roles from the list.', 'roles');
    }
    const uids = [...new Set(input.peopleUids)];
    const people: StaffRef[] = [];
    for (const [i, uid] of uids.entries()) people.push(await staffAtBranch(tx, orgId, branchId, uid, `peopleUids.${i}`));
    if (!roles.length && !people.length) throw errors.invalid('Choose at least one role or person who may see it.', 'roles');

    const me = staffOf(actor);
    const fields = {
      branchId, name: input.name, kind: input.kind, username: input.username, url: input.url, notes: input.notes,
      roles, people, peopleUids: people.map((p) => p.uid),
    };
    const valueChanged = input.value !== undefined;
    if (was) tx.update(ref, { ...fields, ...(valueChanged ? { valueChangedBy: me, valueChangedAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() });
    else {
      const entry: VaultEntry = { ...fields, status: vaultEntryMachine.start('ACTIVE'), valueChangedBy: me, shown: 0, lastShownBy: null, createdBy: me };
      tx.create(ref, { ...entry, valueChangedAt: FieldValue.serverTimestamp(), lastShownAt: null, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
    if (valueChanged) {
      const sealedAt = secretRef(orgId, ref.id);
      // Overwritten whole: the earlier value is gone, not kept beside the new one.
      tx.set(sealedAt, { [VALUE_FIELD]: sealSecret(input.value!, sealedAt, VALUE_FIELD), branchId, updatedAt: FieldValue.serverTimestamp() });
    }
    const summary = (e: Pick<VaultEntry, 'name' | 'kind' | 'roles' | 'people'>) => ({ name: e.name, kind: e.kind, roles: e.roles, people: e.people.map((p) => p.name) });
    recordAudit(tx, doer(actor, requestId), orgId, {
      action: was ? 'vault.update' : 'vault.create', entityType: 'vaultEntry', entityId: ref.id, branchId,
      before: was ? summary(was) : null, after: { ...summary(fields), valueChanged },
    });
    return { vaultEntryId: ref.id };
  },
);

const statusSchema = z.strictObject({ orgId: id, vaultEntryId: id, reason });

/** Archives an entry (the device or account is gone): nobody can have its value shown until it is brought back. */
export const archive = command('vault-archive', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, entry } = await loadEntry(tx, input.orgId, input.vaultEntryId);
  await actor.require('vault.manage', input.orgId, entry.branchId, tx);
  if (entry.status === 'ARCHIVED') throw errors.conflict('VAULT_ARCHIVED');
  const status = vaultEntryMachine.assert(entry.status, 'ARCHIVED', { action: 'vault.archive' });
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'vault.archive', entityType: 'vaultEntry', entityId: input.vaultEntryId, branchId: entry.branchId, reason: input.reason, before: { status: entry.status }, after: { status },
  });
  return { vaultEntryId: input.vaultEntryId, status };
});

/** Brings an archived entry back into use. */
export const restore = command('vault-restore', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, entry } = await loadEntry(tx, input.orgId, input.vaultEntryId);
  await actor.require('vault.manage', input.orgId, entry.branchId, tx);
  if (entry.status === 'ACTIVE') throw errors.conflict('NOT_ARCHIVED', 'This entry is in use already.');
  const status = vaultEntryMachine.assert(entry.status, 'ACTIVE', { action: 'vault.restore' });
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'vault.restore', entityType: 'vaultEntry', entityId: input.vaultEntryId, branchId: entry.branchId, reason: input.reason, before: { status: entry.status }, after: { status },
  });
  return { vaultEntryId: input.vaultEntryId, status };
});

/** Who may be chosen for an entry at a branch: its staff (names only), the ready-made roles and the organization's own. */
export const choices = query('vault-choices', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('vault.manage', input.orgId, input.branchId);
  const [staff, own, everyOrg] = await Promise.all([
    branchStaff(input.orgId, input.branchId),
    db.collection('roles').where('orgId', '==', input.orgId).get(),
    db.collection('roles').where('orgId', '==', null).get(),
  ]);
  const customs = [...own.docs, ...everyOrg.docs].filter((d) => d.get('status') === 'ACTIVE').map((d) => ({ id: d.id, label: d.get('name') as string, custom: true }));
  return {
    staff: staff.map(({ uid, name }) => ({ uid, name })),
    roles: [...BRANCH_ROLES.map((r) => ({ id: r as string, label: ROLES[r].label, custom: false })), ...customs.sort((a, b) => a.label.localeCompare(b.label))],
  };
});

/**
 * The access report: every showing of a value (who, which entry, when), newest first, for those who keep the vault —
 * of one entry, of a branch, or (with access to every branch) of the whole organization.
 */
export const report = query(
  'vault-report',
  z.strictObject({ orgId: id, branchId: id.nullable().default(null), vaultEntryId: id.nullable().default(null) }),
  async ({ actor, input }) => {
    let q;
    if (input.vaultEntryId) {
      const { entry } = await loadEntry(null, input.orgId, input.vaultEntryId);
      await actor.require('vault.manage', input.orgId, entry.branchId);
      q = showsCol(input.orgId).where('entryId', '==', input.vaultEntryId);
    } else if (input.branchId) {
      await actor.require('vault.manage', input.orgId, input.branchId);
      q = showsCol(input.orgId).where('branchId', '==', input.branchId);
    } else {
      await actor.require('vault.manage', input.orgId, ALL_BRANCHES);
      q = showsCol(input.orgId);
    }
    const snap = await q.orderBy('at', 'desc').limit(300).get();
    return {
      shows: snap.docs.map((d) => {
        const at = d.get('at') as FirebaseFirestore.Timestamp | null;
        return { id: d.id, entryId: d.get('entryId') as string, entryName: d.get('entryName') as string, branchId: d.get('branchId') as string, by: d.get('by') as StaffRef, at: at ? at.toDate().toISOString() : null };
      }),
    };
  },
);
