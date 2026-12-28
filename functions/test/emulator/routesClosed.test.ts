import type { CollectionReference } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';

import { bucket } from '../../src/catalogue/covers.js';
import { actionInfo } from '../../src/core/callable.js';
import { db } from '../../src/core/firebase.js';
import * as staff from '../../src/organization/staff.js';
import { everyAction } from '../../src/routes.js';
import { call, createUser, resetEmulators, signedInAgain, type TestUser } from './helpers.js';
import { sampleInputs } from './sampleInput.js';

// Every domain loaded (`api` loads each on its first call; routes.ts).
const API_ROUTES = await everyAction();

/**
 * Every action refuses a signed-in person who holds no role and no membership: none answers them, and no document or
 * stored file changes while they try, but for the count of their own tries at the actions with an hourly limit (which
 * counts refused tries too, core/limits.ts). Only the actions declared open (core/callable.ts `Access.open`) are skipped, and
 * the list of those is pinned here, so making one more open is a decision someone reads. A new action that forgets
 * its permission check fails here. In production the pipeline refuses a handler that decided nothing: a command
 * before anything commits, a query only by withholding its answer (what it already wrote or asked of another service
 * stays done, unless it called `actor.assertDecided()` first). Calls to other services are not seen here: the
 * emulators have no gateway or courier set up. Synthetic data only.
 *
 * Likewise for the second sign-in step (docs/RBAC.md §4.2): a Super Admin and an all-branches Branch Owner of the same
 * organization, from a sign-in that hasn't passed it, are refused by every action but the step's own
 * (SECOND_STEP_REQUIRED), open ones included, with nothing changed. The step's own (core/callable.ts
 * `Access.beforeSecondStep`) are pinned here too.
 */

const OPEN = [
  'copies-availability',
  'copies-availabilityMany',
  'me-join',
  'me-joinOptions',
  'me-overview',
  'platform-bootstrapSuperAdmin',
  'signin-sendCode',
  'signin-skip',
  'signin-status',
  'signin-verifyCode',
  'users-ensureProfile',
];

/** The only actions that answer someone who must pass the second sign-in step before this sign-in has. */
const BEFORE_SECOND_STEP = ['signin-sendCode', 'signin-skip', 'signin-status', 'signin-verifyCode'];

