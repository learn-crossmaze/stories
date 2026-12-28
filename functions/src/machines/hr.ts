import { StateMachine } from '../core/stateMachine.js';

export const LEAVE_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];

/** A staff member's leave request (hr/leave.ts; docs/HRMS.md). */
export const leaveRequestMachine = new StateMachine<LeaveRequestStatus>({
  name: 'leaveRequest',
  title: 'leave request',
  collection: 'orgs/{orgId}/leaveRequests',
  summary:
    "A staff member's leave, asked for by them or recorded for them. Leave recorded for someone by a person who may approve it is approved " +
    'in the same step. Approved days are marked on the attendance; a finalized month must be reopened before they change.',
  states: { PENDING: 'waiting for a decision', APPROVED: 'approved', REJECTED: 'rejected', CANCELLED: 'cancelled' },
  initial: ['PENDING', 'APPROVED'],
  transitions: [
    {
      from: 'PENDING',
      to: 'APPROVED',
      note: "Approved by a leave approver for the person's branch (never their own): the days are marked on the attendance and become used.",
      permission: 'leave.approve',
      action: 'leave.approve',
    },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected, with the reason; the days waiting go back to the balance.', permission: 'leave.approve', action: 'leave.reject' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Withdrawn by the person, or cancelled by HR with a reason.', permission: 'leave.adjust', by: ['employee'], action: 'leave.cancel' },
    {
      from: 'APPROVED',
      to: 'CANCELLED',
      note: 'Cancelled by the person before it starts, or by HR with a reason: the days go back and the attendance is worked out again.',
      permission: 'leave.adjust',
      by: ['employee'],
      action: 'leave.cancel',
    },
  ],
});

export const SHORT_LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type ShortLeaveStatus = (typeof SHORT_LEAVE_STATUSES)[number];

/** Permission to be away a few hours of one day (hr/shortLeave.ts; docs/HRMS.md §9; docs/DECISIONS.md D62). */
export const shortLeaveMachine = new StateMachine<ShortLeaveStatus>({
  name: 'shortLeave',
  title: 'short leave',
  collection: 'orgs/{orgId}/shortLeaves',
  summary:
    "A staff member's short leave: up to the hours their leave policy allows, as many times a month as it allows, asked for and approved like " +
    'leave. Approved, its hours count as worked that day and the day is not marked late or as leaving early. A finalized month must be reopened ' +
    'before it changes.',
  states: { PENDING: 'waiting for a decision', APPROVED: 'approved', REJECTED: 'rejected', CANCELLED: 'cancelled' },
  initial: ['PENDING'],
  transitions: [
    { from: 'PENDING', to: 'APPROVED', note: "Approved by a leave approver for the person's branch (never their own): marked on the day.", permission: 'leave.approve', action: 'leave.shortApprove' },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'leave.approve', action: 'leave.shortReject' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Withdrawn by the person, or cancelled by HR with a reason.', permission: 'leave.adjust', by: ['employee'], action: 'leave.shortCancel' },
    {
      from: 'APPROVED',
      to: 'CANCELLED',
      note: 'Cancelled by the person before the day, or by HR with a reason: the day is worked out again without it.',
      permission: 'leave.adjust',
      by: ['employee'],
      action: 'leave.shortCancel',
    },
  ],
});

export const COMP_OFF_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const;
export type CompOffStatus = (typeof COMP_OFF_STATUSES)[number];

/** A comp-off day earned by working on a weekly off or holiday (hr/compOff.ts; docs/HRMS.md §9; docs/DECISIONS.md D63). */
export const compOffMachine = new StateMachine<CompOffStatus>({
  name: 'compOff',
  title: 'comp-off',
  collection: 'orgs/{orgId}/compOffs',
  summary:
    'A day (or half day) worked on a weekly off or holiday, from the attendance, asked to be given back as a comp-off. Approved, it is credited ' +
    "to the person's Comp-off balance and expires after the days their leave policy allows (at the latest at the end of the year); what is " +
    'left of it then lapses. One per person and day.',
  states: { PENDING: 'waiting for a decision', APPROVED: 'credited', REJECTED: 'rejected', CANCELLED: 'withdrawn', EXPIRED: 'expired' },
  initial: ['PENDING'],
  transitions: [
    {
      from: 'PENDING',
      to: 'APPROVED',
      note: "Approved by a leave approver for the person's branch (never their own): the days are credited.",
      permission: 'leave.approve',
      action: 'leave.compOffApprove',
    },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'leave.approve', action: 'leave.compOffReject' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Withdrawn by the person.', by: ['employee'], action: 'leave.compOffCancel' },
    { from: 'REJECTED', to: 'PENDING', note: 'Asked for again for the same day.', permission: 'leave.approve', by: ['employee'], action: 'leave.compOffRequest' },
    { from: 'CANCELLED', to: 'PENDING', note: 'Asked for again for the same day.', permission: 'leave.approve', by: ['employee'], action: 'leave.compOffRequest' },
    { from: 'APPROVED', to: 'EXPIRED', note: 'Its expiry date passed (daily job): what is left of it lapses from the balance.', by: ['system'], action: 'leave.compOffExpire' },
  ],
});

