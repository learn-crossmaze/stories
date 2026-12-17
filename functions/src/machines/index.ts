/**
 * Every declared state machine, in the order of docs/STATE_MACHINES.md (generated from this list by
 * `npm run docs:generate`; `npm run docs:check` fails when the file is out of date). A new status field gets its
 * machine in this folder and a place here, and its writes go through `assert`.
 */
import { depositAdjustmentMachine, paymentRequestMachine, refundMachine, subscriptionMachine } from './billing.js';
import { loanMachine, reservationMachine, transferMachine } from './circulation.js';
import { copyMachine } from './copies.js';
import { courierMachine, deliveryMachine } from './delivery.js';
import { correctionMachine, employeeMachine, leaveRequestMachine, payrollRunMachine } from './hr.js';
import { whatsAppMachine } from './messaging.js';

export const ALL_MACHINES = [
  copyMachine,
  loanMachine,
  reservationMachine,
  transferMachine,
  subscriptionMachine,
  paymentRequestMachine,
  refundMachine,
  depositAdjustmentMachine,
  deliveryMachine,
  courierMachine,
  whatsAppMachine,
  leaveRequestMachine,
  correctionMachine,
  payrollRunMachine,
  employeeMachine,
] as const;
