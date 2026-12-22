import { StateMachine } from '../core/stateMachine.js';

export const TDS_CHALLAN_STATUSES = ['RECORDED', 'CANCELLED'] as const;
export type TdsChallanStatus = (typeof TDS_CHALLAN_STATUSES)[number];

/** A challan TDS was deposited with (tds/challans.ts; docs/TDS.md §4). */
export const tdsChallanMachine = new StateMachine<TdsChallanStatus>({
  name: 'tdsChallan',
  title: 'TDS challan',
  collection: 'orgs/{orgId}/tdsChallans',
  summary:
    'A challan (ITNS 281) as the bank or the tax portal gave it: its BSR code, date and serial number (once only), the amounts, and the deductions whose TDS it deposits, ' +
    'all of one return and one kind of deductee, adding up to its TDS. Its numbers and amounts can be corrected, and deductions added or taken out, with a reason, ' +
    'by whoever recorded it or someone who changes everyone’s; recorded by mistake, it is cancelled with a reason and its deductions are to deposit again.',
  states: { RECORDED: 'recorded: its deductions count as deposited', CANCELLED: 'cancelled with a reason: its deductions are to deposit again' },
  initial: ['RECORDED'],
  transitions: [
    { from: 'RECORDED', to: 'RECORDED', note: 'Corrected, or deductions added or taken out, with a reason.', permission: ['tds.manage', 'finance.manageAll'], action: 'tds.challanCorrect' },
    { from: 'RECORDED', to: 'CANCELLED', note: 'Cancelled with a reason (recorded by mistake).', permission: ['tds.manage', 'finance.manageAll'], action: 'tds.challanCancel' },
  ],
});