export const CORRECTION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type CorrectionStatus = (typeof CORRECTION_STATUSES)[number];

/** A staff member's request to correct a day of their attendance (hr/attendance.ts). */
export const correctionMachine = new StateMachine<CorrectionStatus>({
  name: 'attendanceCorrection',
  title: 'attendance correction',
  collection: 'orgs/{orgId}/attendanceCorrections',
  summary:
    'A staff member asks for the times of one of their days to be corrected. There is one per person and day: asking again for a day ' +
    'already decided starts it over. A finalized month must be reopened first.',
  states: { PENDING: 'waiting for a decision', APPROVED: 'approved', REJECTED: 'rejected' },
  initial: ['PENDING'],
  transitions: [
    {
      from: 'PENDING',
      to: 'APPROVED',
      note: "Approved (never one's own): the day's times change, with the audit.",
      permission: 'corrections.approve',
      action: 'attendance.approveCorrection',
    },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'corrections.approve', action: 'attendance.rejectCorrection' },
    { from: 'APPROVED', to: 'PENDING', note: 'The person asks again for the same day.', by: ['employee'], action: 'attendance.requestCorrection' },
    { from: 'REJECTED', to: 'PENDING', note: 'The person asks again for the same day.', by: ['employee'], action: 'attendance.requestCorrection' },
  ],
});

export const CALENDAR_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type CalendarRequestStatus = (typeof CALENDAR_REQUEST_STATUSES)[number];

/** A change to one branch's calendar on one date: a holiday, a working day or a half day (hr/calendar.ts; docs/DECISIONS.md D61). */
export const calendarRequestMachine = new StateMachine<CalendarRequestStatus>({
  name: 'calendarRequest',
  title: 'branch calendar request',
  collection: 'orgs/{orgId}/calendarRequests',
  summary:
    'A branch manager asks for a holiday, an extra working day or a half day at their branch on one date, with the reason; HR decides. ' +
    "Approved, it is the branch's calendar entry for that date, which attendance and leave go by. Nothing changes a finalized month: asking, " +
    'deciding and undoing are refused there. One open request per branch and date.',
  states: { PENDING: 'waiting for HR', APPROVED: "in the branch's calendar", REJECTED: 'rejected', CANCELLED: 'withdrawn' },
  initial: ['PENDING'],
  transitions: [
    { from: 'PENDING', to: 'APPROVED', note: "Approved by HR (never by whoever asked): it lands in the branch's calendar.", permission: 'hr.config', action: 'holiday.approve' },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'hr.config', action: 'holiday.reject' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Withdrawn by whoever asked, or by HR with a reason.', permission: ['attendance.manage', 'hr.config'], action: 'holiday.cancelRequest' },
    { from: 'APPROVED', to: 'CANCELLED', note: "Undone by HR with a reason: it leaves the branch's calendar.", permission: 'hr.config', action: 'holiday.cancelRequest' },
  ],
});

export const ATTENDANCE_EXCEPTION_STATUSES = ['OPEN', 'REVIEWED'] as const;
export type AttendanceExceptionStatus = (typeof ATTENDANCE_EXCEPTION_STATUSES)[number];