const ORG = 'org_probe';
const A = 'branch_a';
const B = 'branch_b';
/** Records the inputs name by id, so a handler gets past "not found" to its permission check. */
const IDS: Record<string, string> = {
  orgId: ORG,
  branchId: A,
  homeBranchId: A,
  fromBranchId: A,
  toBranchId: B,
  memberId: 'mem_1',
  guardianMemberId: 'mem_1',
  bookId: 'book_1',
  copyId: 'copy_1',
  planId: 'plan_1',
  subscriptionId: 'sub_1',
  deliveryId: 'del_1',
  reservationId: 'res_1',
  loanId: 'loan_1',
  employeeId: 'emp_1',
  transferId: 'tr_1',
  paymentId: 'pay_1',
  refundId: 'pay_1',
  paymentRequestId: 'preq_1',
  adjustmentId: 'adj_1',
  correctionId: 'corr_1',
  leaveId: 'leave_1',
  offerId: 'offer_1',
  templateId: 'tpl_1',
  documentId: 'doc_1',
  typeId: 'type_1',
  shiftId: 'shift_1',
  designationId: 'des_1',
  departmentId: 'dep_1',
  locationId: 'loc_1',
  roleId: 'role_1',
  formId: 'form_1',
  actionId: 'act_1',
  // 2026-12-18: a member's note and a refund waiting for a second person (Phase 4).
  noteId: 'note_1',
  corrects: 'note_1',
  refundRequestId: 'rr_1',
  // 2026-12-19: a check-in kiosk and a change made beyond the limits (docs/HRMS.md §8).
  kioskId: 'kiosk_1',
  // 2026-12-22: a card scan a kiosk recorded, with a photo (docs/HRMS.md §8).
  scanId: 'kiosk_1_scan-0001',
  // 2026-12-22: a scanner phone and a USB scanner (docs/DEVICES.md).
  scanPhoneId: 'phone_1',
  usbScannerId: 'usb_1',
  exceptionId: 'exc_1',
  // 2026-12-18: enquiries (an enquiry, its follow-up, a website submission, a Facebook lead).
  enquiryId: 'enq_1',
  followUpId: 'fu_1',
  submissionId: 'web_1',
  leadId: '1234567890',
  // 2026-12-18: the cash book and expenses (a handover, an entry, an expense).
  handoverId: 'hand_1',
  entryId: 'ent_1',
  expenseId: 'exp_1',
  // 2026-12-19: purchasing (a vendor, a purchase order, a vendor's bill).
  vendorId: 'ven_1',
  orderId: 'po_1',
  billId: 'bill_1',
  // 2026-12-19: a branch calendar request, a comp-off and a short leave, each someone else's and waiting.
  changeId: 'chg_1',
  compOffId: 'co_1',
  shortLeaveId: 'sl_1',
  // 2026-12-18: a resignation, and hiring (an opening, an application, an interview), each someone else's.
  resignationId: 'resig_1',
  openingId: 'open_1',
  applicationId: 'app_1',
  interviewId: 'int_1',
  // 2026-12-19: branch upkeep (a task), checklists (a template, a schedule, a run), a circular and an asset.
  taskId: 'task_1',
  photoId: 'p-1',
  checklistId: 'chk_1',
  scheduleId: 'sch_1',
  runId: 'run_1',
  itemKey: 'i1',
  circularId: 'circ_1',
  assetId: 'asset_1',
  // 2026-12-24: a handyman of the facility list and a step of a task (docs/FACILITY.md).
  handymanId: 'hm_1',
  subtaskId: 's1',
  // 2026-12-19: an event album and one of its photos (the photo's id is `photoId` above, shared with the upkeep task's
  // photo: they are kept at different paths), an item, a transfer of stock and a shop order (Phase 7).
  albumId: 'alb_1',
  itemId: 'item_1',
  stockTransferId: 'st_1',
  shopOrderId: 'so_1',
  // 2026-12-20: an incident and one of its files, a vault entry and an item of the print kit.
  incidentId: 'inc_1',
  fileId: 'incf_1',
  vaultEntryId: 'vault_1',
  printItemId: 'pki_1',
  // 2026-12-24: an upload slot of the print & brand kit (printkit/uploads.ts, D160).
  slotId: 'slot_1',
  // 2026-12-22: Purchases & payments (D111): a payment against a bill, and a company bank account.
  billPaymentId: 'bpay_1',
  accountId: 'acct_1',
  // 2026-12-22: petty cash head office sent a branch, and staff petty cash (cash given, an entry, a request), each
  // someone else's and waiting (docs/CASHBOOK.md §4, docs/STAFF_CASH.md).
  topupId: 'top_1',
  staffTopupId: 'stp_1',
  staffEntryId: 'ste_1',
  staffRequestId: 'str_1',
};
/** Inputs whose fields depend on each other, beyond what `sampleInput` makes up field by field. */
const OVERRIDES: Record<string, Record<string, unknown>> = {
  'shifts-save': { start: '09:00', end: '17:00' },
  'salary-save': { earnings: [{ code: 'BASIC', name: 'Basic pay', amount: 20000 }] },
  // An empty change would be refused or done with nothing written either way: name a switch, so the probe would see a write.
  'modules-set': { states: { desk: 'OFF' } },
  'orgs-setBranding': { color: null },
  // 2026-12-22: the organisation's PAN and TAN in their own shapes, so only the check of who is asking can refuse it.
  'shifts-setBranchTimings': { timings: null },
  // An empty change is refused: name a switch, so the probe would see a write.
  'notifications-set': { events: { leave_decided: { inApp: false } } },
  // A slide id as the Training hub sends it (help/decks.ts), so a probe that got through would show as a write.
  'training-seen': { deck: 'desk', slides: [{ id: 'task:issue-books-to-a-member:1', hash: 'abc123' }] },
  // An answer that fits the probe form's one question, so only the check of who is answering can refuse it.
  'me-feedbackAnswer': { answers: { q1: 4 } },
  // 2026-12-24: ID cards issued to the people whose cards are printed name a real person (kiosk-cardCodesFor before).
  // (A kiosk is added without a key now: the tablet pairs from its link.)
  'idCards-issue': { employeeIds: [IDS.employeeId] },
  // 2026-12-22: a scanner phone's pairing link code and its key in their own shapes (docs/DEVICES.md).
  'scanPhones-pair': { token: 'a'.repeat(64), secret: 'b'.repeat(43) },
  'scanPhones-seen': { secret: 'b'.repeat(43) },
  // 2026-12-19: field days that start today.
  'attendance-setFieldDays': { from: '2099-01-01', to: '2099-01-01' },
  // 2026-12-18: a petty cash spend needs a receipt or a reason why there is none.
  'cash-spendPetty': { noReceiptReason: 'Probe reason' },
  // 2026-12-22: a branch declining head office's petty cash, a staff spend without its bill and a request declined
  // each say why; staff petty cash is given to someone else.
  'cash-decideTopup': { reason: 'Probe reason' },
  'staffcash-decideTopup': { reason: 'Probe reason' },
  'staffcash-decideRequest': { reason: 'Probe reason' },
  'staffcash-spend': { noBillReason: 'Probe reason', day: '2026-11-20' },
  'staffcash-request': { neededBy: null },
  // 2026-12-18: the list of expense categories needs one in use.
  'expenses-saveSettings': { categories: [{ id: null, name: 'Probe category', active: true }] },
  // 2026-12-19: an order needs a line, and its deliveries and bills name lines of it.
  // 2026-12-22: a Master Control section, with one value of it changed (D95).
  'config-setControl': { section: 'security', values: { keepSignedInDays: 7 } },
  'purchasing-save': { lines: [{ kind: 'OTHER', title: 'Probe item', quantity: 1, unitPriceMinor: 100 }] },
  'purchasing-receiveItems': { lines: [{ lineId: 'L1', quantity: 1 }] },
  'purchasing-saveBill': { lines: [{ lineId: 'L1', quantity: 1 }] },
  // 2026-12-22: a bill names who was paid (a vendor on the list or a one-off payee), and a payment names one bill, of
  // either kind (D111).
  'expenses-save': { vendor: 'Probe payee' },
  'finance-pay': { expenseId: IDS.expenseId },
  'finance-payForm': { expenseId: IDS.expenseId },
  // 2026-12-22: TDS names a financial year (and a quarter), challans the deductions they pay (a payment's key), a
  // return its 15-digit token.
  'tds-overview': { fy: '2026-27' },
  'tds-workbook': { fy: '2026-27', quarter: 1 },
  'tds-recordChallan': { keys: ['P_probe'], bsrCode: '0510308', serial: '00042', depositedOn: '2026-06-05' },
  'tds-correctChallan': { keys: ['P_probe'], bsrCode: '0510308', serial: '00042', depositedOn: '2026-06-05' },
  'tds-recordReturn': { fy: '2026-27', quarter: 1, form: '26Q', filedOn: '2026-07-20', token: '123456789012345' },
  // 2026-12-19: a percentage discount names its percentage; GST settings may be saved without a registration (invoices off).
  'discounts-save': { kind: 'PERCENT', percent: 10 },
  'invoices-saveSettings': { registration: null },
  'invoices-saveBranch': { registration: null },
  // 2026-12-18: an interview is booked for a time with an offset, from now to a year ahead.
  'hiring-bookInterview': { at: '2099-01-01T10:00:00+05:30' },
  // 2026-12-19: a circular is acknowledged at its version; a checklist template keeps an item; a schedule's day of the
  // week or month goes with how often it is due.
  'circulars-acknowledge': { version: 1 },
  'checklists-saveTemplate': { items: [{ label: 'Probe item', needsPhoto: false }] },
  'checklists-saveSchedule': { frequency: 'DAILY' },
  // An asset sent for repair says where it went and what is wrong.
  'assets-repair': { note: 'Probe repair' },
  // 2026-12-20: the employee whose assets are listed is `holderId` (so the router judges the module anywhere it is On).
  'assets-held': { holderId: IDS.employeeId },
  // 2026-12-18: an invitation's link carries a token of hex digits.
  'invites-accept': { token: 'ab'.repeat(16) },
  // 2026-12-18: a tie-up renews after it starts; the register is listed for a branch or for a member, not both.
  'partners-save': { startDate: '2099-01-01', renewalDate: '2099-12-31' },
  'memberLetters-list': { branchId: A },
  // 2026-12-19: a new album names its branch; stock goes from one branch to another.
  'albums-save': { branchId: A },
  'stock-transfer': { fromBranchId: A, toBranchId: B },
  // 2026-12-20: a new vault entry needs its password; an incident happened in the past.
  'vault-save': { vaultEntryId: null, value: 'probe-value' },
  'incidents-record': { occurredOn: '2026-11-20' },
  'incidents-update': { occurredOn: '2026-11-20' },
  // A week is named by its Monday.
  ...Object.fromEntries(['reviews-get', 'reviews-start', 'reviews-refreshFigures', 'reviews-save', 'reviews-close', 'reviews-reopen', 'reviews-addAction'].map((a) => [a, { week: '2026-11-16' }])),
};

