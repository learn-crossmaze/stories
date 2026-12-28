import { StateMachine } from '../core/stateMachine.js';

export const PRINT_ITEM_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type PrintItemStatus = (typeof PRINT_ITEM_STATUSES)[number];

/** An item of the print & brand kit, head office's or an organization's own (printkit/; docs/PRINT_KIT.md). */
export const printItemMachine = new StateMachine<PrintItemStatus>({
  name: 'printItem',
  title: 'print & brand kit item',
  collection: 'printKitItems',
  summary:
    'One thing branches print (a poster, a standee, a bookmark, a card template, a logo), with its versions and files. Head office’s items (`printKitItems`) are shown to every organization; ' +
    'an organization’s own (`orgs/{orgId}/printKitItems`) only to it, a branch’s only at that branch. Shown while active; archived (with a reason) by whoever keeps it once it is out of date, ' +
    'and brought back if needed. Its files are kept either way; each move is in the platform audit log (head office’s) or the organization’s.',
  states: { ACTIVE: 'in the kit', ARCHIVED: 'archived (not shown to branches)' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'Taken out of the kit (with a reason).', permission: ['printkit.manage', 'printkit.own'] },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Brought back.', permission: ['printkit.manage', 'printkit.own'] },
  ],
});
