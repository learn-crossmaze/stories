import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { auditNeedKey } from '../../src/core/audit.js';
import { actionsOf, StateMachine } from '../../src/core/stateMachine.js';
import { depositAccountMachine, depositAdjustmentMachine, paymentRequestMachine, refundMachine, refundRequestMachine, subscriptionMachine } from '../../src/machines/billing.js';
import { loanMachine, reservationMachine, transferMachine } from '../../src/machines/circulation.js';
import { cashHandoverMachine, cashTopupMachine } from '../../src/machines/cashbook.js';
import { staffCashRequestMachine, staffCashTopupMachine } from '../../src/machines/staffCash.js';
import { tdsChallanMachine } from '../../src/machines/tds.js';
import { copyMachine } from '../../src/machines/copies.js';
import { renderMachines } from '../../src/machines/docs.js';
import { courierMachine, courierReportMoves, deliveryMachine } from '../../src/machines/delivery.js';
import { feedbackFormMachine } from '../../src/machines/feedback.js';
import {
  attendanceExceptionMachine,
  attendanceMonthMachine,
  correctionMachine,
  EMPLOYEE_MOVES,
  type EmployeeMove,
  employeeMachine,
  hrDocumentMachine,
  idCardMachine,
  joiningLinkMachine,
  kioskMachine,
  calendarRequestMachine,
  compOffMachine,
  shortLeaveMachine,
  leaveRequestMachine,
  letterMachine,
  moveAction,
  offerAcceptanceMachine,
  payrollRunMachine,
  resignationMachine,
} from '../../src/machines/hr.js';
import { assetMachine, checklistRunMachine, circularMachine, handymanMachine, upkeepTaskMachine } from '../../src/machines/branchOps.js';
import { interviewMachine, jobApplicationMachine, jobOpeningMachine } from '../../src/machines/hiring.js';
import { ALL_MACHINES, UNDECLARED } from '../../src/machines/index.js';
import { importBatchMachine, inviteMachine } from '../../src/machines/imports.js';
import { partnerMachine } from '../../src/machines/partners.js';
import { albumMachine } from '../../src/machines/albums.js';
import { shopOrderMachine } from '../../src/machines/shop.js';
import { stockTransferMachine } from '../../src/machines/stock.js';
import { incidentMachine } from '../../src/machines/incidents.js';
import { printItemMachine } from '../../src/machines/printkit.js';
import { scanPhoneMachine, usbScannerMachine } from '../../src/machines/devices.js';
import { vaultEntryMachine } from '../../src/machines/vault.js';
import { memberMachine } from '../../src/machines/members.js';
import { emailMachine, whatsAppMachine } from '../../src/machines/messaging.js';
import { discountMachine, memberDiscountMachine } from '../../src/machines/discounts.js';
import { bankAccountMachine, billPaymentMachine, expenseMachine } from '../../src/machines/expenses.js';
import { purchaseOrderMachine, vendorBillMachine, vendorMachine } from '../../src/machines/purchasing.js';
import { reviewActionMachine, reviewMachine } from '../../src/machines/reviews.js';
import { enquiryMachine, followUpMachine, metaLeadMachine, referralRewardMachine } from '../../src/machines/enquiries.js';
import { branchMachine, customRoleMachine, staffAccessMachine } from '../../src/machines/organization.js';
import { porterReopened } from '../../src/delivery/couriers.js';

// The declared state machines (functions/src/machines, docs/STATE_MACHINES.md). Each machine's moves are written out
// again here, independently of its declaration, and every from × to pair is checked against them: a move added to or
// dropped from a machine by accident fails here, as does one refused with anything but INVALID_TRANSITION.

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

/** The refusal `fn` throws (fails the test when it throws none). */
function refusal(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected a refusal');
}

const INVALID = { code: 'failed-precondition', details: { reason: 'INVALID_TRANSITION' } };

/** Every from × to pair (plus a status the machine doesn't know) against the moves listed. */
function checkPairs(m: StateMachine<string>, allowed: string[]) {
  const moves = new Set(allowed);
  expect(moves.size, 'a move listed twice').toBe(allowed.length);
  for (const from of [...m.states, 'NONSENSE']) {
    for (const to of m.states) {
      const ok = moves.has(`${from}>${to}`);
      expect(m.canMove(from, to), `${m.name} ${from}>${to}`).toBe(ok);
      if (ok) expect(m.assert(from, to)).toBe(to);
      else
        expect(
          refusal(() => m.assert(from, to)),
          `${m.name} ${from}>${to}`,
        ).toMatchObject(INVALID);
    }
  }
  // Every declared move is one of those listed.
  expect(m.transitions.map((t) => `${t.from}>${t.to}`).sort()).toEqual([...moves].sort());
}

/** New records start only in the initial statuses; a stored record with no status is not a new one and moves nowhere. */
function checkInitial(m: StateMachine<string>, initial: string[]) {
  for (const to of m.states) {
    const ok = initial.includes(to);
    expect(m.canStart(to), `${m.name} new ${to}`).toBe(ok);
    if (ok) expect(m.start(to)).toBe(to);
    else expect(refusal(() => m.start(to))).toMatchObject(INVALID);
    for (const missing of [null, undefined, '']) {
      expect(m.canMove(missing as unknown as string, to), `${m.name} ${String(missing)}>${to}`).toBe(false);
      expect(
        refusal(() => m.assert(missing as unknown as string, to)),
        `${m.name} ${String(missing)}>${to}`,
      ).toMatchObject(INVALID);
    }
  }
}

