// Issue, return, exchange, reservations and transfers (circulation router).
import { inModule } from '../core/modules.js';
import * as circulation from './circulation.js';
import * as reservations from './reservations.js';
import * as transfers from './transfers.js';

/** Each action's module (core/modules.ts). */
export const routes = {
  ...inModule('desk', {
    'circulation-issue': circulation.issue,
    'circulation-return': circulation.returnCopies,
    'circulation-exchange': circulation.exchange,
    'circulation-declareLost': circulation.declareLost,
  }),
  ...inModule('reservations', {
    'reservations-place': reservations.place,
    'reservations-cancel': reservations.cancel,
  }),
  ...inModule('transfers', {
    'transfers-create': transfers.create,
    'transfers-dispatch': transfers.dispatch,
    'transfers-receive': transfers.receive,
    'transfers-cancel': transfers.cancel,
  }),
};

export const expireHolds = reservations.expireHoldsSweep;
