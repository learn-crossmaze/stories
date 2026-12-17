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

export const PAYROLL_RUN_STATUSES = ['PREPARING', 'DRAFT', 'SUBMITTED', 'APPROVED'] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

/** A month's payroll for one branch, or for head office (hr/payroll.ts). */
export const payrollRunMachine = new StateMachine<PayrollRunStatus>({
  name: 'payrollRun',
  title: 'payroll run',
  collection: 'orgs/{orgId}/payrollRuns',
  summary:
    "A month's payroll for one branch (or head office), worked out from finalized attendance. Once submitted or approved, nothing it is " +
    'worked out from may change; an approved run is final.',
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
    { from: 'DRAFT', to: 'ONBOARDING', note: "Onboarding starts, with a copy of the organization's checklist.", permission: 'employees.lifecycle', action: moveAction('START_ONBOARDING') },
    {
      from: 'ONBOARDING',
      to: 'ACTIVE',
      note: 'Marked as joined: every required onboarding item ticked, and a joining date.',
      permission: 'employees.lifecycle',
      action: moveAction('ACTIVATE'),
    },
    { from: 'ACTIVE', to: 'NOTICE_PERIOD', note: 'Resigned: the last working day and a reason.', permission: 'employees.lifecycle', action: moveAction('RESIGN') },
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
      note: 'Offboarding starts (the exit date defaults to the end of the notice period); the offboarding checklist starts.',
      permission: 'employees.lifecycle',
      action: moveAction('START_OFFBOARDING'),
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
