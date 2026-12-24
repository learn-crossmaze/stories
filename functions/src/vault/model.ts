// Passwords, the password vault (docs/VAULT.md, decisions D82 and D161): what is stored of an entry, where its secrets
// are kept sealed, who may see the list, open a password or see who opened, and the record of every opening.
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import { type Actor, ALL_BRANCHES, coversBranch, type Membership } from '../core/rbac.js';
import type { StaffRef } from '../core/staff.js';
import type { VaultEntryStatus } from '../machines/vault.js';

/**
 * What an entry is for: the devices and accounts a library branch (or its head office) keeps passwords of. DEVICE,
 * WIFI, WEBSITE and OTHER were the first four kinds (D82) and keep their keys, so older entries read as they did.
 */
export const KINDS = [
  'CCTV',
  'WIFI',
  'ROUTER',
  'SCANNER',
  'PAYMENT_MACHINE',
  'PRINTER',
  'KIOSK',
  'EMAIL',
  'SOCIAL',
  'WEBSITE',
  'DOMAIN',
  'COURIER',
  'GOVERNMENT',
  'BANK',
  'UTILITY',
  'ALARM',
  'LOCKER',
  'SOFTWARE',
  'DEVICE',
  'OTHER',
] as const;
export type VaultKind = (typeof KINDS)[number];

/** Roles and people one entry names; openings a person may try in an hour, and codes they may ask for (the actions' limits). */
export const MAX_ROLES = 20;
export const MAX_PEOPLE = 30;
export const OPENS_PER_HOUR = 30;
export const CODES_PER_HOUR = 20;
/** Longest value kept (a Wi-Fi pass phrase is 63 characters at most; a website's password rarely more than 128). */
export const MAX_VALUE = 500;
/** Longest second secret: a PIN and PUK, or a page of recovery codes. */
export const MAX_EXTRA = 2000;

/**
 * An entry as lists show it: never its secrets, which are kept apart (`secretRef`) and leave only through `vault-open`.
 */
export interface VaultEntry {
  /** The branch, or null: the whole organisation (head office's accounts: the domain, the bank, the GST portal). */
  branchId: string | null;
  name: string;
  kind: VaultKind;
  /** The account's user name, or the network's name for Wi-Fi ('' when none). Not secret. */
  username: string;
  /** Its address: a website's link, an IP address, an account number. */
  url: string;
  /** Where it is (the rack in the office, under the counter). Older entries have none. */
  where?: string;
  notes: string;
  /** Whether a second secret (PIN, PUK, recovery codes) is kept beside the password. Older entries have none. */
  hasExtra?: boolean;
  /** Who may open it besides those whose role gives the right: ready-made roles or the organization's own (their ids). */
  roles: string[];
  /** And these people by name. */
  people: StaffRef[];
  peopleUids: string[];
  status: VaultEntryStatus;
  /** When the password was last set, and by whom (the value itself has no history). */
  valueChangedBy: StaffRef;
  /** How many times it was opened, and the last time. */
  shown: number;
  lastShownBy: StaffRef | null;
  createdBy: StaffRef;
}

export const entriesCol = (orgId: string) => db.collection(`orgs/${orgId}/vaultEntries`);
/** The sealed secrets, one document per entry, apart from the entry so no list or read of the entry can carry them. */
export const secretRef = (orgId: string, entryId: string) => db.doc(`orgs/${orgId}/vaultSecrets/${entryId}`);
/** The record of each opening (who, which entry, when), for "Who opened what". */
export const showsCol = (orgId: string) => db.collection(`orgs/${orgId}/vaultShows`);
/** The code waiting to open one entry, one per person in an organisation (open.ts). */
export const codeRef = (orgId: string, uid: string) => db.doc(`orgs/${orgId}/vaultCodes/${uid}`);
/** The fields of `secretRef` that hold the sealed password and second secret (each bound into its seal, core/secrets.ts). */
export const VALUE_FIELD = 'value';
export const EXTRA_FIELD = 'extra';

/** The place a right is checked at: the entry's branch, or every branch for an entry of the whole organisation. */
export const placeOf = (branchId: string | null) => branchId ?? ALL_BRANCHES;