/** A manager's change to someone's attendance made beyond the limits on hand-made changes (hr/attendanceLimits.ts). */
export const attendanceExceptionMachine = new StateMachine<AttendanceExceptionStatus>({
  name: 'attendanceException',
  title: 'attendance exception',
  collection: 'orgs/{orgId}/attendanceExceptions',
  summary:
    "A manager changed a day of someone's attendance by hand beyond the limits the organization or branch set (more changes in a month " +
    'than allowed, or a day further back than allowed), saying why. The change itself is made at once; the exception waits on the ' +
    'Exceptions list until HR has looked at it.',
  states: { OPEN: 'waiting for HR to look at it', REVIEWED: 'looked at by HR' },
  initial: ['OPEN'],
  transitions: [
    {
      from: 'OPEN',
      to: 'REVIEWED',
      note: 'HR (those who finalize months) marks it looked at, with a note if they want; never one they made themselves.',
      permission: 'attendance.finalize',
      action: 'attendance.exceptionReviewed',
    },
  ],
});

export const KIOSK_STATUSES = ['WAITING', 'ACTIVE', 'REVOKED', 'DELETED'] as const;
export type KioskStatus = (typeof KIOSK_STATUSES)[number];

/** A tablet at a branch's door where staff check in and out (hr/kiosk.ts, hr/kioskPair.ts; docs/HRMS.md §8). */
export const kioskMachine = new StateMachine<KioskStatus>({
  name: 'kiosk',
  title: 'check-in kiosk',
  collection: 'orgs/{orgId}/kiosks',
  summary:
    'A tablet at the branch door where staff check in and out. A manager adds it from any computer and it waits to be paired: the tablet ' +
    'opens a pairing link that works once, for 30 minutes, and keeps its own key. Its key works while it is active; switching it off or ' +
    'pairing it again stops that key at once. A kiosk not in use may be deleted: it leaves the list, its check-ins stay.',
  states: { WAITING: 'waiting to be paired', ACTIVE: 'in use', REVOKED: 'switched off', DELETED: 'deleted' },
  // ACTIVE: kiosks made before pairing links (2026-12-22), set up signed in on the tablet itself.
  initial: ['WAITING'],
  transitions: [
    { from: 'WAITING', to: 'ACTIVE', note: 'The tablet opened its pairing link in time: it keeps its own key from now on.', by: ['system'], action: 'kiosk.pair' },
    { from: 'ACTIVE', to: 'WAITING', note: 'Paired again (a new or reset tablet): its old key stops at once and a new link is made.', permission: 'kiosks.manage', action: 'kiosk.pairAgain' },
    { from: 'REVOKED', to: 'WAITING', note: 'Switched on again with a new pairing link.', permission: 'kiosks.manage', action: 'kiosk.pairAgain' },
    { from: 'ACTIVE', to: 'REVOKED', note: 'Switched off, with the reason (lost, broken, replaced): its key stops working at once.', permission: 'kiosks.manage', action: 'kiosk.revoke' },
    { from: 'WAITING', to: 'REVOKED', note: 'Switched off before it was paired: its link stops working.', permission: 'kiosks.manage', action: 'kiosk.revoke' },
    { from: 'WAITING', to: 'DELETED', note: 'Deleted with a reason (a set-up never used): it leaves the list.', permission: 'kiosks.manage', action: 'kiosk.delete' },
    { from: 'REVOKED', to: 'DELETED', note: 'Deleted with a reason (an old kiosk): it leaves the list, its check-ins stay in attendance.', permission: 'kiosks.manage', action: 'kiosk.delete' },
  ],
});

export const ID_CARD_STATUSES = ['ISSUED', 'REPLACED', 'CANCELLED'] as const;
export type IdCardStatus = (typeof ID_CARD_STATUSES)[number];

/**
 * A staff ID card (hr/idCards.ts; docs/HRMS.md §17): numbered when it is issued, and the code on its QR works at the
 * branch's kiosks and scanner phones while it is issued. Replacing it (lost, damaged, details changed) or cancelling it
 * (the person left, it was lost) stops that code at once.
 */
export const idCardMachine = new StateMachine<IdCardStatus>({
  name: 'idCard',
  title: 'staff ID card',
  collection: 'orgs/{orgId}/idCards',
  summary:
    "A staff ID card with its own number, the person's first or a later one (issue 2, 3…). The code on its QR works at the kiosk " +
    'while the card is issued. A new card for the same person replaces it; a card can also be cancelled, with the reason. Either ' +
    'way the old code stops working at once.',
  states: { ISSUED: 'issued', REPLACED: 'replaced by a new card', CANCELLED: 'cancelled' },
  initial: ['ISSUED'],
  transitions: [
    { from: 'ISSUED', to: 'REPLACED', note: 'A new card was issued in its place (lost, damaged, or the details on it changed).', permission: 'idcards.manage', action: 'idCard.replace' },
    { from: 'ISSUED', to: 'CANCELLED', note: 'Cancelled with the reason (the person left, the card was lost and no new one is wanted).', permission: 'idcards.manage', action: 'idCard.cancel' },
  ],
});

