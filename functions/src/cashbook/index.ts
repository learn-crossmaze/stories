// Cash at branch, the branch cash book (docs/CASHBOOK.md): cash payments flow in from billing and delivery by
// themselves (capture.ts, which those modules import), other cash in and out with a reason, petty cash with its bills
// (head office's top-ups counted once the branch confirms them), handovers to the accountant, reminders when cash is
// held too long or too much, closing the day with the count, corrections, and the reports. Imports only the core and
// the machines, so billing, delivery and expenses can import it without a loop.
import { inModule } from '../core/modules.js';
import * as close from './close.js';
import * as entries from './entries.js';
import * as handovers from './handovers.js';
import * as petty from './petty.js';
import * as reports from './reports.js';
import * as settings from './settings.js';
import * as topups from './topups.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = {
  ...inModule('cashbook', {
    'cash-book': entries.book,
    'cash-record': entries.record,
    'cash-correct': entries.correct,
    'cash-topUpPetty': petty.topUp,
    'cash-spendPetty': petty.spend,
    'cash-receipt': petty.receipt,
    'cash-addSpendFile': petty.addSpendFile,
    'cash-spendFiles': petty.spendFiles,
    'cash-spendFile': petty.spendFile,
    'cash-topups': topups.list,
    'cash-givePetty': topups.give,
    'cash-decideTopup': topups.decide,
    'cash-receivers': handovers.receivers,
    'cash-handovers': handovers.list,
    'cash-handOver': handovers.handOver,
    'cash-receiveHandover': handovers.receive,
    'cash-returnHandover': handovers.sendBack,
    'cash-withdrawHandover': handovers.withdraw,
    'cash-closeDay': close.closeDay,
    'cash-closes': close.closes,
    'cash-month': reports.monthReport,
    'cash-overview': reports.overview,
    'cash-settings': settings.get,
    'cash-saveSettings': settings.save,
  }),
};

export { runCashHeldJob } from './held.js';