/** An entry read in a transaction, or as it is now (null); not found: refused. */
export async function loadEntry(tx: Pick<Transaction, 'get'> | null, orgId: string, entryId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; entry: VaultEntry }> {
  const ref = entriesCol(orgId).doc(entryId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Entry');
  const entry = snap.data() as VaultEntry;
  return { ref, snap, entry: { ...entry, branchId: entry.branchId ?? null } };
}

/**
 * Of these places (a branch, or null for the whole organisation's), those where Passwords is On for the caller now. A
 * list across every branch passes the router while the module is On somewhere, so it leaves out the entries and the
 * openings of a branch where it is switched off, as a call about that branch would be refused (an active Super Admin
 * meets an Upcoming module as On, as at the router).
 */
export async function placesOn(orgId: string, caller: { uid: string }, places: Iterable<string | null>): Promise<Set<string | null>> {
  const on = new Set<string | null>();
  for (const place of new Set(places)) {
    try {
      await requireModuleAt(orgId, 'vault', place, caller);
      on.add(place);
    } catch (e) {
      if (!(e instanceof AppError && e.reason === 'MODULE_OFF')) throw e;
    }
  }
  return on;
}

/** Whether a membership works where an entry is: at its branch, or anywhere in the organisation for one of the whole organisation. */
export const worksWhere = (m: Pick<Membership, 'branchIds'> | null, branchId: string | null) => !!m && (branchId === null || coversBranch(m.branchIds ?? [], branchId));

/** Whether an entry names one of these roles or this person. */
export function namedOn(entry: Pick<VaultEntry, 'roles' | 'peopleUids'>, uid: string, m: Pick<Membership, 'roles' | 'customRoles'> | null): boolean {
  const held = new Set<string>([...(m?.roles ?? []), ...(m?.customRoles ?? [])]);
  return entry.peopleUids.includes(uid) || entry.roles.some((r) => held.has(r));
}

/**
 * The caller's rights over an entry, each checked at its place (the branch, or every branch for the whole
 * organisation's): keep the vault (`vault.manage`), see every entry (`vault.view`), open any of them
 * (`vault.reveal`), see who opened them (`vault.audit`), and whether the entry is shared with them where they work
 * (one of their roles or their name). Every test is the call's decision, whatever it answers.
 */
export interface Access {
  manage: boolean;
  view: boolean;
  reveal: boolean;
  audit: boolean;
  named: boolean;
}

export async function accessTo(actor: Actor, orgId: string, entry: Pick<VaultEntry, 'branchId' | 'roles' | 'peopleUids'>, tx?: Transaction): Promise<Access> {
  const at = placeOf(entry.branchId);
  const [manage, view, reveal, audit] = await Promise.all([
    actor.can('vault.manage', orgId, at, tx),
    actor.can('vault.view', orgId, at, tx),
    actor.can('vault.reveal', orgId, at, tx),
    actor.can('vault.audit', orgId, at, tx),
  ]);
  const m = await actor.membership(orgId, tx);
  const named = worksWhere(m, entry.branchId) && namedOn(entry, actor.uid, m);
  return { manage, view, reveal, audit, named };
}

/** Who may open an entry: those who keep the vault or hold the right to open there, and those it is shared with. */
export const mayOpen = (a: Access) => a.manage || a.reveal || a.named;
/** Who sees an entry in the list at all. */
export const maySee = (a: Access) => a.manage || a.view || a.reveal || a.named;

const iso = (v: unknown) => (v && typeof (v as { toDate?: unknown }).toDate === 'function' ? (v as FirebaseFirestore.Timestamp).toDate().toISOString() : null);

/**
 * An entry as a list shows it: what it is and where, never a secret. Who may open it is for those who keep the vault;
 * who opened it last, when and how often is part of the openings, so only for those who may see them (`vault.audit`
 * or `vault.manage` there), not for those who only see or open every entry.
 */
export function entryRow(d: DocumentSnapshot, a: Access) {
  const e = d.data() as VaultEntry;
  const seesOpenings = a.audit || a.manage;
  return {
    id: d.id,
    branchId: e.branchId ?? null,
    name: e.name,
    kind: e.kind,
    username: e.username,
    url: e.url,
    where: e.where ?? '',
    notes: e.notes,
    hasExtra: e.hasExtra === true,
    status: e.status,
    canOpen: mayOpen(a),
    canManage: a.manage,
    canAudit: seesOpenings,
    ...(seesOpenings ? { shown: e.shown, lastShownBy: e.lastShownBy, lastShownAt: iso(d.get('lastShownAt')) } : {}),
    // Who may open it is for those who keep the vault; the others only learn that they may.
    ...(a.manage ? { roles: e.roles, people: e.people, valueChangedBy: e.valueChangedBy } : {}),
  };
}
