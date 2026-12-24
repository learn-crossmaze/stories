// Passwords' entries (docs/VAULT.md, D82, D161): the list across the branches a person sees (never a secret), adding
// and changing an entry and its secrets (sealed, core/secrets.ts; no history kept), archiving and bringing back, who may
// be chosen, and "Who opened what". Opening a password is open.ts.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { sealSecret } from '../core/secrets.js';
import { branchStaff, staffAtBranch, staffOf, type StaffRef } from '../core/staff.js';
import { ROLES } from '../generated/rbac.js';
import { vaultEntryMachine } from '../machines/vault.js';
import {
  accessTo,
  entriesCol,
  entryRow,
  EXTRA_FIELD,
  KINDS,
  loadEntry,
  MAX_EXTRA,
  MAX_PEOPLE,
  MAX_ROLES,
  MAX_VALUE,
  maySee,
  placeOf,
  placesOn,
  secretRef,
  showsCol,
  VALUE_FIELD,
  type VaultEntry,
  worksWhere,
} from './model.js';

const doer = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The ready-made roles an entry may name: those held at a branch (a Super Admin is not on a branch's staff). */
const BRANCH_ROLES = (Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((r) => ROLES[r].scope !== 'platform');

/** The custom roles collection (organization/roles.ts), read here only to check that a role named on an entry exists. */
const customRole = (roleId: string) => db.doc(`roles/${roleId}`);

/** The most entries one list returns (an organisation keeps a few dozen per branch); past it the list says it was cut. */
const LIST_LIMIT = 500;
/** Branches one query names at most (Firestore's limit for `in`). */
const IN_CHUNK = 30;

/**
 * The entries a person sees, by name, never with a secret: of one branch, or (no branch) of every branch they work at
 * and the whole organisation's. Those who see every entry at a place (`vault.view`, `vault.reveal` or `vault.manage`
 * there) see them all; anyone else sees the active entries shared with them (by one of their roles or by name).
 * Archived entries (`show: ARCHIVED`) only to those who keep the vault at their place. Each row says what the person
 * may do with it.
 *
 * Across branches, only the places the person works at are read (all of them for staff of every branch and a Super
 * Admin), so another branch's entries never take up the list, and the entries of a branch where Passwords is off are
 * left out. `cut` says that more entries match than the list returns.
 */
export const list = query('vault-list', z.strictObject({ orgId: id, branchId: id.nullable().default(null), show: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE') }), async ({ actor, input }) => {
  const { orgId, branchId, show } = input;
  const m = await actor.membership(orgId);
  if (branchId !== null) {
    if (!worksWhere(m, branchId) && !(await actor.can('vault.view', orgId, branchId))) throw errors.forbidden();
    if (show === 'ARCHIVED') await actor.require('vault.manage', orgId, branchId);
  } else if (!m) {
    // Not on the organisation's staff: only a Super Admin, who sees every entry.
    if (!actor.asSuperAdmin()) throw errors.forbidden();
  }
  const base = entriesCol(orgId).where('status', '==', show);
  const scope = m?.branchIds ?? [];
  // Rights reach no further than the membership's branches (core/rbac.ts), so these are the only places to read.
  const queries =
    branchId !== null
      ? [base.where('branchId', '==', branchId)]
      : actor.asSuperAdmin() || scope.includes(ALL_BRANCHES)
        ? [base]
        : [base.where('branchId', '==', null), ...chunks(scope, IN_CHUNK).map((ids) => base.where('branchId', 'in', ids))];
  const snaps = await Promise.all(
    queries.map((q) =>
      q
        .orderBy('name')
        .limit(LIST_LIMIT + 1)
        .get(),
    ),
  );
  let cut = snaps.some((s) => s.size > LIST_LIMIT);
  const docs = snaps.flatMap((s) => s.docs.slice(0, LIST_LIMIT));
  if (snaps.length > 1) docs.sort((x, y) => byName(x.get('name') as string, y.get('name') as string));
  const on =
    branchId !== null
      ? null
      : await placesOn(
          orgId,
          actor,
          docs.map((d) => (d.get('branchId') as string | null | undefined) ?? null),
        );
  const rows = [];
  for (const d of docs) {
    const e = d.data() as VaultEntry;
    const place = e.branchId ?? null;
    if (on && !on.has(place)) continue;
    // An organisation-wide read brings every branch's entries: one at a branch the person doesn't work at gives them
    // no right and can't be shared with them (accessTo), so it is left out here.
    const a = await accessTo(actor, orgId, { ...e, branchId: place });
    if (show === 'ARCHIVED' ? !a.manage : !maySee(a)) continue;
    if (rows.length === LIST_LIMIT) {
      cut = true;
      break;
    }
    rows.push(entryRow(d, a));
  }
  const [canAdd, canAddForOrganisation, canAudit] = await Promise.all([
    branchId !== null ? actor.can('vault.manage', orgId, branchId) : actor.can('vault.manage', orgId),
    actor.can('vault.manage', orgId, ALL_BRANCHES),
    branchId !== null
      ? Promise.all([actor.can('vault.audit', orgId, branchId), actor.can('vault.manage', orgId, branchId)]).then(([x, y]) => x || y)
      : Promise.all([actor.can('vault.audit', orgId), actor.can('vault.manage', orgId)]).then(([x, y]) => x || y),
  ]);
  return { entries: rows, cut, canAdd, canAddForOrganisation, canAudit };
});

/** A list in pieces of at most `size`. */
function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Names in the order Firestore sorts them (by code point), so lists merged from several queries keep one order. */
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const saveSchema = z.strictObject({
  orgId: id,
  /** The branch, or null: the whole organisation (needs the vault for every branch). */
  branchId: id.nullable(),
  /** null: a new entry. */
  vaultEntryId: id.nullable().default(null),
  name: z.string().trim().min(2, 'Give it a name people will recognise.').max(80),
  kind: z.enum(KINDS),
  username: z.string().trim().max(200).default(''),
  url: z.string().trim().max(300).default(''),
  where: z.string().trim().max(160).default(''),
  notes: z.string().trim().max(1000).default(''),
  roles: z.array(z.string().trim().min(1).max(64)).max(MAX_ROLES).default([]),
  peopleUids: z.array(id).max(MAX_PEOPLE).default([]),
  /** The password: needed for a new entry; on a change, left out to keep the one stored. Never stored as written. */
  value: z.string().min(1, 'Enter the password.').max(MAX_VALUE).optional(),
  /** The second secret (PIN, PUK, recovery codes): left out to keep the one stored (or to have none). */
  extra: z.string().min(1).max(MAX_EXTRA).optional(),
  /** Takes the stored second secret away. */
  removeExtra: z.boolean().default(false),
});

/** Someone on the organisation's staff (any branch), for an entry of the whole organisation. */
async function staffInOrg(tx: Transaction, orgId: string, uid: string, field: string): Promise<StaffRef> {
  const snap = await tx.get(db.doc(`users/${uid}/memberships/${orgId}`));
  const m = snap.exists ? (snap.data() as Membership) : null;
  if (!m || m.status !== 'ACTIVE') throw errors.invalid('Choose someone who works in the organisation.', field);
  return { uid, name: m.displayName || m.email || 'Staff member' };
}

/**
 * Adds an entry to a branch's passwords or the whole organisation's, or changes one (not while archived), by those
 * who keep the vault there (every branch for the whole organisation's). The password and the second secret are sealed
 * for their own document before they are written (core/secrets.ts), each bound to its field; a new one replaces the
 * old, which is not kept anywhere. The audit records that a secret changed, never what it is; the result is only the
 * entry's id.
 */
export const save = command('vault-save', saveSchema, async ({ actor, input, requestId }, tx) => {
  const { orgId, branchId } = input;
  await actor.require('vault.manage', orgId, placeOf(branchId), tx);
  const ref = input.vaultEntryId ? entriesCol(orgId).doc(input.vaultEntryId) : entriesCol(orgId).doc();
  const existing = input.vaultEntryId ? await tx.get(ref) : null;
  const was = existing?.exists ? (existing.data() as VaultEntry) : null;
  if (existing && !was) throw errors.notFound('Entry');
  if (was && (was.branchId ?? null) !== branchId) throw errors.invalid('An entry stays at the branch it was made for.', 'branchId');
  if (was && was.status !== 'ACTIVE') throw errors.conflict('VAULT_ARCHIVED');
  if (!was && input.value === undefined) throw errors.invalid('Enter the password.', 'value');
  if (input.extra !== undefined && input.removeExtra) throw errors.invalid('Either type a new PIN or recovery code, or take it away, not both.', 'extra');

  const roles = [...new Set(input.roles)];
  const custom = roles.filter((r) => !(BRANCH_ROLES as string[]).includes(r));
  const customSnaps = custom.length ? await tx.getAll(...custom.map(customRole)) : [];
  for (const s of customSnaps) {
    const roleOrg = s.get('orgId') as string | null | undefined;
    if (!s.exists || s.get('status') !== 'ACTIVE' || (roleOrg !== null && roleOrg !== orgId)) throw errors.invalid('Choose roles from the list.', 'roles');
  }
  const uids = [...new Set(input.peopleUids)];
  const people: StaffRef[] = [];
  for (const [i, uid] of uids.entries()) {
    people.push(branchId === null ? await staffInOrg(tx, orgId, uid, `peopleUids.${i}`) : await staffAtBranch(tx, orgId, branchId, uid, `peopleUids.${i}`));
  }
  // Those whose role gives the right to open open every entry at their place; the sharing below adds others.
  const me = staffOf(actor);
  const hasExtra = input.extra !== undefined ? true : input.removeExtra ? false : was?.hasExtra === true;
  const fields = {
    branchId,
    name: input.name,
    kind: input.kind,
    username: input.username,
    url: input.url,
    where: input.where,
    notes: input.notes,
    hasExtra,
    roles,
    people,
    peopleUids: people.map((p) => p.uid),
  };
  const valueChanged = input.value !== undefined;
  const extraChanged = input.extra !== undefined || (input.removeExtra && was?.hasExtra === true);
  if (was) tx.update(ref, { ...fields, ...(valueChanged ? { valueChangedBy: me, valueChangedAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() });
  else {
    const entry: VaultEntry = { ...fields, status: vaultEntryMachine.start('ACTIVE'), valueChangedBy: me, shown: 0, lastShownBy: null, createdBy: me };
    tx.create(ref, { ...entry, valueChangedAt: FieldValue.serverTimestamp(), lastShownAt: null, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  }
  const sealedAt = secretRef(orgId, ref.id);
  const secrets: Record<string, unknown> = {};
  if (valueChanged) secrets[VALUE_FIELD] = sealSecret(input.value!, sealedAt, VALUE_FIELD);
  if (input.extra !== undefined) secrets[EXTRA_FIELD] = sealSecret(input.extra, sealedAt, EXTRA_FIELD);
  else if (input.removeExtra && was) secrets[EXTRA_FIELD] = FieldValue.delete();
  // A new secret overwrites its field: the earlier one is gone, not kept beside it.
  if (!was) tx.set(sealedAt, { ...secrets, branchId, updatedAt: FieldValue.serverTimestamp() });
  else if (Object.keys(secrets).length) tx.set(sealedAt, { ...secrets, branchId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const summary = (e: Pick<VaultEntry, 'name' | 'kind' | 'roles' | 'people'> & { where?: string; branchId: string | null }) => ({
    name: e.name,
    kind: e.kind,
    where: e.where ?? '',
    branchId: e.branchId ?? null,
    roles: e.roles,
    people: e.people.map((p) => p.name),
  });
  recordAudit(tx, doer(actor, requestId), orgId, {
    action: was ? 'vault.update' : 'vault.create',
    entityType: 'vaultEntry',
    entityId: ref.id,
    branchId,
    before: was ? summary({ ...was, branchId: was.branchId ?? null }) : null,
    after: { ...summary(fields), valueChanged, extraChanged },
  });
  return { vaultEntryId: ref.id };
});

const statusSchema = z.strictObject({ orgId: id, vaultEntryId: id, reason });

/** Archives an entry (the device or account is gone): nobody can open it until it is brought back. */
export const archive = command('vault-archive', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, entry } = await loadEntry(tx, input.orgId, input.vaultEntryId);
  await actor.require('vault.manage', input.orgId, placeOf(entry.branchId), tx);
  if (entry.status === 'ARCHIVED') throw errors.conflict('VAULT_ARCHIVED');
  const status = vaultEntryMachine.assert(entry.status, 'ARCHIVED', { action: 'vault.archive' });
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'vault.archive',
    entityType: 'vaultEntry',
    entityId: input.vaultEntryId,
    branchId: entry.branchId,
    reason: input.reason,
    before: { status: entry.status },
    after: { status },
  });
  return { vaultEntryId: input.vaultEntryId, status };
});

/** Brings an archived entry back into use. */
export const restore = command('vault-restore', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, entry } = await loadEntry(tx, input.orgId, input.vaultEntryId);
  await actor.require('vault.manage', input.orgId, placeOf(entry.branchId), tx);
  if (entry.status === 'ACTIVE') throw errors.conflict('NOT_ARCHIVED', 'This entry is in use already.');
  const status = vaultEntryMachine.assert(entry.status, 'ACTIVE', { action: 'vault.restore' });
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'vault.restore',
    entityType: 'vaultEntry',
    entityId: input.vaultEntryId,
    branchId: entry.branchId,
    reason: input.reason,
    before: { status: entry.status },
    after: { status },
  });
  return { vaultEntryId: input.vaultEntryId, status };
});

/**
 * Who may be chosen for an entry: the staff of its branch (or of the whole organisation; names only), the ready-made
 * roles and the organization's own.
 */
export const choices = query('vault-choices', z.strictObject({ orgId: id, branchId: id.nullable() }), async ({ actor, input }) => {
  await actor.require('vault.manage', input.orgId, placeOf(input.branchId));
  const [everyone, own, everyOrg] = await Promise.all([
    input.branchId === null ? orgStaff(input.orgId) : branchStaff(input.orgId, input.branchId),
    db.collection('roles').where('orgId', '==', input.orgId).get(),
    db.collection('roles').where('orgId', '==', null).get(),
  ]);
  const customs = [...own.docs, ...everyOrg.docs].filter((d) => d.get('status') === 'ACTIVE').map((d) => ({ id: d.id, label: d.get('name') as string, custom: true }));
  return {
    staff: everyone.map(({ uid, name }) => ({ uid, name })),
    roles: [...BRANCH_ROLES.map((r) => ({ id: r as string, label: ROLES[r].label, custom: false })), ...customs.sort((a, b) => a.label.localeCompare(b.label))],
  };
});

/** Everyone on an organisation's staff (names only), for an entry of the whole organisation. */
async function orgStaff(orgId: string): Promise<StaffRef[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .map((m) => ({ uid: m.uid, name: m.displayName || m.email || 'Staff member' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The most openings one list returns. */
const REPORT_LIMIT = 300;

/**
 * "Who opened what": every opening of a password (who, which entry, when), newest first, for those who may see the
 * openings (`vault.audit`, or `vault.manage`) — of one entry, of a branch, or (with every branch) of the whole
 * organisation, less the branches where Passwords is off.
 */
export const report = query('vault-report', z.strictObject({ orgId: id, branchId: id.nullable().default(null), vaultEntryId: id.nullable().default(null) }), async ({ actor, input }) => {
  const sees = async (place: string) => (await actor.can('vault.audit', input.orgId, place)) || (await actor.can('vault.manage', input.orgId, place));
  let q;
  if (input.vaultEntryId) {
    const { entry } = await loadEntry(null, input.orgId, input.vaultEntryId);
    if (!(await sees(placeOf(entry.branchId)))) throw errors.forbidden();
    q = showsCol(input.orgId).where('entryId', '==', input.vaultEntryId);
  } else if (input.branchId) {
    if (!(await sees(input.branchId))) throw errors.forbidden();
    q = showsCol(input.orgId).where('branchId', '==', input.branchId);
  } else {
    if (!(await sees(ALL_BRANCHES))) throw errors.forbidden();
    q = showsCol(input.orgId);
  }
  const snap = await q.orderBy('at', 'desc').limit(REPORT_LIMIT).get();
  // Across every branch, the openings of a branch where Passwords is off are left out (the router checks a named
  // entry or branch itself).
  const placeOfShow = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get('branchId') as string | null | undefined) ?? null;
  const on = input.vaultEntryId || input.branchId ? null : await placesOn(input.orgId, actor, snap.docs.map(placeOfShow));
  return {
    shows: snap.docs
      .filter((d) => !on || on.has(placeOfShow(d)))
      .map((d) => {
        const at = d.get('at') as FirebaseFirestore.Timestamp | null;
        return {
          id: d.id,
          entryId: d.get('entryId') as string,
          entryName: d.get('entryName') as string,
          branchId: (d.get('branchId') as string | null | undefined) ?? null,
          by: d.get('by') as StaffRef,
          at: at ? at.toDate().toISOString() : null,
        };
      }),
  };
});