export const JOINING_LINK_STATUSES = ['SENT', 'OPENED', 'SUBMITTED', 'ACCEPTED', 'RETURNED', 'REVOKED', 'EXPIRED'] as const;
export type JoiningLinkStatus = (typeof JOINING_LINK_STATUSES)[number];

/**
 * A joining link (hr/joining.ts; docs/HRMS.md §18; docs/DECISIONS.md D144): HR sends it to someone who has no StoryMaze
 * sign-in (a rider, a helper, a cleaner), who opens it without signing in and fills in their own details and documents.
 * Nothing goes onto their employee record until HR accepts what they sent.
 */
export const joiningLinkMachine = new StateMachine<JoiningLinkStatus>({
  name: 'joiningLink',
  title: 'joining link',
  collection: 'orgs/{orgId}/joiningLinks',
  summary:
    'A link HR sends by email or WhatsApp (or copies) so a new joiner fills in their own personal details, emergency contact, ID and bank ' +
    'details and uploads a photo and documents, without signing in. It works for the days set in Master Control (7 as standard) until ' +
    'the form is sent; HR can stop it. What the person sent waits for HR, who accepts it (the details go onto the employee record and the ' +
    'documents wait for verification) or sends it back with a note. One link per person at a time: a new one stops the one before.',
  states: {
    SENT: 'sent, not opened yet',
    OPENED: 'opened by the person',
    SUBMITTED: 'sent back by the person, waiting for HR',
    ACCEPTED: 'accepted by HR: the details are on the employee record',
    RETURNED: 'sent back by HR with a note (nothing was applied)',
    REVOKED: 'stopped by HR, or replaced by a new link',
    EXPIRED: 'not used in time',
  },
  initial: ['SENT'],
  transitions: [
    { from: 'SENT', to: 'OPENED', note: 'The person opens the link for the first time.', by: ['system'] },
    { from: 'SENT', to: 'SUBMITTED', note: 'The person sends the form (opening and sending at once).', by: ['system'], action: 'employee.joining.submit' },
    { from: 'OPENED', to: 'SUBMITTED', note: 'The person sends the form; the link is used up.', by: ['system'], action: 'employee.joining.submit' },
    { from: 'SUBMITTED', to: 'ACCEPTED', note: 'HR accepts what was sent: it goes onto the employee record in the same step.', permission: 'employees.privateData', action: 'employee.joining.accept' },
    {
      from: 'SUBMITTED',
      to: 'RETURNED',
      note: 'HR sends it back with a note; nothing is applied and the files are deleted. HR can send a new link.',
      permission: 'employees.privateData',
      action: 'employee.joining.return',
    },
    { from: 'SENT', to: 'REVOKED', note: 'HR stops the link, or sends a new one.', permission: 'employees.privateData', action: 'employee.joining.revoke' },
    { from: 'OPENED', to: 'REVOKED', note: 'HR stops the link, or sends a new one.', permission: 'employees.privateData', action: 'employee.joining.revoke' },
    { from: 'SENT', to: 'EXPIRED', note: 'Its days passed before the form was sent (recorded the next time it is opened or listed).', by: ['system'] },
    { from: 'OPENED', to: 'EXPIRED', note: 'Its days passed before the form was sent (recorded the next time it is opened or listed).', by: ['system'] },
  ],
});

export const PAYROLL_RUN_STATUSES = ['PREPARING', 'DRAFT', 'SUBMITTED', 'APPROVED'] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

