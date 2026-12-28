import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Employee } from '../data/hr';
import { ht } from '../strings/hr';

// The profile's "Identity, bank & pay" tab (docs/HRMS.md §1, D143): numbers masked until "Show the values", which asks
// the server (an audited query) and is never read from Firestore.
type Sent = { action: string; orgId?: string; employeeId?: string };
const calls: Sent[] = [];
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    return {
      data: data.action === 'employees-revealIds' ? { pan: 'ABCDE1234F', uan: '100200300400', esiNumber: '1234567890', aadhaar: '234123412346', accountNumber: null } : {},
    };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', type: 'CORPORATE', name: 'Corp' }, branches: [], branchName: (id: string) => `Branch ${id}`, modules: { states: {}, branches: {} } }),
}));

const record = {
  id: 'e1',
  orgId: 'o1',
  code: 'EMP-1',
  uid: 'u1',
  email: 'asha@example.test',
  fullName: 'Asha Rao',
  branchId: 'b1',
  status: 'ACTIVE',
  employmentType: 'FULL_TIME',
  joiningDate: '2024-06-01',
} as Employee;
vi.mock('../data/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hr')>()),
  getEmployee: async () => record,
  getPrivateProfile: async () => ({ panLast4: '234F', uanLast4: '0400', esiLast4: '7890', aadhaarLast4: '2346' }),
  listHistory: async () => [],
}));

const { resetBackendState } = await import('../data/api');
const { EmployeeProfilePage } = await import('../admin/people/EmployeeProfile');

beforeEach(() => {
  calls.length = 0;
  resetBackendState();
});

const open = (tab: string) =>
  render(
    <MemoryRouter initialEntries={[`/people/e1?tab=${tab}`]}>
      <Routes>
        <Route path="/people/:employeeId" element={<EmployeeProfilePage />} />
      </Routes>
    </MemoryRouter>,
  );

describe('employee profile → Identity, bank & pay', () => {
  it('shows the numbers masked, and the full values only when asked, from the server, each time', async () => {
    const user = userEvent.setup();
    open('identity');
    expect(await screen.findByText(ht.masked('234F'))).toBeInTheDocument();
    expect(screen.getByText(ht.masked('2346'))).toBeInTheDocument();
    expect(screen.queryByText('ABCDE1234F')).not.toBeInTheDocument();
    expect(calls.some((c) => c.action === 'employees-revealIds')).toBe(false);

    await user.click(screen.getByRole('button', { name: ht.showValues }));
    expect(await screen.findByText('ABCDE1234F')).toBeInTheDocument();
    expect(screen.getByText('100200300400')).toBeInTheDocument();
    expect(calls.filter((c) => c.action === 'employees-revealIds')).toEqual([expect.objectContaining({ orgId: 'o1', employeeId: 'e1' })]);

    // Hidden again, and shown again only by asking again (each look is in the audit log).
    await user.click(screen.getByRole('button', { name: ht.hideValues }));
    expect(screen.queryByText('ABCDE1234F')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: ht.showValues }));
    expect(await screen.findByText('ABCDE1234F')).toBeInTheDocument();
    expect(calls.filter((c) => c.action === 'employees-revealIds')).toHaveLength(2);
  });

  it('opens an old link to the bank tab on Identity, bank & pay', async () => {
    open('bank');
    expect(await screen.findByRole('tab', { name: ht.tabIdentity, selected: true })).toBeInTheDocument();
  });
});
