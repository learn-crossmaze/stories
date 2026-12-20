// The password vault (docs/VAULT.md, D82): a branch's passwords, kept sealed on the server. Lists never carry a
// password; `showPassword` returns one, to someone it is shared with, and every showing is recorded. The page keeps it
// only in memory while it is on screen and copies it in the browser. Server: functions/src/vault.
import { call, command } from './api';

export const VAULT_KINDS = ['DEVICE', 'WIFI', 'WEBSITE', 'OTHER'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
/** As the server holds them (functions/src/vault/model.ts). */
export const MAX_ROLES = 20;
export const MAX_PEOPLE = 30;
export const MAX_VALUE = 500;

export interface StaffRef {
  uid: string;
  name: string;
}

export interface VaultEntry {
  id: string;
  branchId: string;
  name: string;
  kind: VaultKind;
  username: string;
  url: string;
  notes: string;
  status: 'ACTIVE' | 'ARCHIVED';
  /** Only for those who keep the vault. */
  roles?: string[];
  people?: StaffRef[];
  shown?: number;
  lastShownBy?: StaffRef | null;
  valueChangedBy?: StaffRef;
}

export interface EntryInput {
  name: string;
  kind: VaultKind;
  username: string;
  url: string;
  notes: string;
  roles: string[];
  peopleUids: string[];
}

export interface Showing {
  id: string;
  entryId: string;
  entryName: string;
  branchId: string;
  by: StaffRef;
  at: string | null;
}

export const listEntries = (orgId: string, branchId: string, show: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') =>
  call<{ entries: VaultEntry[]; canManage: boolean }>('vault-list', { orgId, branchId, show });
/** Saves an entry; `value` left out keeps the stored password (the server never sends it back). */
export const saveEntry = (orgId: string, branchId: string, vaultEntryId: string | null, input: EntryInput, value?: string) =>
  command<{ vaultEntryId: string }>('vault-save', { orgId, branchId, vaultEntryId, ...input, ...(value !== undefined ? { value } : {}) });
export const archiveEntry = (orgId: string, vaultEntryId: string, reason: string) => command('vault-archive', { orgId, vaultEntryId, reason });
export const restoreEntry = (orgId: string, vaultEntryId: string, reason: string) => command('vault-restore', { orgId, vaultEntryId, reason });
export const vaultChoices = (orgId: string, branchId: string) =>
  call<{ staff: StaffRef[]; roles: { id: string; label: string; custom: boolean }[] }>('vault-choices', { orgId, branchId });
/** Who had which password shown, newest first: for those who keep the vault. */
export const vaultReport = (orgId: string, branchId: string | null, vaultEntryId: string | null = null) =>
  call<{ shows: Showing[] }>('vault-report', { orgId, branchId, vaultEntryId }).then((r) => r.shows);
/** One password, shown to someone it is shared with (recorded on the server). Never kept by the page. */
export const showPassword = (orgId: string, vaultEntryId: string) => call<{ value: string }>('vault-show', { orgId, vaultEntryId }).then((r) => r.value);
