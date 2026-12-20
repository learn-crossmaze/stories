import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PayrollRun, Payslip } from '../data/payroll';
import { REASONS } from '../generated/errors';
import { rc } from '../strings/records';

// Payroll → Download all payslips (docs/HRMS.md, Payroll): one file of every payslip of an approved month, asked of
// the server (which checks who may and keeps it in the audit log) and saved under the name it gives.
type Sent = Record<string, unknown> & { action: string };

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  run: null as unknown,
  refuse: null as unknown,
  saved: [] as { fileName: string; url: string }[],
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'payslips-downloadAll') {
      if (world.refuse) throw world.refuse;
      return { data: { fileName: `payslips-b1-${data.month as string}.pdf`, contentType: 'application/pdf', count: 2, content: btoa('%PDF-1.4 two payslips') } };
    }
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1' }, branch: { id: 'b1', name: 'Central' }, myBranches: [{ id: 'b1', name: 'Central' }] }) }));
vi.mock('../data/attendance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/attendance')>()),
  monthLock: async () => ({ status: 'FINALIZED' }),
}));
vi.mock('../data/payroll', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/payroll')>()),
  getRun: async () => world.run,
  runPayslips: async () => [slip('e1', 'Asha Rao'), slip('e2', 'Ravi Menon')],
}));
vi.mock('../data/files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/files')>()),
  saveFile: (file: { fileName: string; url: string }) => world.saved.push(file),
}));

const { previousMonth } = await import('../data/attendance');
const { PayrollPage } = await import('../admin/people/Payroll');
const { monthIST } = await import('../shared/dates');

const month = previousMonth(monthIST());
const run = (over: Partial<PayrollRun> = {}) =>
  ({
    id: `${month}_b1`,
    month,
    branchId: 'b1',
    status: 'APPROVED',
    stale: false,
    employees: 2,
    totals: { gross: 60000, deductions: 4000, net: 56000, employerCost: 66000 },
    problems: [],
    problemCount: 0,
    settingsFrom: '2000-01',
    preparedBy: 'someone',
    preparedByEmail: 'hr@stories.test',
    submittedBy: 'someone',
    submittedByEmail: null,
    approvedByEmail: 'fin@stories.test',
    rejectNote: null,
    preparedAt: null,
    ...over,
  }) as PayrollRun;
const slip = (employeeId: string, employeeName: string) =>
  ({
    id: `${employeeId}_${month}`,
    employeeId,
    employeeName,
    employeeUid: null,
    month,
    days: { inMonth: 30, payable: 30 },
    gross: 30000,
    deductions: 2000,
    net: 28000,
    tds: 0,
    missingSalary: false,
  }) as Payslip;

const open = () =>
  render(
    <MemoryRouter>
      <PayrollPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.run = run();
  world.refuse = null;
  world.saved.length = 0;
  URL.createObjectURL = vi.fn(() => 'blob:payslips');
  URL.revokeObjectURL = vi.fn();
});

describe('Download all payslips', () => {
  it('saves every payslip of the approved month in one file, for the place chosen, and says so', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: rc.payslipsAll }));
    await waitFor(() => expect(world.saved).toHaveLength(1));
    expect(calls.filter((c) => c.action === 'payslips-downloadAll')).toEqual([expect.objectContaining({ action: 'payslips-downloadAll', orgId: 'o1', month, branchId: 'b1' })]);
    expect(world.saved[0].fileName).toBe(`payslips-b1-${month}.pdf`);
    expect(await screen.findByText(rc.payslipsAllDone(2, `payslips-b1-${month}.pdf`))).toHaveAttribute('role', 'status');
  });

  it('is there but greyed out, with why, until the month is approved', async () => {
    world.run = run({ status: 'SUBMITTED' });
    open();
    const button = await screen.findByRole('button', { name: rc.payslipsAll });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(rc.payslipsAllNotYet);
  });

  it("shows the server's refusal in plain words", async () => {
    const user = userEvent.setup();
    world.refuse = new FirebaseError('functions/failed-precondition', REASONS.DOWNLOAD_TOO_LARGE.message, { reason: 'DOWNLOAD_TOO_LARGE' });
    open();
    await user.click(await screen.findByRole('button', { name: rc.payslipsAll }));
    expect(await screen.findByText(REASONS.DOWNLOAD_TOO_LARGE.message)).toBeInTheDocument();
    expect(world.saved).toEqual([]);
  });
});