const SPECS: { machine: StateMachine<string>; initial: string[]; moves: string[] }[] = [
  {
    machine: copyMachine,
    initial: ['AVAILABLE'],
    moves: [
      'AVAILABLE>RESERVED',
      'AVAILABLE>ISSUED',
      'AVAILABLE>IN_TRANSIT',
      'AVAILABLE>UNDER_INSPECTION',
      'AVAILABLE>DAMAGED',
      'AVAILABLE>LOST',
      'AVAILABLE>RETIRED',
      'RESERVED>AVAILABLE',
      'RESERVED>ISSUED',
      'ISSUED>UNDER_INSPECTION',
      'ISSUED>LOST',
      // 2026-12-19: a loan brought in by an import, rolled back before anything else happened to it (imports/rollback.ts).
      'ISSUED>AVAILABLE',
      'IN_TRANSIT>AVAILABLE',
      'IN_TRANSIT>DAMAGED',
      'IN_TRANSIT>UNDER_INSPECTION',
      'UNDER_INSPECTION>AVAILABLE',
      'UNDER_INSPECTION>DAMAGED',
      'DAMAGED>AVAILABLE',
      'DAMAGED>RETIRED',
      'DAMAGED>LOST',
      'LOST>UNDER_INSPECTION',
      'LOST>RETIRED',
    ],
  },
  { machine: loanMachine, initial: ['ACTIVE'], moves: ['ACTIVE>RETURNED', 'ACTIVE>LOST'] },
  {
    machine: reservationMachine,
    initial: ['WAITING'],
    moves: ['WAITING>ALLOCATED', 'WAITING>CANCELLED', 'ALLOCATED>FULFILLED', 'ALLOCATED>CANCELLED', 'ALLOCATED>EXPIRED'],
  },
  { machine: transferMachine, initial: ['DRAFT', 'IN_TRANSIT'], moves: ['DRAFT>IN_TRANSIT', 'DRAFT>CANCELLED', 'IN_TRANSIT>RECEIVED'] },
  { machine: memberMachine, initial: ['ACTIVE'], moves: ['ACTIVE>SUSPENDED', 'SUSPENDED>ACTIVE', 'ACTIVE>CLOSED', 'SUSPENDED>CLOSED'] },
  {
    machine: subscriptionMachine,
    initial: ['PENDING_PAYMENT', 'ACTIVE'],
    moves: ['PENDING_PAYMENT>ACTIVE', 'PENDING_PAYMENT>CANCELLED', 'ACTIVE>EXPIRED', 'ACTIVE>UPGRADED'],
  },
  // 2026-12-19: member discounts (billing/discounts.ts): the list, and one given on a plan sold.
  { machine: discountMachine, initial: ['ACTIVE'], moves: ['ACTIVE>ARCHIVED', 'ARCHIVED>ACTIVE'] },
  { machine: memberDiscountMachine, initial: ['APPROVED', 'AWAITING_APPROVAL'], moves: ['AWAITING_APPROVAL>APPROVED', 'AWAITING_APPROVAL>REJECTED'] },
  { machine: paymentRequestMachine, initial: ['OPEN', 'CANCELLED'], moves: ['OPEN>PAID', 'OPEN>CANCELLED', 'CANCELLED>PAID'] },
  {
    machine: refundMachine,
    initial: ['PROCESSING', 'SUCCESS'],
    moves: ['PROCESSING>SUCCESS', 'PROCESSING>PENDING', 'PROCESSING>FAILED', 'PENDING>SUCCESS', 'PENDING>FAILED', 'FAILED>NEEDS_ATTENTION', 'NEEDS_ATTENTION>FAILED'],
  },
  { machine: depositAdjustmentMachine, initial: ['PENDING'], moves: ['PENDING>APPROVED', 'PENDING>REJECTED'] },
  // 2026-12-18: a refund above the limit waits for a second person (docs/DECISIONS.md D40).
  { machine: refundRequestMachine, initial: ['REQUESTED'], moves: ['REQUESTED>APPROVED', 'REQUESTED>REJECTED', 'REQUESTED>CANCELLED'] },
  { machine: depositAccountMachine, initial: ['OPEN'], moves: ['OPEN>SETTLING', 'SETTLING>CLOSED', 'CLOSED>OPEN'] },
  {
    machine: deliveryMachine,
    initial: ['REQUESTED'],
    moves: ['REQUESTED>OUT', 'REQUESTED>CANCELLED', 'OUT>RETURNING', 'OUT>COMPLETED', 'OUT>FAILED', 'OUT>CANCELLED', 'RETURNING>COMPLETED', 'RETURNING>FAILED'],
  },
  {
    machine: courierMachine,
    initial: ['BOOKING'],
    moves: [
      'BOOKING>BOOKED',
      'BOOKING>BOOKING_FAILED',
      'BOOKING_FAILED>BOOKED',
      'BOOKING_FAILED>BOOKING_FAILED',
      'BOOKED>ASSIGNED',
      'BOOKED>IN_TRANSIT',
      'BOOKED>DELIVERED',
      'BOOKED>CANCELLED',
      'ASSIGNED>BOOKED',
      'ASSIGNED>IN_TRANSIT',
      'ASSIGNED>DELIVERED',
      'ASSIGNED>CANCELLED',
      'IN_TRANSIT>DELIVERED',
      'IN_TRANSIT>CANCELLED',
      'CANCELLED>BOOKED',
      'CANCELLED>BOOKING_FAILED',
    ],
  },
  {
    machine: whatsAppMachine,
    initial: ['QUEUED'],
    moves: ['QUEUED>SENDING', 'SENDING>SENT', 'SENDING>QUEUED', 'SENDING>SKIPPED', 'SENDING>FAILED', 'SENT>DELIVERED', 'SENT>READ', 'DELIVERED>READ', 'SENT>FAILED', 'DELIVERED>FAILED'],
  },
  {
    machine: emailMachine,
    initial: ['QUEUED'],
    moves: ['QUEUED>SENDING', 'SENDING>SENT', 'SENDING>QUEUED', 'SENDING>SKIPPED', 'SENDING>FAILED'],
  },
  {
    machine: leaveRequestMachine,
    initial: ['PENDING', 'APPROVED'],
    moves: ['PENDING>APPROVED', 'PENDING>REJECTED', 'PENDING>CANCELLED', 'APPROVED>CANCELLED'],
  },
  // 2026-12-19: short leave and comp-off (docs/DECISIONS.md D62, D63).
  { machine: shortLeaveMachine, initial: ['PENDING'], moves: ['PENDING>APPROVED', 'PENDING>REJECTED', 'PENDING>CANCELLED', 'APPROVED>CANCELLED'] },
  { machine: compOffMachine, initial: ['PENDING'], moves: ['PENDING>APPROVED', 'PENDING>REJECTED', 'PENDING>CANCELLED', 'REJECTED>PENDING', 'CANCELLED>PENDING', 'APPROVED>EXPIRED'] },
  {
    machine: correctionMachine,
    initial: ['PENDING'],
    moves: ['PENDING>APPROVED', 'PENDING>REJECTED', 'APPROVED>PENDING', 'REJECTED>PENDING'],
  },
  {
    machine: attendanceMonthMachine,
    initial: ['FINALIZING'],
    moves: ['FINALIZING>FINALIZED', 'FINALIZING>FINALIZING', 'FINALIZING>REOPENED', 'FINALIZED>REOPENED', 'REOPENED>FINALIZING'],
  },
  // 2026-12-19: a branch's calendar requests (docs/DECISIONS.md D61).
  { machine: calendarRequestMachine, initial: ['PENDING'], moves: ['PENDING>APPROVED', 'PENDING>REJECTED', 'PENDING>CANCELLED', 'APPROVED>CANCELLED'] },
  // 2026-12-19: a change beyond the limits, looked at by HR; a check-in kiosk, switched off for good (docs/DECISIONS.md D57, D58).
  { machine: attendanceExceptionMachine, initial: ['OPEN'], moves: ['OPEN>REVIEWED'] },
  // 2026-12-22: a kiosk is added waiting to be paired from a one-time link, paired again, switched off before pairing,
  // and deleted once not in use (docs/DECISIONS.md D140).
  {
    machine: kioskMachine,
    initial: ['WAITING'],
    moves: ['WAITING>ACTIVE', 'ACTIVE>WAITING', 'REVOKED>WAITING', 'ACTIVE>REVOKED', 'WAITING>REVOKED', 'WAITING>DELETED', 'REVOKED>DELETED'],
  },
  // 2026-12-24: a staff ID card is issued, then replaced by a new card or cancelled, each for good (docs/HRMS.md §17, D142).
  { machine: idCardMachine, initial: ['ISSUED'], moves: ['ISSUED>REPLACED', 'ISSUED>CANCELLED'] },
  // 2026-12-24: a joining link a new joiner fills in without signing in (docs/HRMS.md §18, D144).
  {
    machine: joiningLinkMachine,
    initial: ['SENT'],
    moves: ['SENT>OPENED', 'SENT>SUBMITTED', 'OPENED>SUBMITTED', 'SUBMITTED>ACCEPTED', 'SUBMITTED>RETURNED', 'SENT>REVOKED', 'OPENED>REVOKED', 'SENT>EXPIRED', 'OPENED>EXPIRED'],
  },
  // 2026-12-22: a scanner phone pairs as a kiosk does; a USB or Bluetooth scanner is only listed, then removed
  // (docs/DEVICES.md, D141).
  {
    machine: scanPhoneMachine,
    initial: ['WAITING'],
    moves: ['WAITING>ACTIVE', 'ACTIVE>WAITING', 'REVOKED>WAITING', 'ACTIVE>REVOKED', 'WAITING>REVOKED', 'WAITING>DELETED', 'REVOKED>DELETED'],
  },
  { machine: usbScannerMachine, initial: ['IN_USE'], moves: ['IN_USE>REMOVED'] },
  {
    machine: payrollRunMachine,
    initial: ['PREPARING'],
    moves: ['PREPARING>DRAFT', 'PREPARING>PREPARING', 'DRAFT>PREPARING', 'DRAFT>SUBMITTED', 'SUBMITTED>APPROVED', 'SUBMITTED>DRAFT'],
  },
  {
    machine: employeeMachine,
    initial: ['DRAFT', 'ACTIVE'],
    moves: [
      'DRAFT>ONBOARDING',
      'ONBOARDING>ACTIVE',
      'ACTIVE>NOTICE_PERIOD',
      'NOTICE_PERIOD>ACTIVE',
      'ACTIVE>OFFBOARDING',
      'NOTICE_PERIOD>OFFBOARDING',
      'OFFBOARDING>OFFBOARDED',
      'OFFBOARDED>ONBOARDING',
    ],
  },
  // 2026-12-19: resignations handed in from one's own login (docs/DECISIONS.md D65) and hiring (D66).
  // 2026-12-24: HR refuses one with a reason, or changes the last day of an accepted one (D145).
  {
    machine: resignationMachine,
    initial: ['SUBMITTED'],
    moves: ['SUBMITTED>ACCEPTED', 'SUBMITTED>WITHDRAWN', 'ACCEPTED>WITHDRAWN', 'ACCEPTED>COMPLETED', 'SUBMITTED>REFUSED', 'ACCEPTED>ACCEPTED'],
  },
  { machine: jobOpeningMachine, initial: ['OPEN'], moves: ['OPEN>ON_HOLD', 'ON_HOLD>OPEN', 'OPEN>CLOSED', 'ON_HOLD>CLOSED', 'CLOSED>OPEN'] },
  {
    machine: jobApplicationMachine,
    initial: ['NEW'],
    moves: [
      'NEW>SHORTLISTED',
      'SHORTLISTED>INTERVIEW_BOOKED',
      'INTERVIEWED>INTERVIEW_BOOKED',
      'INTERVIEW_BOOKED>SHORTLISTED',
      'INTERVIEW_BOOKED>INTERVIEWED',
      'SHORTLISTED>OFFERED',
      'INTERVIEWED>OFFERED',
      'OFFERED>JOINED',
      'NEW>REJECTED',
      'SHORTLISTED>REJECTED',
      'INTERVIEW_BOOKED>REJECTED',
      'INTERVIEWED>REJECTED',
      'OFFERED>REJECTED',
    ],
  },
  { machine: interviewMachine, initial: ['BOOKED'], moves: ['BOOKED>DONE', 'BOOKED>CANCELLED'] },
  {
    machine: hrDocumentMachine,
    initial: ['PENDING', 'VERIFIED'],
    moves: [
      'PENDING>VERIFIED',
      'PENDING>REJECTED',
      'VERIFIED>EXPIRED',
      'VERIFIED>SUPERSEDED',
      'EXPIRED>SUPERSEDED',
      'PENDING>REMOVED',
      'REJECTED>REMOVED',
      'VERIFIED>REMOVED',
      'EXPIRED>REMOVED',
      'SUPERSEDED>REMOVED',
    ],
  },
  { machine: letterMachine, initial: ['RELEASED'], moves: ['RELEASED>SUPERSEDED', 'RELEASED>WITHDRAWN'] },
  // 2026-12-18: an offer's answer, given once (docs/DECISIONS.md D41).
  { machine: offerAcceptanceMachine, initial: ['WAITING'], moves: ['WAITING>ACCEPTED', 'WAITING>DECLINED'] },
  { machine: feedbackFormMachine, initial: ['DRAFT'], moves: ['DRAFT>PUBLISHED', 'PUBLISHED>CLOSED', 'CLOSED>PUBLISHED'] },
  { machine: reviewMachine, initial: ['OPEN'], moves: ['OPEN>CLOSED', 'CLOSED>OPEN'] },
  { machine: reviewActionMachine, initial: ['OPEN'], moves: ['OPEN>DONE', 'DONE>OPEN'] },
  {
    machine: enquiryMachine,
    initial: ['NEW'],
    moves: [
      'NEW>CONTACTED',
      'NEW>VISIT_BOOKED',
      'CONTACTED>VISIT_BOOKED',
      'VISIT_BOOKED>CONTACTED',
      'NEW>JOINED',
      'CONTACTED>JOINED',
      'VISIT_BOOKED>JOINED',
      'LOST>JOINED',
      'NEW>LOST',
      'CONTACTED>LOST',
      'VISIT_BOOKED>LOST',
      'LOST>CONTACTED',
      'JOINED>CONTACTED',
    ],
  },
  { machine: followUpMachine, initial: ['OPEN'], moves: ['OPEN>DONE', 'OPEN>CANCELLED'] },
  { machine: metaLeadMachine, initial: ['RECEIVED'], moves: ['RECEIVED>DONE', 'RECEIVED>FAILED', 'FAILED>RECEIVED'] },
  { machine: referralRewardMachine, initial: ['AVAILABLE'], moves: ['AVAILABLE>USED'] },
  // 2026-12-18: the cash book's handovers and expenses (docs/CASHBOOK.md, docs/EXPENSES.md).
  { machine: cashHandoverMachine, initial: ['SUBMITTED'], moves: ['SUBMITTED>RECEIVED', 'SUBMITTED>RETURNED', 'SUBMITTED>WITHDRAWN'] },
  // 2026-12-22: head office's petty cash confirmed by the branch, and staff petty cash (docs/CASHBOOK.md §4, docs/STAFF_CASH.md).
  { machine: cashTopupMachine, initial: ['SENT'], moves: ['SENT>RECEIVED', 'SENT>DECLINED', 'SENT>CANCELLED'] },
  { machine: staffCashTopupMachine, initial: ['SENT'], moves: ['SENT>RECEIVED', 'SENT>DECLINED', 'SENT>CANCELLED'] },
  // 2026-12-22 (review): a request whose cash was not received, or was cancelled, waits again (GIVEN>REQUESTED).
  { machine: staffCashRequestMachine, initial: ['REQUESTED'], moves: ['REQUESTED>GIVEN', 'REQUESTED>DECLINED', 'REQUESTED>WITHDRAWN', 'GIVEN>REQUESTED'] },
  {
    machine: expenseMachine,
    // 2026-12-22: straight to To pay where bills need no approval; paid in parts, payments reversed; cancelled while
    // nothing is paid (docs/EXPENSES.md §4, D111).
    initial: ['DRAFT', 'SUBMITTED', 'APPROVED'],
    moves: [
      'DRAFT>SUBMITTED',
      'DRAFT>APPROVED',
      'REJECTED>SUBMITTED',
      'REJECTED>APPROVED',
      'SUBMITTED>DRAFT',
      'SUBMITTED>APPROVED',
      'SUBMITTED>REJECTED',
      'APPROVED>PAID',
      'APPROVED>PART_PAID',
      'PART_PAID>PAID',
      'PART_PAID>APPROVED',
      'PAID>PART_PAID',
      'PAID>APPROVED',
      'APPROVED>CANCELLED',
      // A bill to pay with nothing paid on it, changed where bills need approval, goes for approval again; a draft or
      // one sent back that won't be sent is cancelled.
      'APPROVED>SUBMITTED',
      'DRAFT>CANCELLED',
      'REJECTED>CANCELLED',
    ],
  },
  // 2026-12-22: payments to vendors and payees, and the company's bank accounts they are paid from.
  { machine: billPaymentMachine, initial: ['RECORDED'], moves: ['RECORDED>REVERSED'] },
  { machine: bankAccountMachine, initial: ['ACTIVE'], moves: ['ACTIVE>CLOSED', 'CLOSED>ACTIVE'] },
  // 2026-12-22: a TDS challan, corrected or cancelled with a reason (docs/TDS.md §4, D132).
  { machine: tdsChallanMachine, initial: ['RECORDED'], moves: ['RECORDED>RECORDED', 'RECORDED>CANCELLED'] },
  { machine: vendorMachine, initial: ['ACTIVE'], moves: ['ACTIVE>INACTIVE', 'INACTIVE>ACTIVE'] },
  {
    machine: purchaseOrderMachine,
    initial: ['DRAFT', 'PENDING', 'APPROVED'],
    moves: [
      'DRAFT>PENDING',
      'DRAFT>APPROVED',
      'PENDING>APPROVED',
      'PENDING>DRAFT',
      'APPROVED>SENT',
      'APPROVED>PARTLY_RECEIVED',
      'APPROVED>RECEIVED',
      'SENT>PARTLY_RECEIVED',
      'SENT>RECEIVED',
      'PARTLY_RECEIVED>RECEIVED',
      'PARTLY_RECEIVED>CLOSED',
      'RECEIVED>CLOSED',
      // 2026-12-19: an order billed in advance whose vendor never delivers is closed (it can't be cancelled once billed).
      'APPROVED>CLOSED',
      'SENT>CLOSED',
      'DRAFT>CANCELLED',
      'PENDING>CANCELLED',
      'APPROVED>CANCELLED',
      'SENT>CANCELLED',
    ],
  },
  {
    machine: vendorBillMachine,
    initial: ['UNPAID'],
    // 2026-12-22: paid in parts through payment records, which can be reversed.
    moves: ['UNPAID>PAID', 'UNPAID>PART_PAID', 'PART_PAID>PAID', 'PART_PAID>UNPAID', 'PAID>PART_PAID', 'PAID>UNPAID', 'UNPAID>CANCELLED'],
  },
  // 2026-12-19: upkeep tasks, branch checklists, policy circulars and the asset register (docs/BRANCH_OPS.md, D67).
  // 2026-12-24: Facility (docs/FACILITY.md, D162): reports made a task or set aside, a task raised straight away as
  // OPEN, a board of OPEN, IN_PROGRESS, ON_HOLD, DONE and CLOSED, attested or closed unattested by the morning job;
  // ASSIGNED is retired, left by the job (to OPEN) or by the moves OPEN has.
  {
    machine: upkeepTaskMachine,
    initial: ['REPORTED', 'OPEN'],
    moves: [
      'REPORTED>OPEN',
      'REPORTED>SET_ASIDE',
      'REPORTED>CANCELLED',
      'OPEN>IN_PROGRESS',
      'ON_HOLD>IN_PROGRESS',
      'OPEN>ON_HOLD',
      'IN_PROGRESS>ON_HOLD',
      'OPEN>DONE',
      'IN_PROGRESS>DONE',
      'DONE>CLOSED',
      'DONE>IN_PROGRESS',
      'DONE>CLOSED_UNATTESTED',
      'OPEN>CANCELLED',
      'IN_PROGRESS>CANCELLED',
      'ON_HOLD>CANCELLED',
      'ASSIGNED>OPEN',
      'ASSIGNED>IN_PROGRESS',
      'ASSIGNED>ON_HOLD',
      'ASSIGNED>DONE',
      'ASSIGNED>CANCELLED',
    ],
  },
  { machine: handymanMachine, initial: ['ACTIVE'], moves: ['ACTIVE>STOPPED', 'STOPPED>ACTIVE'] },
  // 2026-12-24: a checklist that asks for a review is accepted, or sent back, corrected and sent again (D163).
  {
    machine: checklistRunMachine,
    initial: ['OPEN', 'MISSED'],
    moves: ['OPEN>SUBMITTED', 'OPEN>MISSED', 'SUBMITTED>ACCEPTED', 'SUBMITTED>RETURNED', 'RETURNED>SUBMITTED'],
  },
  { machine: circularMachine, initial: ['DRAFT', 'PUBLISHED'], moves: ['DRAFT>PUBLISHED', 'PUBLISHED>WITHDRAWN', 'DRAFT>WITHDRAWN'] },
  // 2026-12-20: ASSIGNED>DISPOSED for an asset written off on its holder's exit checklist, once they have left.
  {
    machine: assetMachine,
    initial: ['IN_STORE'],
    moves: ['IN_STORE>ASSIGNED', 'ASSIGNED>IN_STORE', 'IN_STORE>IN_REPAIR', 'IN_REPAIR>IN_STORE', 'IN_STORE>DISPOSED', 'IN_REPAIR>DISPOSED', 'ASSIGNED>DISPOSED'],
  },
  // 2026-12-22: branches, people's access and roles of an organization's own (organization/, D96): each can be
  // brought back, with a reason.
  { machine: branchMachine, initial: ['ACTIVE'], moves: ['ACTIVE>ARCHIVED', 'ARCHIVED>ACTIVE'] },
  { machine: staffAccessMachine, initial: ['ACTIVE'], moves: ['ACTIVE>REVOKED', 'REVOKED>ACTIVE'] },
  { machine: customRoleMachine, initial: ['ACTIVE'], moves: ['ACTIVE>OFF', 'OFF>ACTIVE'] },
  // 2026-12-19: importing from an old system (imports/) and invitations by email (organization/invites.ts).
  // 2026-12-20: a Super Admin stops an import or rollback the job is stuck on; a stopped import can still be rolled back.
  {
    machine: importBatchMachine,
    initial: ['STAGING'],
    moves: [
      'STAGING>CHECKING',
      'CHECKED>CHECKING',
      'CHECKING>CHECKED',
      'CHECKED>IMPORTING',
      'IMPORTING>DONE',
      'DONE>ROLLING_BACK',
      'ROLLING_BACK>ROLLED_BACK',
      'ROLLING_BACK>DONE',
      'STAGING>CANCELLED',
      'CHECKED>CANCELLED',
      'IMPORTING>STOPPED',
      'ROLLING_BACK>STOPPED',
      'STOPPED>ROLLING_BACK',
    ],
  },
  { machine: inviteMachine, initial: ['PENDING'], moves: ['PENDING>ACCEPTED', 'PENDING>CANCELLED'] },
  // 2026-12-19: partner tie-ups (partners/): lapsing on their renewal date, renewed, ended.
  { machine: partnerMachine, initial: ['ACTIVE'], moves: ['ACTIVE>LAPSED', 'LAPSED>ACTIVE', 'ACTIVE>ENDED', 'LAPSED>ENDED'] },
  // 2026-12-19: event albums, stock transfers between branches and shop orders (docs/ALBUMS.md, STOCK.md, SHOP.md).
  { machine: albumMachine, initial: ['DRAFT'], moves: ['DRAFT>PUBLISHED', 'PUBLISHED>DRAFT', 'DRAFT>ARCHIVED', 'PUBLISHED>ARCHIVED'] },
  { machine: stockTransferMachine, initial: ['SENT'], moves: ['SENT>RECEIVED', 'SENT>CANCELLED'] },
  {
    machine: shopOrderMachine,
    initial: ['PLACED', 'PAID', 'HANDED_OVER'],
    moves: ['PLACED>PAID', 'PLACED>CANCELLED', 'PAID>READY', 'PAID>HANDED_OVER', 'READY>HANDED_OVER', 'READY>PAID', 'PAID>CANCELLED', 'READY>CANCELLED', 'CANCELLED>REFUNDED'],
  },
  // Added 2026-12-20: the incident register, the password vault and the print kit.
  { machine: incidentMachine, initial: ['REPORTED'], moves: ['REPORTED>IN_HAND', 'REPORTED>CLOSED', 'IN_HAND>CLOSED', 'CLOSED>IN_HAND'] },
  { machine: vaultEntryMachine, initial: ['ACTIVE'], moves: ['ACTIVE>ARCHIVED', 'ARCHIVED>ACTIVE'] },
  { machine: printItemMachine, initial: ['ACTIVE'], moves: ['ACTIVE>ARCHIVED', 'ARCHIVED>ACTIVE'] },
];