/** A month's payroll for one branch, or for head office (hr/payroll.ts). */
export const payrollRunMachine = new StateMachine<PayrollRunStatus>({
  name: 'payrollRun',
  title: 'payroll run',
  collection: 'orgs/{orgId}/payrollRuns',
  summary:
    "A month's payroll for one branch (or head office), worked out from finalized attendance. Once submitted or approved, nothing it is " + 'worked out from may change; an approved run is final.',
  states: { PREPARING: 'being prepared', DRAFT: 'a draft', SUBMITTED: 'waiting for approval', APPROVED: 'approved' },
  initial: ['PREPARING'],
  transitions: [
    {
      from: 'PREPARING',
      to: 'DRAFT',
      note: 'Prepared; or, if preparing failed, back to its last figures marked out of date (a run that had none goes away).',
      permission: 'payroll.run',
      action: 'payroll.prepare',
    },
    { from: 'PREPARING', to: 'PREPARING', note: 'A preparation stalled for 15 minutes is taken over by a new one.', permission: 'payroll.run' },
    { from: 'DRAFT', to: 'PREPARING', note: 'Prepared again (after something it uses changed, or to fix the problems listed).', permission: 'payroll.run' },
    { from: 'DRAFT', to: 'SUBMITTED', note: 'Sent for approval: up to date and with no problems listed.', permission: 'payroll.run', action: 'payroll.submit' },
    {
      from: 'SUBMITTED',
      to: 'APPROVED',
      note: 'Approved by someone who neither prepared nor submitted it, nor changed the pay data it uses: the payslips are published.',
      permission: 'payroll.approve',
      action: 'payroll.approve',
    },
    { from: 'SUBMITTED', to: 'DRAFT', note: 'Sent back, with what needs to change.', permission: 'payroll.approve', action: 'payroll.reject' },
  ],
});

