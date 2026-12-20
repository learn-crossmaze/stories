import { StateMachine } from '../core/stateMachine.js';

export const PRINT_ITEM_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type PrintItemStatus = (typeof PRINT_ITEM_STATUSES)[number];

/** An item of head office's print and brand kit (printkit/; docs/PRINT_KIT.md). */
export const printItemMachine = new StateMachine<PrintItemStatus>({
  name: 'printItem',
  title: 'print kit item',
  collection: 'printKitItems',
  summary:
    'One thing branches print (a poster, a standee, a card template, a logo), with its versions. Shown to branch managers while active; ' +
    'archived by head office (with a reason) once it is out of date, and brought back if needed. Its files are kept either way; each move is in the platform audit log.',
  states: { ACTIVE: 'in the kit', ARCHIVED: 'archived (not shown to branches)' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'Taken out of the kit (with a reason).', permission: 'printkit.manage' },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Brought back.', permission: 'printkit.manage' },
  ],
});
