import { StateMachine } from '../core/stateMachine.js';

export const COPY_STATUSES = ['AVAILABLE', 'RESERVED', 'ISSUED', 'IN_TRANSIT', 'UNDER_INSPECTION', 'DAMAGED', 'LOST', 'RETIRED'] as const;
export type CopyStatus = (typeof COPY_STATUSES)[number];

/**
 * A physical copy (docs/CIRCULATION.md). Every desk, shelf, transfer and write-off step moves one through
 * `inventory/copyOps.ts` `transition` or `circulation/allocation.ts`, which check this table; a copy can never, e.g.,
 * be issued while in transit or be un-retired.
 */
export const copyMachine = new StateMachine<CopyStatus>({
  name: 'copy',
  title: 'copy',
  collection: 'orgs/{orgId}/copies',
  summary:
    'A physical copy of a title, held by one branch. How worn it is (NEW, GOOD, FAIR, POOR) is a separate field, recorded ' +
    'as a copy event when it changes; DAMAGED is a status. A retired copy is kept with its history and never comes back. The one ' +
    'exception is a copy added by mistake that nothing has happened to with members: a Super Admin may delete it (D36).',
  states: {
    AVAILABLE: 'available',
    RESERVED: 'reserved for a member',
    ISSUED: 'issued to a member',
    IN_TRANSIT: 'in transit',
    UNDER_INSPECTION: 'waiting for inspection',
    DAMAGED: 'marked damaged',
    LOST: 'marked lost',
    RETIRED: 'retired',
  },
  initial: ['AVAILABLE'],
  transitions: [
    {
      from: 'AVAILABLE',
      to: 'RESERVED',
      note:
        "Set aside for a member's reservation: placed while a copy is on the shelf, or the copy came back to the shelf (inspection passed, " +
        'repaired, received from a transfer, another hold released) or was added while a member waited for its title at the branch.',
    },
    {
      from: 'AVAILABLE',
      to: 'ISSUED',
      note: 'Issued at the desk, in an exchange, or sent out on a home delivery; or a book on loan in an old system brought in by an import.',
      permission: ['loans.issue', 'exchanges.process', 'delivery.assign', 'records.import'],
      action: ['circulation.issue', 'circulation.exchange', 'delivery.dispatch', 'loan.import'],
    },
    { from: 'AVAILABLE', to: 'IN_TRANSIT', note: 'Sent to another branch on a transfer.', permission: 'books.transfer', action: 'transfer.dispatch' },
    { from: 'AVAILABLE', to: 'UNDER_INSPECTION', note: 'Allowed for a copy on the shelf that needs checking; no screen offers it yet.' },
    { from: 'AVAILABLE', to: 'DAMAGED', note: 'Allowed for a copy found damaged on the shelf; no screen offers it yet (damage is recorded at inspection).' },
    { from: 'AVAILABLE', to: 'LOST', note: 'Missing from the shelf (a copy on loan is declared lost through its loan).', permission: 'copies.writeOff', action: 'copy.markLost' },
    { from: 'AVAILABLE', to: 'RETIRED', note: 'Withdrawn for good; the record and its history stay.', permission: 'copies.writeOff', action: 'copy.retire' },
    {
      from: 'RESERVED',
      to: 'AVAILABLE',
      note: 'Its hold ended (the reservation was cancelled, or not collected in time): back on the shelf, or straight on to the next member waiting there.',
      permission: 'reservations.manage',
      by: ['member', 'system'],
      action: ['reservation.cancel', 'reservation.expire'],
    },
    {
      from: 'RESERVED',
      to: 'ISSUED',
      note: 'Collected by the member it was held for: at the desk, in an exchange, or on a home delivery.',
      permission: ['loans.issue', 'exchanges.process', 'delivery.assign'],
      action: ['circulation.issue', 'circulation.exchange', 'delivery.dispatch'],
    },
    {
      from: 'ISSUED',
      to: 'UNDER_INSPECTION',
      note: 'Returned, at any branch (which then holds it): at the desk, in an exchange, or in a delivery bag received.',
      permission: ['loans.return', 'exchanges.process', 'delivery.manage'],
      action: ['circulation.return', 'circulation.exchange', 'delivery.receive'],
    },
    { from: 'ISSUED', to: 'LOST', note: 'The borrower lost it: its loan is declared lost.', permission: 'copies.writeOff', action: 'loan.declareLost' },
    {
      from: 'ISSUED',
      to: 'AVAILABLE',
      note: 'Its loan was brought in by an import that is rolled back before anything else happened to it: the copy is as it was before the import.',
      permission: 'records.import',
      action: 'loan.importUndone',
    },
    {
      from: 'IN_TRANSIT',
      to: 'AVAILABLE',
      note: 'Received at the destination in good order: on its shelf there, or straight to a member waiting there.',
      permission: 'books.transfer',
      action: 'transfer.receive',
    },
    { from: 'IN_TRANSIT', to: 'DAMAGED', note: 'Received at the destination damaged.', permission: 'books.transfer', action: 'transfer.receive' },
    { from: 'IN_TRANSIT', to: 'UNDER_INSPECTION', note: 'Allowed for a copy received to be checked first; the receive screen shelves it or sets it aside instead.' },
    {
      from: 'UNDER_INSPECTION',
      to: 'AVAILABLE',
      note: 'Inspection passed: back on the shelf, or straight to the member who has waited longest for it there.',
      permission: 'copies.manage',
      action: 'copy.inspected',
    },
    { from: 'UNDER_INSPECTION', to: 'DAMAGED', note: 'Inspection found it damaged.', permission: 'copies.manage', action: 'copy.damaged' },
    { from: 'DAMAGED', to: 'AVAILABLE', note: 'Repaired: back on the shelf, or straight to a member waiting.', permission: 'copies.manage', action: 'copy.repair' },
    { from: 'DAMAGED', to: 'LOST', note: 'A damaged copy that can no longer be found.', permission: 'copies.writeOff', action: 'copy.markLost' },
    { from: 'DAMAGED', to: 'RETIRED', note: 'Beyond repair: withdrawn for good.', permission: 'copies.writeOff', action: 'copy.retire' },
    { from: 'LOST', to: 'UNDER_INSPECTION', note: 'Found again: it is checked before it circulates.', permission: 'copies.manage', action: 'copy.found' },
    { from: 'LOST', to: 'RETIRED', note: 'Written off for good.', permission: 'copies.writeOff', action: 'copy.retire' },
  ],
});