export const EMPLOYEE_STATUSES = ['DRAFT', 'ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING', 'OFFBOARDED'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

/** The named steps of `employees-transition` and where each takes the employee. */
export const EMPLOYEE_MOVES = {
  START_ONBOARDING: 'ONBOARDING',
  ACTIVATE: 'ACTIVE',
  RESIGN: 'NOTICE_PERIOD',
  WITHDRAW_RESIGNATION: 'ACTIVE',
  START_OFFBOARDING: 'OFFBOARDING',
  COMPLETE_OFFBOARDING: 'OFFBOARDED',
  REHIRE: 'ONBOARDING',
} as const satisfies Record<string, EmployeeStatus>;
export type EmployeeMove = keyof typeof EMPLOYEE_MOVES;

/** The audit action of a named step, which also tells the step apart where two reach the same status. */
export const moveAction = (move: EmployeeMove) => `employee.${move.toLowerCase()}`;

/** An employee's lifecycle (hr/employees.ts; docs/HRMS.md §2). */
export const employeeMachine = new StateMachine<EmployeeStatus>({
  name: 'employee',
  title: 'employee',
  collection: 'orgs/{orgId}/employees',
  summary:
    "An employee's lifecycle. HR adds a draft record; a record made when roles are granted to someone without one, or by the backfill of " +
    'existing staff, starts active. Nobody changes their own status (Super Admin excepted); each step writes a STATUS history entry.',
  states: {
    DRAFT: 'a draft record',
    ONBOARDING: 'onboarding',
    ACTIVE: 'active',
    NOTICE_PERIOD: 'serving notice',
    OFFBOARDING: 'offboarding',
    OFFBOARDED: 'offboarded',
  },
  initial: ['DRAFT', 'ACTIVE'],
  transitions: [
    {
      from: 'DRAFT',
      to: 'ONBOARDING',
      note: "Onboarding starts, with a copy of the organization's checklist (also when Hiring marks the candidate as joined).",
      permission: 'employees.lifecycle',
      action: [moveAction('START_ONBOARDING'), 'hiring.joined'],
    },
    {
      from: 'ONBOARDING',
      to: 'ACTIVE',
      note: 'Marked as joined: every required onboarding item ticked, and a joining date.',
      permission: 'employees.lifecycle',
      action: moveAction('ACTIVATE'),
    },
    {
      from: 'ACTIVE',
      to: 'NOTICE_PERIOD',
      note: 'Resigned: the last working day and a reason, entered by HR or agreed when HR accepts the resignation the person handed in (D65).',
      permission: 'employees.lifecycle',
      action: [moveAction('RESIGN'), 'resignation.accept'],
    },
    { from: 'NOTICE_PERIOD', to: 'ACTIVE', note: 'The resignation is withdrawn.', permission: 'employees.lifecycle', action: moveAction('WITHDRAW_RESIGNATION') },
    {
      from: 'ACTIVE',
      to: 'OFFBOARDING',
      note: 'Offboarding starts without notice (a termination): an exit date and a reason; the offboarding checklist starts.',
      permission: 'employees.lifecycle',
      action: moveAction('START_OFFBOARDING'),
    },
    {
      from: 'NOTICE_PERIOD',
      to: 'OFFBOARDING',
      note: 'Offboarding starts (the exit date defaults to the end of the notice period); the offboarding checklist starts. StoryMaze starts it the day after the last working day of an accepted resignation.',
      permission: 'employees.lifecycle',
      by: ['system'],
      action: [moveAction('START_OFFBOARDING'), 'resignation.complete'],
    },
    {
      from: 'OFFBOARDING',
      to: 'OFFBOARDED',
      note: "Every required offboarding item ticked: the person's roles in the organization are revoked in the same step.",
      permission: 'employees.lifecycle',
      action: moveAction('COMPLETE_OFFBOARDING'),
    },
    { from: 'OFFBOARDED', to: 'ONBOARDING', note: 'Rehired: onboarding starts again.', permission: 'employees.lifecycle', action: moveAction('REHIRE') },
  ],
});

export const ATTENDANCE_MONTH_STATUSES = ['FINALIZING', 'FINALIZED', 'REOPENED'] as const;
export type AttendanceMonthStatus = (typeof ATTENDANCE_MONTH_STATUSES)[number];

/** A month of a branch's attendance, once someone finalizes it (its lock, hr/attendance.ts; docs/HRMS.md). */
export const attendanceMonthMachine = new StateMachine<AttendanceMonthStatus>({
  name: 'attendanceMonth',
  title: 'attendance month',
  collection: 'orgs/{orgId}/attendanceLocks',
  summary:
    "A month of a branch's attendance. A month with no lock is open: punches, corrections and leave change it freely. Finalizing closes it " +
    'first (FINALIZING, so nothing changes while every day is worked out), then marks it finalized for payroll; a run that fails puts the ' +
    'lock back as it was (an open month loses the lock). A finalized month is reopened to correct it, and finalized again.',
  states: { FINALIZING: 'being finalized', FINALIZED: 'finalized', REOPENED: 'reopened for corrections' },
  initial: ['FINALIZING'],
  transitions: [
    { from: 'FINALIZING', to: 'FINALIZED', note: 'Every day and summary was worked out: payroll can be prepared from it.', permission: 'attendance.finalize', action: 'attendance.finalize' },
    {
      from: 'FINALIZING',
      to: 'FINALIZING',
      note: 'Another run takes over one that stalled for 15 minutes (it keeps what the stalled run would have gone back to).',
      permission: 'attendance.finalize',
    },
    { from: 'FINALIZING', to: 'REOPENED', note: 'Finalizing a reopened month failed: it is put back as it was.', permission: 'attendance.finalize' },
    {
      from: 'FINALIZED',
      to: 'REOPENED',
      note: 'Reopened with a reason, unless its payroll is submitted or approved: summaries and a draft payroll are marked out of date.',
      permission: 'attendance.finalize',
      action: 'attendance.reopen',
    },
    { from: 'REOPENED', to: 'FINALIZING', note: 'Finalized again (nothing may be waiting for a decision).', permission: 'attendance.finalize' },
  ],
});

export const HR_DOCUMENT_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'SUPERSEDED', 'REMOVED'] as const;
export type HrDocumentStatus = (typeof HR_DOCUMENT_STATUSES)[number];

