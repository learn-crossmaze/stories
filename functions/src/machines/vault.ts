import { StateMachine } from '../core/stateMachine.js';

export const VAULT_ENTRY_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type VaultEntryStatus = (typeof VAULT_ENTRY_STATUSES)[number];

/** A password kept in Passwords, for a branch or the whole organisation (vault/; docs/VAULT.md). */
export const vaultEntryMachine = new StateMachine<VaultEntryStatus>({
  name: 'vaultEntry',
  title: 'vault entry',
  collection: 'orgs/{orgId}/vaultEntries',
  summary:
    'A device or account of a branch (or of the whole organisation) with its password and PIN, kept sealed. In use while active; archived (with ' +
    'a reason) once the device or account is gone, when nobody can open it; brought back if it was archived by mistake.',
  states: { ACTIVE: 'in use', ARCHIVED: 'archived (it can’t be opened)' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'No longer in use (with a reason).', permission: 'vault.manage', action: 'vault.archive' },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Brought back.', permission: 'vault.manage', action: 'vault.restore' },
  ],
});
