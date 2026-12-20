import { StateMachine } from '../core/stateMachine.js';

export const VAULT_ENTRY_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type VaultEntryStatus = (typeof VAULT_ENTRY_STATUSES)[number];

/** A password kept in a branch's vault (vault/; docs/VAULT.md). */
export const vaultEntryMachine = new StateMachine<VaultEntryStatus>({
  name: 'vaultEntry',
  title: 'vault entry',
  collection: 'orgs/{orgId}/vaultEntries',
  summary:
    'A device, Wi-Fi network or account of a branch with its password, kept sealed. In use while active; archived (with a reason) once the device ' +
    'or account is gone, when nobody can see its password; brought back if it was archived by mistake.',
  states: { ACTIVE: 'in use', ARCHIVED: 'archived (its password is not shown)' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'No longer in use (with a reason).', permission: 'vault.manage', action: 'vault.archive' },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Brought back.', permission: 'vault.manage', action: 'vault.restore' },
  ],
});