/** A document on an employee's file (hr/documents.ts, offers.ts; docs/HRMS.md §7). */
export const hrDocumentMachine = new StateMachine<HrDocumentStatus>({
  name: 'employeeDocument',
  title: 'employee document',
  collection: 'orgs/{orgId}/employees/{employeeId}/documents',
  summary:
    "A document on an employee's file: an ID, a certificate, or a letter StoryMaze issued. One uploaded by a verifier for someone else, or a " +
    'letter issued, starts verified; one the employee uploads (or HR staff upload about themselves) waits for another person to verify it. ' +
    'Documents are never deleted: one that leaves the file is kept as removed. The one exception is an employee added by mistake that a ' +
    'Super Admin deletes (D36): their documents and files go with them.',
  states: {
    PENDING: 'waiting to be verified',
    VERIFIED: 'verified',
    REJECTED: 'not accepted',
    EXPIRED: 'expired',
    SUPERSEDED: 'replaced by a newer copy',
    REMOVED: 'removed from the file',
  },
  initial: ['PENDING', 'VERIFIED'],
  transitions: [
    {
      from: 'PENDING',
      to: 'VERIFIED',
      note: 'Verified by someone other than who uploaded it; a matching onboarding step is ticked.',
      permission: 'documents.verify',
      action: 'employee.document.verify',
    },
    { from: 'PENDING', to: 'REJECTED', note: 'Not accepted, with the reason; the employee uploads it again as a new document.', permission: 'documents.verify', action: 'employee.document.reject' },
    {
      from: 'VERIFIED',
      to: 'EXPIRED',
      note: 'Its expiry date passed (daily job).',
      by: ['system'],
      action: 'employee.document.expire',
    },
    {
      from: 'VERIFIED',
      to: 'SUPERSEDED',
      note: 'A newer copy of the same type was verified, or a newer letter of the same kind was issued.',
      permission: ['documents.verify', 'offers.release', 'letters.issue'],
      action: ['employee.document.upload', 'employee.document.verify', 'employee.offer.release', 'employee.letter.issue'],
    },
    {
      from: 'EXPIRED',
      to: 'SUPERSEDED',
      note: 'A newer copy of the same type was verified.',
      permission: 'documents.verify',
      action: ['employee.document.upload', 'employee.document.verify'],
    },
    {
      from: 'PENDING',
      to: 'REMOVED',
      note: 'Removed with a reason, by HR or by the employee who uploaded it.',
      permission: ['documents.verify', 'employees.edit'],
      by: ['employee'],
      action: 'employee.document.remove',
    },
    {
      from: 'REJECTED',
      to: 'REMOVED',
      note: 'Removed with a reason, by HR or by the employee who uploaded it.',
      permission: ['documents.verify', 'employees.edit'],
      by: ['employee'],
      action: 'employee.document.remove',
    },
    {
      from: 'VERIFIED',
      to: 'REMOVED',
      note: 'Removed by HR with a reason, or the letter it holds was withdrawn.',
      permission: ['documents.verify', 'employees.edit', 'offers.release', 'letters.issue'],
      action: ['employee.document.remove', 'employee.offer.withdraw', 'employee.letter.withdraw'],
    },
    { from: 'EXPIRED', to: 'REMOVED', note: 'Removed by HR with a reason.', permission: ['documents.verify', 'employees.edit'], action: 'employee.document.remove' },
    {
      from: 'SUPERSEDED',
      to: 'REMOVED',
      note: 'Removed by HR with a reason, or the letter it holds was withdrawn.',
      permission: ['documents.verify', 'employees.edit', 'offers.release', 'letters.issue'],
      action: ['employee.document.remove', 'employee.offer.withdraw', 'employee.letter.withdraw'],
    },
  ],
});

export const LETTER_STATUSES = ['RELEASED', 'SUPERSEDED', 'WITHDRAWN'] as const;
export type LetterStatus = (typeof LETTER_STATUSES)[number];

/** An offer, appointment or custom letter issued to an employee (hr/offers.ts; docs/HRMS.md). */
export const letterMachine = new StateMachine<LetterStatus>({
  name: 'letter',
  title: 'letter',
  collection: 'orgs/{orgId}/offerLetters',
  summary: 'An offer, appointment or custom letter issued to an employee, numbered and filed as a verified document on their file. Never by the ' + 'person it is for.',
  states: { RELEASED: 'released to the employee', SUPERSEDED: 'replaced by a newer letter', WITHDRAWN: 'withdrawn' },
  initial: ['RELEASED'],
  transitions: [
    {
      from: 'RELEASED',
      to: 'SUPERSEDED',
      note: 'A newer letter of the same kind (and template, for a custom letter) was issued; its document is replaced too.',
      permission: ['offers.release', 'letters.issue'],
      action: ['employee.offer.release', 'employee.letter.issue'],
    },
    {
      from: 'RELEASED',
      to: 'WITHDRAWN',
      note: "Withdrawn with a reason: its document leaves the employee's file.",
      permission: ['offers.release', 'letters.issue'],
      action: ['employee.offer.withdraw', 'employee.letter.withdraw'],
    },
  ],
});

export const OFFER_ACCEPTANCE_STATUSES = ['WAITING', 'ACCEPTED', 'DECLINED'] as const;
export type OfferAcceptanceStatus = (typeof OFFER_ACCEPTANCE_STATUSES)[number];