describe('the state machine helper', () => {
  const m = new StateMachine<'A' | 'B' | 'C'>({
    name: 'thing',
    title: 'thing',
    collection: 'things',
    summary: 'A test machine.',
    states: { A: 'new', B: 'in use', C: 'gone' },
    initial: ['A'],
    transitions: [
      { from: 'A', to: 'B', note: 'Used.', action: 'thing.use' },
      { from: 'B', to: 'A', note: 'Put back.', action: ['thing.return', 'thing.reset'] },
      { from: 'B', to: 'C', note: 'Thrown away.' },
    ],
  });

  it('allows declared moves and returns the status to write', () => {
    expect(m.assert('A', 'B')).toBe('B');
    expect(m.start('A')).toBe('A');
    expect(m.canStart('A')).toBe(true);
    expect(m.canMove('B', 'C')).toBe(true);
    expect(m.next('B')).toEqual(['A', 'C']);
    expect(m.isFinal('C')).toBe(true);
    expect(m.isFinal('A')).toBe(false);
    expect(m.field).toBe('status');
  });

  it('refuses anything else with a plain message', () => {
    expect(refusal(() => m.assert('A', 'C'))).toMatchObject({ ...INVALID, message: "This thing is new and can't become gone." });
    expect(refusal(() => m.assert('C', 'A', { subject: 'Thing 7' }))).toMatchObject({ ...INVALID, message: "Thing 7 is gone and can't become new." });
    expect(refusal(() => m.start('B'))).toMatchObject({ ...INVALID, message: "A new thing can't start as in use." });
    // A stored record whose status is missing is refused, never taken for a new one (which may start as "new").
    expect(m.canMove(undefined as unknown as string, 'A')).toBe(false);
    expect(refusal(() => m.assert(undefined as unknown as string, 'A'))).toMatchObject({ ...INVALID, message: "This thing has no status, so it can't become new." });
    expect(refusal(() => m.assert('Z', 'B'))).toMatchObject({ ...INVALID, message: "This thing has a status StoryMaze doesn't know (Z), so it can't become in use." });
    // A move to the same status is a move like any other: refused unless declared.
    expect(refusal(() => m.assert('A', 'A'))).toMatchObject(INVALID);
  });

  it('tells who may make a move apart: a report makes only the moves declared for it', () => {
    const r = new StateMachine<'A' | 'B' | 'C'>({
      name: 'order',
      title: 'order',
      collection: 'orders',
      summary: 'A test machine.',
      states: { A: 'open', B: 'taken', C: 'done' },
      initial: ['A'],
      transitions: [
        { from: 'A', to: 'B', note: 'Taken.', by: ['report'] },
        { from: 'B', to: 'A', note: 'Put back by staff.', permission: 'delivery.assign' },
        { from: 'B', to: 'C', note: 'Done.', by: ['system', 'report'] },
      ],
    });
    expect(r.canMoveBy('A', 'B', 'report')).toBe(true);
    expect(r.canMoveBy('B', 'C', 'report')).toBe(true);
    expect(r.canMoveBy('B', 'A', 'report')).toBe(false);
    expect(r.canMoveBy('A', 'C', 'report')).toBe(false);
    expect(r.canMoveBy('A', 'B', 'system')).toBe(false);
    expect(r.canMoveBy('Z', 'B', 'report')).toBe(false);
  });

  it('pins a move to its audit action when asked', () => {
    expect(m.assert('B', 'A', { action: 'thing.reset' })).toBe('A');
    expect(refusal(() => m.assert('B', 'A', { action: 'thing.use' }))).toMatchObject({ ...INVALID, message: "This can't be done while the thing is in use." });
    // A move with no action can't be pinned to one.
    expect(refusal(() => m.assert('B', 'C', { action: 'thing.use' }))).toMatchObject(INVALID);
    expect(actionsOf({ action: 'x.y' })).toEqual(['x.y']);
    expect(actionsOf({})).toEqual([]);
  });

  it('refuses a declaration that names an unknown status or a move twice', () => {
    const spec = { name: 'bad', title: 'bad', collection: 'bad', summary: 'Bad.', states: { A: 'a', B: 'b' } };
    expect(() => new StateMachine<'A' | 'B'>({ ...spec, initial: [], transitions: [] })).toThrow('no initial status');
    expect(() => new StateMachine<string>({ ...spec, initial: ['Z'], transitions: [] })).toThrow('initial status Z');
    expect(() => new StateMachine<string>({ ...spec, initial: ['A'], transitions: [{ from: 'A', to: 'Z', note: '.' }] })).toThrow('unknown status');
    expect(
      () =>
        new StateMachine<'A' | 'B'>({
          ...spec,
          initial: ['A'],
          transitions: [
            { from: 'A', to: 'B', note: '.' },
            { from: 'A', to: 'B', note: '.' },
          ],
        }),
    ).toThrow('declared twice');
  });
});

