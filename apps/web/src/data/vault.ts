// Passwords (docs/VAULT.md, D82, D161): the passwords of a branch's devices and accounts, and of the whole
// organisation, kept sealed on the server. Lists never carry a password or a PIN. Opening one takes a code emailed to
// the person each time (`sendOpenCode`, then `openPassword`), and the server records every opening. The page keeps
// what it opened only in memory, for a minute, and copies it in the browser. Server: functions/src/vault.
import { call, command } from './api';

/** As the server lists them (functions/src/vault/model.ts KINDS), in the order the form offers them. */
export const VAULT_KINDS = [
  'CCTV',
  'WIFI',
  'ROUTER',
  'SCANNER',
  'PAYMENT_MACHINE',
  'PRINTER',
  'KIOSK',
  'DEVICE',
  'ALARM',
  'LOCKER',
  'EMAIL',
  'SOCIAL',
  'WEBSITE',
  'DOMAIN',
  'SOFTWARE',
  'COURIER',
  'GOVERNMENT',
  'BANK',
  'UTILITY',
  'OTHER',
] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
/** As the server holds them (functions/src/vault/model.ts). */
export const MAX_ROLES = 20;
export const MAX_PEOPLE = 30;
export const MAX_VALUE = 500;
export const MAX_EXTRA = 2000;

export interface StaffRef {
  uid: string;
  name: string;
}

export interface VaultEntry {
  id: string;
  /** null: an entry of the whole organisation. */
  branchId: string | null;
  name: string;
  kind: VaultKind;
  username: string;
  url: string;
  /** Where the device or account is ("Router under the counter"). */
  where: string;
  notes: string;
  /** Whether a PIN, PUK or recovery code is kept with the password. */
  hasExtra: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  canOpen: boolean;
  canManage: boolean;
  canAudit: boolean;
  /** For those who may see every entry where it is kept. */
  shown?: number;
  lastShownBy?: StaffRef | null;
  lastShownAt?: string | null;
  /** Only for those who keep it. */
  roles?: string[];
  people?: StaffRef[];
  valueChangedBy?: StaffRef;
}

export interface EntryInput {
  name: string;
  kind: VaultKind;
  username: string;
  url: string;
  where: string;
  notes: string;
  roles: string[];
  peopleUids: string[];
}

/** What a save changes about the two secrets: left out keeps the stored one. */
export interface Secrets {
  value?: string;
  extra?: string;
  removeExtra?: boolean;
}

export interface Opening {
  id: string;
  entryId: string;
  entryName: string;
  branchId: string | null;
  by: StaffRef;
  at: string | null;
}

export interface VaultList {
  entries: VaultEntry[];
  /** More entries match than the list returns (500 at most): choosing a branch shows the others. */
  cut?: boolean;
  canAdd: boolean;
  canAddForOrganisation: boolean;
  canAudit: boolean;
}

/** One branch's entries, or (branchId null) every entry the person can see across the organisation. */
export const listEntries = (orgId: string, branchId: string | null, show: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') => call<VaultList>('vault-list', { orgId, branchId, show });
/** Saves an entry; secrets left out keep the stored ones (the server never sends them back). */
export const saveEntry = (orgId: string, branchId: string | null, vaultEntryId: string | null, input: EntryInput, secrets: Secrets = {}) =>
  command<{ vaultEntryId: string }>('vault-save', {
    orgId,
    branchId,
    vaultEntryId,
    ...input,
    ...(secrets.value ? { value: secrets.value } : {}),
    ...(secrets.extra ? { extra: secrets.extra } : {}),
    ...(secrets.removeExtra ? { removeExtra: true } : {}),
  });
export const archiveEntry = (orgId: string, vaultEntryId: string, reason: string) => command('vault-archive', { orgId, vaultEntryId, reason });
export const restoreEntry = (orgId: string, vaultEntryId: string, reason: string) => command('vault-restore', { orgId, vaultEntryId, reason });
export const vaultChoices = (orgId: string, branchId: string | null) => call<{ staff: StaffRef[]; roles: { id: string; label: string; custom: boolean }[] }>('vault-choices', { orgId, branchId });
/** Who opened which password, newest first: one entry, one branch, or (both null) the whole organisation. */
export const vaultReport = (orgId: string, branchId: string | null, vaultEntryId: string | null = null) =>
  call<{ shows: Opening[] }>('vault-report', { orgId, branchId, vaultEntryId }).then((r) => r.shows);
/** Emails the person a code to open this one password; a new code replaces one sent before. */
export const sendOpenCode = (orgId: string, vaultEntryId: string) => call<{ sentTo: string; expiresAt: number; minutes: number; triesLeft: number }>('vault-sendCode', { orgId, vaultEntryId });
export type OpenResult = { opened: true; value: string; extra: string | null; showSeconds: number } | { opened: false; triesLeft: number };
/** Opens the password with the code emailed for it (recorded on the server). What comes back is never kept by the page. */
export const openPassword = (orgId: string, vaultEntryId: string, code: string) => call<OpenResult>('vault-open', { orgId, vaultEntryId, code });