/** The answer to an offer letter, given online (hr/offerAnswers.ts; docs/HRMS.md §12; docs/DECISIONS.md D41). */
export const offerAcceptanceMachine = new StateMachine<OfferAcceptanceStatus>({
  name: 'offerAcceptance',
  title: 'offer acceptance',
  collection: 'orgs/{orgId}/offerLetters',
  field: 'acceptance.status',
  summary:
    'Whether the person an offer letter is for has accepted it. It waits from the release; the person answers once, signed in (the letter ' +
    'is theirs) or through the joining link, while the letter is released and on or before the date to accept by. Who answered, when, and ' +
    'from which address and browser are kept with the answer, and HR is told. An offer released before answers were taken online has no ' +
    'answer here and is not answered online.',
  states: { WAITING: 'waiting for an answer', ACCEPTED: 'accepted', DECLINED: 'declined, with a reason' },
  initial: ['WAITING'],
  transitions: [
    { from: 'WAITING', to: 'ACCEPTED', note: 'The person presses I accept: while joining, the checklist item "Offer letter signed" is ticked.', by: ['employee'], action: 'employee.offer.accept' },
    { from: 'WAITING', to: 'DECLINED', note: 'The person declines, with a reason.', by: ['employee'], action: 'employee.offer.decline' },
  ],
});

export const RESIGNATION_STATUSES = ['SUBMITTED', 'ACCEPTED', 'REFUSED', 'WITHDRAWN', 'COMPLETED'] as const;
export type ResignationStatus = (typeof RESIGNATION_STATUSES)[number];

/** A resignation handed in from the person's own login (hr/resignations.ts; docs/HRMS.md §16; docs/DECISIONS.md D65). */
export const resignationMachine = new StateMachine<ResignationStatus>({
  name: 'resignation',
  title: 'resignation',
  collection: 'orgs/{orgId}/resignations',
  summary:
    "An employee's resignation, handed in by them with the last working day they propose (the notice period of their job title decides the " +
    'earliest one they are held to). HR agrees the last working day, or a shorter one with the reason, and the person serves their notice; the ' +
    'day after the last working day StoryMaze starts their offboarding, and HR completes it as before. One open resignation per person.',
  states: {
    SUBMITTED: 'handed in, waiting for HR',
    ACCEPTED: 'accepted: serving notice',
    REFUSED: 'not accepted by HR, with the reason the person sees',
    WITHDRAWN: 'withdrawn',
    COMPLETED: 'completed: the last working day has passed',
  },
  initial: ['SUBMITTED'],
  transitions: [
    {
      from: 'SUBMITTED',
      to: 'REFUSED',
      note: "Not accepted by HR at the person's branch (never their own), with the reason, which the person sees; they stay at work and may hand in another later (2026-12-24, D145).",
      permission: 'employees.lifecycle',
      action: 'resignation.refuse',
    },
    {
      from: 'ACCEPTED',
      to: 'ACCEPTED',
      note: 'HR changes the agreed last working day, earlier (an early release) or later, with the reason; the notice period follows and the person is told (2026-12-24, D145).',
      permission: 'employees.lifecycle',
      action: 'resignation.change',
    },
    {
      from: 'SUBMITTED',
      to: 'ACCEPTED',
      note: "Accepted by HR at the person's branch (never their own), with the last working day agreed; a different day than proposed needs the reason. The person starts serving notice.",
      permission: 'employees.lifecycle',
      action: 'resignation.accept',
    },
    { from: 'SUBMITTED', to: 'WITHDRAWN', note: 'Withdrawn by the person before HR accepts it.', by: ['employee'], action: 'resignation.withdraw' },
    {
      from: 'ACCEPTED',
      to: 'WITHDRAWN',
      note: 'HR lets the person stay: the notice period ends and they are active again (Withdraw resignation on the employee).',
      permission: 'employees.lifecycle',
      action: moveAction('WITHDRAW_RESIGNATION'),
    },
    {
      from: 'ACCEPTED',
      to: 'COMPLETED',
      note: 'The last working day passed (hourly job), or HR started the offboarding: the person is offboarding.',
      permission: 'employees.lifecycle',
      by: ['system'],
      action: ['resignation.complete', moveAction('START_OFFBOARDING')],
    },
  ],
});
