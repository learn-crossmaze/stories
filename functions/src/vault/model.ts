// The password vault (docs/VAULT.md, decision D82): what is stored of an entry, where its value is kept sealed, who may
// have it shown, and the record of every showing.
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor, coversBranch } from '../core/rbac.js';
import type { StaffRef } from '../core/staff.js';
import type { VaultEntryStatus } from '../machines/vault.js';

export const KINDS = ['DEVICE', 'WIFI', 'WEBSITE', 'OTHER'] as const;
export type VaultKind = (typeof KINDS)[number];

/** Roles and people one entry names; showings a person may ask for in an hour (the action's limit). */
export const MAX_ROLES = 20;
export const MAX_PEOPLE = 30;
export const SHOWS_PER_HOUR = 30;
/** Longest value kept (a Wi-Fi pass phrase is 63 characters at most; a website's password rarely more than 128). */
export const MAX_VALUE = 500;

/**
 * An entry as lists show it: never its value, which is kept apart (`secretRef`) and leaves only through `vault-show`.
 */
export interface VaultEntry {
  branchId: string;
  name: string;
  kind: VaultKind;
  /** The account's user name, or the network's name for Wi-Fi ('' when none). Not secret. */
  username: string;
  /** Where it is used (a website's address, which device), when that helps. */
  url: string;
  notes: string;
  /** Who may have the value shown at the branch: ready-made roles (BRANCH_OWNER, LIBRARIAN, …) or the organization's own roles (their ids). */
  roles: string[];
  /** And these people by name. */
  people: StaffRef[];
  peopleUids: string[];
  status: VaultEntryStatus;
  /** When the value was last set, and by whom (the value itself has no history). */
  valueChangedBy: StaffRef;
  /** How many times it was shown, and the last time. */
  shown: number;
  lastShownBy: StaffRef | null;
  createdBy: StaffRef;
}

export const entriesCol = (orgId: string) => db.collection(`orgs/${orgId}/vaultEntries`);
/** The sealed value, one document per entry, apart from the entry so no list or read of the entry can carry it. */
export const secretRef = (orgId: string, entryId: string) => db.doc(`orgs/${orgId}/vaultSecrets/${entryId}`);
/** The record of each showing (who, which entry, when), for the access report. */
export const showsCol = (orgId: string) => db.collection(`orgs/${orgId}/vaultShows`);
/** The field of `secretRef` that holds the sealed value (also bound into the seal, core/secrets.ts). */
export const VALUE_FIELD = 'value';

/** An entry read in a transaction, or as it is now (null); not found: refused. */
export async function loadEntry(tx: Pick<Transaction, 'get'> | null, orgId: string, entryId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; entry: VaultEntry }> {
  const ref = entriesCol(orgId).doc(entryId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Entry');
  return { ref, snap, entry: snap.data() as VaultEntry };
}

/** Whether the person may have an entry's value shown: as one who keeps the vault at its branch, or named on it. */
export interface Access {
  manage: boolean;
  named: boolean;
}

/**
 * The caller's access to an entry at its branch: keeps the vault there (`vault.manage`), or works there and holds one of
 * the roles it names, or is named on it. Every test is the call's decision, whatever it answers.
 */
export async function accessTo(actor: Actor, orgId: string, entry: Pick<VaultEntry, 'branchId' | 'roles' | 'peopleUids'>, tx?: Transaction): Promise<Access> {
  const manage = await actor.can('vault.manage', orgId, entry.branchId, tx);
  const m = await actor.membership(orgId, tx);
  const here = !!m && coversBranch(m.branchIds ?? [], entry.branchId);
  const held = new Set<string>([...(m?.roles ?? []), ...(m?.customRoles ?? [])]);
  const named = here && (entry.peopleUids.includes(actor.uid) || entry.roles.some((r) => held.has(r)));
  return { manage, named };
}

/** An entry as a list shows it: what it is and who may see it, never its value. */
export function entryRow(d: DocumentSnapshot, withAccess: boolean) {
  const e = d.data() as VaultEntry;
  return {
    id: d.id,
    branchId: e.branchId,
    name: e.name,
    kind: e.kind,
    username: e.username,
    url: e.url,
    notes: e.notes,
    status: e.status,
    // Who may see it is for those who keep the vault; the others only learn that they may.
    ...(withAccess ? { roles: e.roles, people: e.people, shown: e.shown, lastShownBy: e.lastShownBy, valueChangedBy: e.valueChangedBy } : {}),
  };
}