describe('every declared machine', () => {
  it('is checked here, once, by a unique name', () => {
    expect(SPECS.map((s) => s.machine)).toEqual([...ALL_MACHINES]);
    expect(new Set(ALL_MACHINES.map((m) => m.name)).size).toBe(ALL_MACHINES.length);
  });

  for (const { machine, initial, moves } of SPECS) {
    describe(machine.name, () => {
      it('allows exactly its moves, and refuses every other with INVALID_TRANSITION', () => checkPairs(machine, moves));
      it('starts new records only in its initial statuses', () => checkInitial(machine, initial));
      it('can reach every status, and describes each in plain words', () => {
        const seen = new Set<string>(machine.initial);
        for (let grew = true; grew;) {
          grew = false;
          for (const t of machine.transitions) if (seen.has(t.from) && !seen.has(t.to)) grew = !!seen.add(t.to);
        }
        // A retired status (one only older records hold, D162) is left by its own moves and entered by none.
        for (const s of machine.retired)
          expect(
            machine.transitions.some((t) => t.to === s),
            s,
          ).toBe(false);
        expect([...seen, ...machine.retired].sort()).toEqual([...machine.states].sort());
        for (const s of machine.states) expect(machine.label(s).trim(), s).not.toBe('');
        for (const t of machine.transitions) expect(t.note, `${t.from}>${t.to}`).toMatch(/^[A-Z“"(].*[.)]$/);
        expect(machine.summary).toMatch(/\.$/);
      });
    });
  }
});

describe('audit actions named by the machines', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
  // What the code (outside the machines) writes as audit actions: quoted names, and templates (`employee.${…}`).
  const source = files(SRC)
    .filter((f) => !f.includes(`${join('src', 'machines')}`))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  // A prefix may be camelCase ('idCard.replace').
  const literals = new Set([...source.matchAll(/'([a-z][A-Za-z]*\.[A-Za-z_]+)'/g)].map((m) => m[1]));
  const templates = [...source.matchAll(/`([a-z]+)\.\$\{/g)].map((m) => `${m[1]}.`);

  it('are actions the code records, each classified for who may read its details', () => {
    for (const m of ALL_MACHINES) {
      for (const t of m.transitions) {
        for (const action of actionsOf(t)) {
          expect(literals.has(action) || templates.some((p) => action.startsWith(p)), `${m.name} ${t.from}>${t.to}: ${action}`).toBe(true);
          expect(auditNeedKey(action), action).not.toBeNull();
        }
      }
    }
  });
});

describe('specific rules', () => {
  it('never lets a retired copy, a finished loan or an approved payroll run move again', () => {
    for (const to of copyMachine.states) expect(copyMachine.canMove('RETIRED', to)).toBe(false);
    for (const to of loanMachine.states) {
      expect(loanMachine.canMove('RETURNED', to)).toBe(false);
      expect(loanMachine.canMove('LOST', to)).toBe(false);
    }
    for (const to of payrollRunMachine.states) expect(payrollRunMachine.canMove('APPROVED', to)).toBe(false);
  });

  it('names the copy in a refusal', () => {
    expect(refusal(() => copyMachine.assert('RETIRED', 'AVAILABLE', { subject: 'Copy C-0042' }))).toMatchObject({
      ...INVALID,
      message: "Copy C-0042 is retired and can't become available.",
    });
  });

  it("lets a courier's report move an order forward only, back only when the courier says it reopened it", () => {
    const order = ['BOOKED', 'ASSIGNED', 'IN_TRANSIT', 'DELIVERED'];
    for (const [i, from] of order.entries()) {
      for (const [j, to] of order.entries()) {
        for (const reopened of [false, true]) {
          const ok = j > i || (from === 'ASSIGNED' && to === 'BOOKED' && reopened);
          expect(courierReportMoves(from, to, reopened), `${from}>${to} reopened=${reopened}`).toBe(ok);
        }
      }
      expect(courierReportMoves(from, 'CANCELLED', false), `${from}>CANCELLED`).toBe(from !== 'DELIVERED');
    }
    // A report never moves a cancelled order (staff book it again), nor one still being booked.
    for (const from of ['CANCELLED', 'BOOKING', 'BOOKING_FAILED']) {
      for (const to of courierMachine.states) {
        expect(courierReportMoves(from, to, true), `${from}>${to}`).toBe(false);
      }
    }
    // The staff moves stay declared: booking again after a cancellation or a failed booking.
    expect(courierMachine.canMove('CANCELLED', 'BOOKED')).toBe(true);
    expect(courierMachine.canMove('BOOKING_FAILED', 'BOOKED')).toBe(true);
    for (const to of courierMachine.states) expect(courierMachine.canMove('DELIVERED', to)).toBe(false);
    // Porter's names for a reopened order; a plain "open" or "created" is not one.
    expect(['order_reopened', 'Reopened', 'order-reopened'].map(porterReopened)).toEqual([true, true, true]);
    expect(['open', 'created', 'order_created', 'booked', 'accepted'].map(porterReopened)).toEqual([false, false, false, false, false]);
  });

  it('keeps a WhatsApp message read once read, and a failure recorded once', () => {
    for (const to of whatsAppMachine.states) {
      expect(whatsAppMachine.canMove('READ', to)).toBe(false);
      expect(whatsAppMachine.canMove('FAILED', to)).toBe(false);
    }
    expect(whatsAppMachine.canMove('DELIVERED', 'SENT')).toBe(false);
    // Meta's reports make only the delivery moves, never a send try's (a "sent" for a message still being sent).
    const byMeta = whatsAppMachine.transitions.filter((t) => t.by?.includes('report')).map((t) => `${t.from}>${t.to}`);
    expect(byMeta.sort()).toEqual(['DELIVERED>FAILED', 'DELIVERED>READ', 'SENT>DELIVERED', 'SENT>FAILED', 'SENT>READ']);
    expect(whatsAppMachine.canMoveBy('SENDING', 'SENT', 'report')).toBe(false);
  });

  it('never moves a closed membership, a closed deposit only back to open, and a removed document nowhere', () => {
    for (const to of memberMachine.states) expect(memberMachine.canMove('CLOSED', to)).toBe(false);
    expect(memberMachine.canMove('ACTIVE', 'ACTIVE')).toBe(false);
    expect(depositAccountMachine.next('CLOSED')).toEqual(['OPEN']);
    expect(depositAccountMachine.canMove('OPEN', 'CLOSED')).toBe(false);
    for (const to of hrDocumentMachine.states) expect(hrDocumentMachine.canMove('REMOVED', to)).toBe(false);
    expect(attendanceMonthMachine.canMove('FINALIZED', 'FINALIZING')).toBe(false);
  });

  it('allows each employee step only from the statuses it always could (the old TRANSITIONS table)', () => {
    const old: Record<EmployeeMove, string[]> = {
      START_ONBOARDING: ['DRAFT'],
      ACTIVATE: ['ONBOARDING'],
      RESIGN: ['ACTIVE'],
      WITHDRAW_RESIGNATION: ['NOTICE_PERIOD'],
      START_OFFBOARDING: ['ACTIVE', 'NOTICE_PERIOD'],
      COMPLETE_OFFBOARDING: ['OFFBOARDING'],
      REHIRE: ['OFFBOARDED'],
    };
    expect(Object.keys(EMPLOYEE_MOVES).sort()).toEqual(Object.keys(old).sort());
    for (const move of Object.keys(EMPLOYEE_MOVES) as EmployeeMove[]) {
      for (const from of employeeMachine.states) {
        const step = () => employeeMachine.assert(from, EMPLOYEE_MOVES[move], { action: moveAction(move) });
        if (old[move].includes(from)) expect(step(), `${move} from ${from}`).toBe(EMPLOYEE_MOVES[move]);
        else expect(refusal(step), `${move} from ${from}`).toMatchObject(INVALID);
      }
    }
    expect(refusal(() => employeeMachine.assert('NOTICE_PERIOD', 'ACTIVE', { action: moveAction('ACTIVATE') }))).toMatchObject({
      ...INVALID,
      message: "This can't be done while the employee is serving notice.",
    });
  });
});

describe('docs/STATE_MACHINES.md', () => {
  it('is up to date with the machines (npm run docs:generate)', () => {
    const committed = readFileSync(fileURLToPath(new URL('../../../docs/STATE_MACHINES.md', import.meta.url)), 'utf8');
    expect(committed).toBe(renderMachines(ALL_MACHINES, UNDECLARED));
  });

  it('draws every machine with its moves', () => {
    const text = renderMachines(ALL_MACHINES, UNDECLARED);
    for (const m of ALL_MACHINES) {
      expect(text).toContain(`(\`${m.name}\`)`);
      for (const t of m.transitions) expect(text).toContain(`  ${t.from} --> ${t.to}`);
    }
    // It says which statuses no machine declares yet, rather than claiming every status has one.
    expect(text).toContain('## Statuses without a machine');
    for (const u of UNDECLARED) expect(text).toContain(`| ${u.what} |`);
    const declared = new Set(ALL_MACHINES.map((m) => m.collection));
    for (const u of UNDECLARED) expect(declared.has(u.where), u.what).toBe(false);
  });
});
