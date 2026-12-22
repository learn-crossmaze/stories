/**
 * Every declared state machine, in the order of docs/STATE_MACHINES.md (generated from this list by
 * `npm run docs:generate`; `npm run docs:check` fails when the file is out of date). A new status field gets its
 * machine in this folder and a place here, and its writes go through `start` and `assert`. Statuses not declared yet
 * are listed in `UNDECLARED` (shown in the docs), so a reader knows which ones no machine guards.
 */
import { albumMachine } from './albums.js';
import { depositAccountMachine, depositAdjustmentMachine, paymentRequestMachine, refundMachine, refundRequestMachine, subscriptionMachine } from './billing.js';
import { assetMachine, checklistRunMachine, circularMachine, upkeepTaskMachine } from './branchOps.js';
import { cashHandoverMachine, cashTopupMachine } from './cashbook.js';
import { loanMachine, reservationMachine, transferMachine } from './circulation.js';
import { copyMachine } from './copies.js';
import { scanPhoneMachine, usbScannerMachine } from './devices.js';
import { courierMachine, deliveryMachine } from './delivery.js';
import { discountMachine, memberDiscountMachine } from './discounts.js';
import { enquiryMachine, followUpMachine, metaLeadMachine, referralRewardMachine } from './enquiries.js';
import { bankAccountMachine, billPaymentMachine, expenseMachine } from './expenses.js';
import { feedbackFormMachine } from './feedback.js';
import { interviewMachine, jobApplicationMachine, jobOpeningMachine } from './hiring.js';
import {
  attendanceExceptionMachine,
  attendanceMonthMachine,
  calendarRequestMachine,
  compOffMachine,
  correctionMachine,
  employeeMachine,
  hrDocumentMachine,
  kioskMachine,
  leaveRequestMachine,
  letterMachine,
  offerAcceptanceMachine,
  payrollRunMachine,
  resignationMachine,
  shortLeaveMachine,
} from './hr.js';
import { importBatchMachine, inviteMachine } from './imports.js';
import { incidentMachine } from './incidents.js';
import { memberMachine } from './members.js';
import { partnerMachine } from './partners.js';
import { printItemMachine } from './printkit.js';
import { emailMachine, whatsAppMachine } from './messaging.js';
import { purchaseOrderMachine, vendorBillMachine, vendorMachine } from './purchasing.js';
import { reviewActionMachine, reviewMachine } from './reviews.js';
import { shopOrderMachine } from './shop.js';
import { staffCashRequestMachine, staffCashTopupMachine } from './staffCash.js';
import { stockTransferMachine } from './stock.js';
import { tdsChallanMachine } from './tds.js';
import { vaultEntryMachine } from './vault.js';

export const ALL_MACHINES = [
  copyMachine,
  loanMachine,
  reservationMachine,
  transferMachine,
  memberMachine,
  subscriptionMachine,
  discountMachine,
  memberDiscountMachine,
  paymentRequestMachine,
  refundMachine,
  depositAdjustmentMachine,
  refundRequestMachine,
  depositAccountMachine,
  deliveryMachine,
  courierMachine,
  whatsAppMachine,
  emailMachine,
  leaveRequestMachine,
  shortLeaveMachine,
  compOffMachine,
  correctionMachine,
  attendanceMonthMachine,
  calendarRequestMachine,
  attendanceExceptionMachine,
  kioskMachine,
  scanPhoneMachine,
  usbScannerMachine,
  payrollRunMachine,
  employeeMachine,
  resignationMachine,
  jobOpeningMachine,
  jobApplicationMachine,
  interviewMachine,
  hrDocumentMachine,
  letterMachine,
  offerAcceptanceMachine,
  feedbackFormMachine,
  reviewMachine,
  reviewActionMachine,
  enquiryMachine,
  followUpMachine,
  metaLeadMachine,
  referralRewardMachine,
  cashHandoverMachine,
  cashTopupMachine,
  staffCashTopupMachine,
  staffCashRequestMachine,
  expenseMachine,
  billPaymentMachine,
  bankAccountMachine,
  tdsChallanMachine,
  vendorMachine,
  purchaseOrderMachine,
  vendorBillMachine,
  upkeepTaskMachine,
  checklistRunMachine,
  circularMachine,
  assetMachine,
  importBatchMachine,
  inviteMachine,
  partnerMachine,
  albumMachine,
  stockTransferMachine,
  shopOrderMachine,
  incidentMachine,
  vaultEntryMachine,
  printItemMachine,
] as const;

/** A status field no machine declares yet: its writes are checked by their commands alone. */
export interface Undeclared {
  what: string;
  /** Where it is kept. */
  where: string;
  /** Its values. */
  values: string;
  /** Why it has no machine (yet), and where it is written. */
  why: string;
}

/** Listed in docs/STATE_MACHINES.md, so the docs never claim more than the machines cover. */
export const UNDECLARED: readonly Undeclared[] = [
  { what: 'Organization', where: 'orgs/{orgId}', values: 'ACTIVE, SUSPENDED', why: 'Set by a Super Admin, either way (organization/orgs.ts).' },
  { what: 'Branch', where: 'orgs/{orgId}/branches', values: 'ACTIVE, ARCHIVED', why: 'Archived once, never reopened (organization/branches.ts).' },
  {
    what: 'Staff access',
    where: 'users/{uid}/memberships',
    values: 'ACTIVE, REVOKED',
    why: 'Given with roles, revoked when the roles are taken away or an employee is offboarded (organization/staff.ts, hr/employees.ts).',
  },
  {
    what: 'Settings and catalogue entries',
    where: 'plans, books, authors, publishers, categories, shelf locations, departments, designations, shifts, leave types, document types, checklist templates and schedules',
    values: 'ACTIVE, ARCHIVED',
    why: 'An on/off switch: archived entries are kept for the records that use them and hidden from new choices.',
  },
  { what: 'Letter template', where: 'orgs/{orgId}/letterTemplates', values: 'DRAFT, PUBLISHED, ARCHIVED', why: 'Publishing one archives the one it replaces (hr/letterTemplates.ts).' },
  {
    what: 'Payment',
    where: 'orgs/{orgId}/payments',
    values: 'SUCCESS, NEEDS_ATTENTION',
    why: 'Written once, when the money is recorded. Refunds, kept in the same collection, have their machine (`refund`).',
  },
  { what: 'Delivery fee', where: '`fee.status` on orgs/{orgId}/deliveries', values: 'DUE, FREE, PAID', why: 'Set when the visit is asked for or dispatched, then paid or waived (delivery/fees.ts).' },
  {
    what: 'WhatsApp template',
    where: 'orgs/{orgId}/branches/{branchId}/whatsappTemplates',
    values: "NOT_SUBMITTED, then Meta's review status (PENDING, APPROVED, REJECTED, PAUSED and others)",
    why: 'Meta decides these, not StoryMaze: its webhook and the template check record what Meta says (messaging/outbox.ts, settings.ts).',
  },
  {
    what: 'Attendance day',
    where: 'orgs/{orgId}/attendance',
    values: 'PRESENT, HALF_DAY, ABSENT, WEEKLY_OFF, HOLIDAY, ON_LEAVE, IN_PROGRESS',
    why: "Worked out again from the day's punches, leave and calendar each time, not moved from one to another (hr/attendanceRules.ts).",
  },
];