/** Every document an id above names, each at its own branch (A) with whatever a handler reads before its check. */
async function seed() {
  const common = {
    orgId: ORG,
    branchId: A,
    homeBranchId: A,
    currentBranchId: A,
    fromBranchId: A,
    toBranchId: B,
    memberId: IDS.memberId,
    employeeId: IDS.employeeId,
    subscriptionId: IDS.subscriptionId,
    bookId: IDS.bookId,
    name: 'Probe record',
    fullName: 'Probe Person',
    code: 'PRB-1',
    status: 'ACTIVE',
    createdAt: new Date(),
  };
  const at = (path: string, data: Record<string, unknown> = {}) => db.doc(path).set({ ...common, ...data });
  const org = (path: string, data: Record<string, unknown> = {}) => at(`orgs/${ORG}/${path}`, data);
  await at(`orgs/${ORG}`, { name: 'Probe Library', type: 'CORPORATE' });
  await Promise.all([
    org(`branches/${A}`, { name: 'Probe A', delivery: { enabled: true } }),
    org(`branches/${B}`, { name: 'Probe B' }),
    org(`members/${IDS.memberId}`, { accountHolderUid: 'someone-else', audience: 'ADULT' }),
    at(`books/${IDS.bookId}`, { title: 'Probe Title' }),
    org(`copies/${IDS.copyId}`, { status: 'AVAILABLE' }),
    org(`plans/${IDS.planId}`),
    org(`subscriptions/${IDS.subscriptionId}`, { status: 'PENDING_PAYMENT' }),
    org(`deliveries/${IDS.deliveryId}`, { status: 'OUT', rider: { uid: 'someone-else' }, sent: [], collected: [] }),
    org(`reservations/${IDS.reservationId}`, { status: 'WAITING' }),
    org(`loans/${IDS.loanId}`),
    org(`employees/${IDS.employeeId}`, { uid: 'someone-else' }),
    org(`employees/${IDS.employeeId}/documents/${IDS.documentId}`, { status: 'PENDING', uploadedBy: 'someone-else' }),
    org(`transfers/${IDS.transferId}`, { status: 'DRAFT' }),
    org(`payments/${IDS.paymentId}`),
    org(`paymentRequests/${IDS.paymentRequestId}`, { status: 'OPEN' }),
    org(`depositAdjustments/${IDS.adjustmentId}`, { status: 'PENDING' }),
    org(`attendanceCorrections/${IDS.correctionId}`, { status: 'PENDING', employeeUid: 'someone-else' }),
    org(`leaveRequests/${IDS.leaveId}`, { status: 'PENDING', employeeUid: 'someone-else' }),
    org(`calendarRequests/${IDS.changeId}`, { date: '2026-11-20', month: '2026-11', year: '2026', kind: 'HOLIDAY', reason: 'Probe reason', status: 'PENDING', requestedBy: 'someone-else' }),
    org(`compOffs/${IDS.compOffId}`, { status: 'PENDING', employeeUid: 'someone-else', date: '2026-11-15', year: '2026', days: 1, expiresOn: '2099-01-01', requestedBy: 'someone-else' }),
    org(`shortLeaves/${IDS.shortLeaveId}`, { status: 'PENDING', employeeUid: 'someone-else', date: '2026-11-20', month: '2026-11', from: '10:00', minutes: 60, appliedBy: 'someone-else' }),
    org(`resignations/${IDS.resignationId}`, { status: 'SUBMITTED', employeeUid: 'someone-else', proposedLastDay: '2099-01-01', noticeDays: 30 }),
    org(`jobOpenings/${IDS.openingId}`, { title: 'Probe opening', status: 'OPEN', positions: 1, filled: 0 }),
    org(`jobApplications/${IDS.applicationId}`, { openingId: IDS.openingId, openingTitle: 'Probe opening', stage: 'SHORTLISTED', interviewerUids: [], cv: null, employeeId: null }),
    org(`interviews/${IDS.interviewId}`, { applicationId: IDS.applicationId, status: 'BOOKED', interviewerUids: ['someone-else'], interviewers: [], at: new Date(Date.now() - 60_000), feedback: {} }),
    org(`offerLetters/${IDS.offerId}`, { status: 'RELEASED', employeeUid: 'someone-else' }),
    org(`members/${IDS.memberId}/notes/${IDS.noteId}`, { text: 'Probe note', authorUid: 'someone-else' }),
    org(`kiosks/${IDS.kioskId}`, { status: 'ACTIVE', sleep: 'HOURS', branchId: A }),
    // 2026-12-22: a scanner phone in use and a USB scanner listed (docs/DEVICES.md).
    org(`scanPhones/${IDS.scanPhoneId}`, { status: 'ACTIVE', branchId: A, name: 'Probe phone', givenTo: null, pairNo: 1, pairedNo: 1, keyDigest: 'x' }),
    org(`usbScanners/${IDS.usbScannerId}`, { status: 'IN_USE', branchId: A, name: 'Probe scanner', connection: 'USB', desk: '', model: '', asset: null }),
    org(`kioskScans/${IDS.scanId}`, { kioskId: IDS.kioskId, branchId: A, employeeId: IDS.employeeId, photo: { path: 'kiosk-photos/probe/p.jpg', bucket: 'probe' } }),
    org(`attendanceExceptions/${IDS.exceptionId}`, { status: 'OPEN', by: 'someone-else', employeeId: IDS.employeeId }),
    org(`refundRequests/${IDS.refundRequestId}`, { status: 'REQUESTED', paymentId: IDS.paymentId, requestedBy: 'someone-else', amountMinor: 100, depositMinor: 0 }),
    org(`letterTemplates/${IDS.templateId}`),
    org(`documentTypes/${IDS.typeId}`),
    org(`leaveTypes/${IDS.typeId}`),
    org(`shifts/${IDS.shiftId}`),
    org(`designations/${IDS.designationId}`),
    org(`departments/${IDS.departmentId}`),
    org(`locations/${IDS.locationId}`),
    at(`roles/${IDS.roleId}`, { permissions: ['books.view'], branchIds: ['*'] }),
    org(`feedbackForms/${IDS.formId}`, {
      title: 'Probe form',
      intro: '',
      branchIds: [A],
      audience: 'ANYONE',
      closesOn: null,
      version: 1,
      status: 'PUBLISHED',
      questions: [{ key: 'q1', kind: 'RATING', label: 'How was it?', required: true, options: [] }],
    }),
    org(`branchReviews/${A}__2026-11-16`, { week: '2026-11-16', status: 'OPEN', version: 1, agenda: [], minutes: '', attendees: '', figures: null, snapshot: null }),
    org(`reviewActions/${IDS.actionId}`, { text: 'Probe action', owner: { uid: null, name: 'Someone' }, dueOn: '2026-11-20', status: 'OPEN', raisedWeek: '2026-11-16', doneWeek: null, note: '' }),
    org(`enquiries/${IDS.enquiryId}`, {
      source: 'WALK_IN',
      phone: '+919876543210',
      email: '',
      interests: { children: true, adult: false, planId: null, planName: null },
      notes: '',
      owner: null,
      status: 'NEW',
      lostReason: null,
      lostNote: '',
      member: null,
      referrer: null,
      origin: null,
      nextFollowUp: null,
      month: '2026-11',
      version: 1,
    }),
    org(`enquiryFollowUps/${IDS.followUpId}`, { enquiryId: IDS.enquiryId, dueOn: '2026-11-20', note: '', owner: null, status: 'OPEN', outcome: '', remindedOn: null }),
    at(`siteSubmissions/${IDS.submissionId}`, { form: 'MEMBERSHIP', phone: '+91 98765 43210', email: '', message: '', readers: 'Children', handled: false }),
    org(`metaLeads/${IDS.leadId}`, { status: 'FAILED', formId: '111', tries: 5 }),
    org(`cashHandovers/${IDS.handoverId}`, {
      number: 'CH-PRB-0001',
      amountMinor: 1000,
      status: 'SUBMITTED',
      day: '2026-11-20',
      from: { uid: 'someone-else', name: 'Someone' },
      to: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`cashEntries/${IDS.entryId}`, { book: 'PETTY', kind: 'SPEND', direction: 'OUT', amountMinor: 1000, day: '2026-11-20', number: 1, note: 'Probe spend', receipt: null }),
    org(`cashTopups/${IDS.topupId}`, { number: 'PT-PRB-0001', amountMinor: 1000, status: 'SENT', givenBy: { uid: 'someone-else', name: 'Someone' }, note: '' }),
    org(`staffCashTopups/${IDS.staffTopupId}`, {
      number: 'SPT-00001',
      holderUid: 'someone-else',
      holderName: 'Someone',
      amountMinor: 1000,
      status: 'SENT',
      givenBy: { uid: 'someone-else', name: 'Someone' },
      note: '',
    }),
    org(`staffCashEntries/${IDS.staffEntryId}`, {
      number: 'SPC-00001',
      holderUid: 'someone-else',
      holderName: 'Someone',
      kind: 'SPENT',
      direction: 'OUT',
      amountMinor: 1000,
      day: '2026-11-20',
      month: '2026-11',
      fileCount: 0,
      reversedBy: null,
    }),
    org(`staffCashRequests/${IDS.staffRequestId}`, { number: 'SPR-00001', holderUid: 'someone-else', holderName: 'Someone', amountMinor: 1000, status: 'REQUESTED', reason: 'Probe' }),
    org(`expenses/${IDS.expenseId}`, {
      number: 'EX-PRB-00001',
      kind: 'EXPENSE',
      category: { id: 'cat_1', name: 'Stationery' },
      vendor: 'Probe vendor',
      description: 'Probe expense',
      billDate: '2026-11-20',
      month: '2026-11',
      amountMinor: 1000,
      gstMinor: 0,
      dueOn: null,
      attachment: null,
      noBillReason: 'None',
      status: 'SUBMITTED',
      approval: { level: 'BRANCH', limitMinor: 500000 },
      createdBy: { uid: 'someone-else', name: 'Someone' },
      paid: null,
    }),
    org(`vendors/${IDS.vendorId}`, { name: 'Probe vendor', nameLower: 'probe vendor', phone: '+91 98765 43210', email: '', gstin: null, paymentTermsDays: 30, bank: null }),
    // 2026-12-22: someone else's payment against the vendor's bill, and an account every branch pays from (D111).
    org(`billPayments/${IDS.billPaymentId}`, {
      number: 'PAY-2026-00001',
      branchId: A,
      bill: { kind: 'VENDOR_BILL', id: IDS.billId, number: 'PO-2026-00001 · INV-1', billNumber: 'INV-1', orderNumber: 'PO-2026-00001', category: null },
      vendor: { id: IDS.vendorId, name: 'Probe vendor', pan: null, nri: false },
      paidOn: '2026-11-20',
      month: '2026-11',
      amountMinor: 50,
      tdsMinor: 0,
      tdsBp: 0,
      tdsSection: '',
      mode: 'NEFT',
      reference: 'UTR0001',
      account: null,
      advance: false,
      entry: null,
      note: '',
      status: 'RECORDED',
      createdBy: { uid: 'someone-else', name: 'Someone' },
      corrections: [],
      reversal: null,
    }),
    org(`bankAccounts/${IDS.accountId}`, { name: 'Probe account', bankName: 'Probe Bank', ifsc: 'PROB0000001', last4: '1234', account: 'sealed', branchIds: null, status: 'ACTIVE' }),
    org(`purchaseOrders/${IDS.orderId}`, {
      number: 'PO-2026-00001',
      vendor: { id: IDS.vendorId, name: 'Probe vendor', gstin: null, phone: '', email: 'probe@example.test', address: null, paymentTermsDays: 30 },
      orderDate: '2026-11-20',
      expectedOn: null,
      notes: '',
      status: 'PENDING',
      approval: { level: 'BRANCH', selfApproveMinor: 0, branchLimitMinor: 500000 },
      lines: [
        {
          lineId: 'L1',
          kind: 'OTHER',
          bookId: null,
          isbn: null,
          title: 'Probe item',
          author: '',
          quantity: 2,
          unitPriceMinor: 100,
          discountBp: 0,
          gstBp: 0,
          grossMinor: 200,
          discountMinor: 0,
          taxableMinor: 200,
          gstMinor: 0,
          totalMinor: 200,
          receivedQty: 0,
          billedQty: 0,
        },
      ],
      totals: { grossMinor: 200, discountMinor: 0, taxableMinor: 200, gstMinor: 0, totalMinor: 200 },
      createdBy: { uid: 'someone-else', name: 'Someone' },
      sent: null,
      pdf: null,
      billedMinor: 0,
    }),
    org(`upkeepTasks/${IDS.taskId}`, {
      number: 'UP-PRB-00001',
      title: 'Probe problem',
      where: 'Counter',
      details: '',
      urgency: 'NORMAL',
      status: 'ASSIGNED',
      reportedBy: { uid: 'someone-else', name: 'Someone' },
      assignee: { kind: 'STAFF', uid: 'someone-else', name: 'Someone' },
      assigneeUid: 'someone-else',
      dueOn: '2099-01-01',
      assignedBy: null,
      done: null,
      cost: null,
      signedOff: null,
      cancelled: null,
      reopened: 0,
      photoCount: 0,
      subtasks: [{ id: IDS.subtaskId, text: 'Probe step', done: false, doneBy: null }],
    }),
    org(`handymen/${IDS.handymanId}`, { name: 'Probe Plumber', mobile: '+919845011111', otherPhone: '', tags: ['PLUMBER'], branchIds: [A], rate: '', notes: '', status: 'ACTIVE' }),
    org(`upkeepTasks/${IDS.taskId}/photos/${IDS.photoId}`, {
      path: 'upkeep/probe/p-1.jpg',
      bucket: 'probe',
      contentType: 'image/jpeg',
      size: 1,
      fileName: 'p.jpg',
      stage: 'REPORTED',
      by: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`checklistTemplates/${IDS.checklistId}`, {
      name: 'Probe checklist',
      kind: 'OPENING',
      items: [{ key: 'i1', label: 'Probe item', needsPhoto: false }],
      branchId: null,
      updatedBy: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`checklistSchedules/${IDS.scheduleId}`, { checklistId: IDS.checklistId, frequency: 'DAILY', weekdays: [], monthDay: null, dueBy: '23:59', activeFrom: '2026-11-01' }),
    org(`checklistRuns/${IDS.runId}`, {
      scheduleId: IDS.scheduleId,
      checklistId: IDS.checklistId,
      name: 'Probe checklist',
      kind: 'OPENING',
      day: '2026-11-20',
      dueBy: '23:59',
      items: [{ key: 'i1', label: 'Probe item', needsPhoto: false }],
      photos: {},
      photoCount: 0,
      answers: null,
      status: 'OPEN',
      late: false,
      startedBy: null,
      submittedBy: null,
      submittedAt: null,
    }),
    org(`circulars/${IDS.circularId}`, {
      title: 'Probe circular',
      body: 'Probe circular text',
      pdf: null,
      audience: { branchIds: [], roles: [], departmentIds: [] },
      ackBy: null,
      status: 'PUBLISHED',
      version: 1,
      publishedAt: new Date(),
      publishedBy: null,
      withdrawn: null,
      createdBy: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`assets/${IDS.assetId}`, {
      tag: 'AST-00001',
      category: 'PC',
      make: '',
      model: '',
      serial: '',
      status: 'IN_STORE',
      holder: null,
      condition: 'GOOD',
      notes: '',
      disposal: null,
      documentCount: 0,
      purchase: { date: null, priceMinor: null, vendorId: null, vendorName: '', invoiceNumber: '' },
      warrantyUntil: null,
      amcUntil: null,
    }),
    org(`albums/${IDS.albumId}`, { title: 'Probe album', eventDate: '2026-11-20', description: '', status: 'DRAFT', planIds: [], photoCount: 1, coverPhotoId: null, coverThumbPath: null }),
    org(`albumPhotos/${IDS.photoId}`, { albumId: IDS.albumId, path: null, thumbPath: 'album-thumbs/probe.jpg', width: 1, height: 1, bytes: 1, caption: '', memberIds: [] }),
    org(`stockItems/${IDS.itemId}`, { sku: 'PRB-1', name: 'Probe item', category: 'OTHER', unit: 'piece', priceMinor: 100, gstRateBps: 0, hsn: '', forSale: true, lowLevel: 0, description: '' }),
    org(`stockTransfers/${IDS.stockTransferId}`, { status: 'SENT', lines: [{ itemId: IDS.itemId, sku: 'PRB-1', name: 'Probe item', qty: 1 }] }),
    org(`shopOrders/${IDS.shopOrderId}`, {
      number: 'PRB-SO2627-00001',
      status: 'PLACED',
      channel: 'ONLINE',
      fulfilment: 'COLLECT',
      memberCode: 'PRB-1',
      memberName: 'Probe Person',
      lines: [{ itemId: IDS.itemId, sku: 'PRB-1', name: 'Probe item', unit: 'piece', qty: 1, unitPriceMinor: 100, gstRateBps: 0, hsn: '', amountMinor: 100 }],
      totalMinor: 100,
      held: false,
      holdUntil: null,
      pay: null,
      paymentId: null,
      deliveryId: null,
      refund: null,
      cancelReason: null,
      placedBy: 'someone-else',
    }),
    org(`incidents/${IDS.incidentId}`, {
      number: 'INC-PRB-00001',
      occurredOn: '2026-11-20',
      occurredAt: '',
      place: 'Reading room',
      kind: 'OTHER',
      severity: 'LOW',
      people: [],
      memberIds: [],
      employeeIds: [],
      description: 'Probe incident',
      actionTaken: '',
      restricted: false,
      status: 'REPORTED',
      reportedBy: { uid: 'someone-else', name: 'Someone' },
      handler: null,
      actions: [{ id: IDS.actionId, text: 'Probe action', owner: { uid: 'someone-else', name: 'Someone' }, dueOn: '2026-11-20', done: false, doneAt: null, doneBy: null }],
      involved: ['someone-else'],
      outcome: '',
      closedAt: null,
      closedBy: null,
      fileCount: 1,
    }),
    org(`incidentFiles/${IDS.fileId}`, {
      incidentId: IDS.incidentId,
      path: 'incidents/probe/probe.png',
      bucket: 'probe',
      contentType: 'image/png',
      size: 1,
      fileName: 'probe.png',
      addedBy: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`vaultEntries/${IDS.vaultEntryId}`, {
      kind: 'WIFI',
      username: '',
      url: '',
      notes: '',
      roles: ['LIBRARIAN'],
      people: [],
      peopleUids: [],
      shown: 0,
      lastShownBy: null,
      valueChangedBy: { uid: 'someone-else', name: 'Someone' },
      createdBy: { uid: 'someone-else', name: 'Someone' },
    }),
    at(`printKitItems/${IDS.printItemId}`, {
      title: 'Probe poster',
      category: 'POSTER',
      size: 'A3',
      description: '',
      version: 1,
      fill: { place: 'BOTTOM', qr: 'JOIN' },
      downloads: 0,
      fills: 0,
      current: {
        versionId: 'v1',
        number: 1,
        path: 'printkit/probe/v1.pdf',
        bucket: 'probe',
        contentType: 'application/pdf',
        size: 1,
        fileName: 'probe.pdf',
        note: '',
        by: { uid: 'someone-else', name: 'Someone' },
        at: new Date(),
      },
      createdBy: { uid: 'someone-else', name: 'Someone' },
    }),
    org(`vendorBills/${IDS.billId}`, {
      orderId: IDS.orderId,
      orderNumber: 'PO-2026-00001',
      vendor: { id: IDS.vendorId, name: 'Probe vendor' },
      billNumber: 'INV-1',
      billDate: '2026-11-20',
      month: '2026-11',
      dueOn: '2026-12-20',
      lines: [{ lineId: 'L1', title: 'Probe item', quantity: 1, expectedMinor: 100 }],
      amountMinor: 100,
      gstMinor: 0,
      expectedMinor: 100,
      differenceMinor: 0,
      flags: [],
      differenceNote: '',
      status: 'UNPAID',
      paid: null,
    }),
  ]);
}

interface Outcome {
  action: string;
  /** The input sent, as text (actions taking a choice such as `kind` are called once for each). */
  input: string;
  /** `ok` if it answered, else the reason it refused. */
  outcome: string;
}

/** Every document in the database and every stored file, each with when it last changed. */
async function everything(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (cols: CollectionReference[]): Promise<void> => {
    for (const col of cols) {
      const [docs, refs] = await Promise.all([col.get(), col.listDocuments()]);
      for (const d of docs.docs) out.set(d.ref.path, d.updateTime.toDate().toISOString());
      // Every document id, also those that exist only as the parent of a subcollection.
      for (const ref of refs) await walk(await ref.listCollections());
    }
  };
  await walk(await db.listCollections());
  const [files] = await bucket().getFiles();
  for (const f of files) out.set(`storage:${f.name}`, String(f.metadata.generation));
  return out;
}

/** The action whose hourly limit counts `uid`'s tries in this document (`rateLimits/{action}:uid:{uid}@{hour}`), if it is one. */
const triesCounted = (path: string, uid: string) => new RegExp(`^rateLimits/([A-Za-z]+-[A-Za-z]+):uid:${uid}@`).exec(path)?.[1];

/** What changed between two `everything()` listings: paths added, removed or rewritten. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((p) => before.get(p) !== after.get(p)).sort();
}

/** `ok` if the call answered, else the reason it refused. */
async function outcomeOf(fn: (typeof API_ROUTES)[string], who: TestUser, input: Record<string, unknown>): Promise<string> {
  try {
    await call(fn, who, input, actionInfo(fn)!.kind === 'command' ? undefined : null);
    return 'ok';
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string };
    return err.details?.reason ?? err.code ?? 'error';
  }
}

/** What each action did when the person with no role called it. */
async function probe(nobody: TestUser) {
  const outcomes: Outcome[] = [];
  for (const [action, fn] of Object.entries(API_ROUTES)) {
    const info = actionInfo(fn)!;
    if (info.open) continue;
    for (const input of sampleInputs(info.input, IDS, OVERRIDES[action])) {
      outcomes.push({ action, input: JSON.stringify(input), outcome: await outcomeOf(fn, nobody, input) });
    }
  }
  return outcomes;
}

let nobody: TestUser;
let outcomes: Outcome[];
let changed: string[];

beforeAll(async () => {
  await resetEmulators();
  await seed();
  nobody = await createUser('nobody@stories.test');
  const before = await everything();
  outcomes = await probe(nobody);
  changed = changes(before, await everything());
}, 300_000);

describe('every action checks who is asking', () => {
  it('the actions that answer anyone signed in are exactly the ones declared open, each saying why', () => {
    const open = Object.entries(API_ROUTES).filter(([, fn]) => actionInfo(fn)?.open);
    expect(open.map(([action]) => action).sort()).toEqual(OPEN);
    for (const [action, fn] of open) expect(actionInfo(fn)!.open!.length, action).toBeGreaterThan(20);
  });

  it('the probe reaches every handler: each made-up input passes the action’s own validation', () => {
    const invalid = Object.entries(API_ROUTES)
      .filter(([, fn]) => !actionInfo(fn)!.open)
      .filter(([action, fn]) => !actionInfo(fn)!.input.safeParse(sampleInputs(actionInfo(fn)!.input, IDS, OVERRIDES[action])[0]).success)
      .map(([action]) => action);
    expect(invalid).toEqual([]);
    expect(new Set(outcomes.map((o) => o.action)).size).toBe(Object.keys(API_ROUTES).length - OPEN.length);
    expect(outcomes.length).toBeGreaterThan(190);
  });

  it('a signed-in person with no role and no membership gets nothing from any other action', () => {
    expect(outcomes.filter((o) => o.outcome === 'ok').map((o) => `${o.action} ${o.input}`)).toEqual([]);
  });

  it('every action refuses them by a decision of its own, never by the pipeline catching a handler that checked nothing', () => {
    expect(outcomes.filter((o) => o.outcome === 'NO_ACCESS_CHECK').map((o) => `${o.action} ${o.input}`)).toEqual([]);
  });

  it('nothing changed while they tried: no document written, changed or deleted, no file stored or removed', () => {
    // Bar one thing: a try at an action with an hourly limit counts, refused or not (core/limits.ts). That count, kept
    // under their own uid, is all such a refused try writes, and every limited action they tried kept one.
    const counts = changed.filter((p) => triesCounted(p, nobody.uid));
    expect(changed.filter((p) => !counts.includes(p))).toEqual([]);
    const limited = Object.entries(API_ROUTES)
      .filter(([, fn]) => actionInfo(fn)!.limit && !actionInfo(fn)!.open)
      .map(([action]) => action);
    expect(limited.length).toBeGreaterThan(5);
    expect([...new Set(counts.map((p) => triesCounted(p, nobody.uid)))].sort()).toEqual(limited.sort());
  });
});

describe('every action but the step’s own waits for the second sign-in step', () => {
  let callers: TestUser[];
  /** What each action did when each of them called it. */
  let refused: { action: string; who: string; outcome: string }[];
  let changedMeanwhile: string[];

  beforeAll(async () => {
    // Both have passed the step for the sign-in the helpers call from; the probe calls from a new one.
    const sa = await createUser('probe-admin@stories.test', { superAdmin: true });
    const owner = await createUser('probe-owner@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: ORG, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    callers = [sa, owner].map((u) => signedInAgain(u));
    const before = await everything();
    refused = [];
    for (const [action, fn] of Object.entries(API_ROUTES)) {
      const info = actionInfo(fn)!;
      if (info.beforeSecondStep) continue;
      // The step is checked before the handler, so one valid input per action is enough.
      const input = sampleInputs(info.input, IDS, OVERRIDES[action])[0];
      for (const who of callers) refused.push({ action, who: who.email, outcome: await outcomeOf(fn, who, input) });
    }
    changedMeanwhile = changes(before, await everything());
  }, 300_000);

  it('the actions that answer before the step are exactly the step’s own, each saying why', () => {
    const before = Object.entries(API_ROUTES).filter(([, fn]) => actionInfo(fn)?.beforeSecondStep);
    expect(before.map(([action]) => action).sort()).toEqual(BEFORE_SECOND_STEP);
    for (const [action, fn] of before) expect(actionInfo(fn)!.beforeSecondStep!.length, action).toBeGreaterThan(20);
  });

  it('a Super Admin and a Branch Owner whose sign-in hasn’t passed are refused by every other action, open ones too', () => {
    expect(refused).toHaveLength((Object.keys(API_ROUTES).length - BEFORE_SECOND_STEP.length) * callers.length);
    expect(refused.filter((o) => o.outcome !== 'SECOND_STEP_REQUIRED').map((o) => `${o.action} as ${o.who}: ${o.outcome}`)).toEqual([]);
  });

  it('nothing changed while they tried, but the count of their tries at the actions with an hourly limit', () => {
    const counted = (p: string) => callers.some((u) => triesCounted(p, u.uid));
    expect(changedMeanwhile.filter((p) => !counted(p))).toEqual([]);
    expect(changedMeanwhile.length).toBeGreaterThan(0);
  });
});
