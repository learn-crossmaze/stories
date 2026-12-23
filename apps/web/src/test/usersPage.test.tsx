import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import type { Employee } from '../data/hr';
import type { Branch, Org, StaffMembership } from '../data/org';
import { ROLES } from '../generated/rbac';
import { t } from '../strings';
import { lt } from '../strings/library';
import { rc } from '../strings/records';
import { ux } from '../strings/users';

// Organisation → Users, its access check, Branches and Organisations (2026-12-22, D96), with the server faked at the
// Cloud Functions boundary and the Firestore reads at the data layer.
type Sent = { action: string } & Record<string, unknown>;
const calls: Sent[] = [];
let answer: (d: Sent) => unknown = () => ({});
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    return { data: data.action === 'roles-list' ? { standard: [], custom: [] } : answer(data) };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
let claims: StoriesClaims = { v: 1, sa: true, o: {} };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims, user: { uid: 'me' } }) }));

const address = (city: string) => ({ line1: '12 MG Road', line2: '', city, state: 'Karnataka', postalCode: '560001' });
const branches = [
  {
    id: 'b1',
    code: 'CEN',
    name: 'Central',
    status: 'ACTIVE',
    type: 'COMPANY_OWNED',
    address: address('Bengaluru'),
    contact: { phone: '+91 80 1234 5678', email: '' },
    operatingHours: [],
    weeklyOffs: [],
    mapUrl: 'https://maps.app.goo.gl/abc',
  },
  {
    id: 'b2',
    code: 'OLD',
    name: 'Old Town',
    status: 'ARCHIVED',
    type: 'COMPANY_OWNED',
    address: address('Mysuru'),
    contact: { phone: '+91 82 1234 5678', email: '' },
    operatingHours: [],
    weeklyOffs: [],
    checkInArea: { lat: 12.3, lng: 76.6, radiusM: 100 },
  },
] as unknown as Branch[];
const orgs = [
  { id: 'o1', name: 'StoryMaze', type: 'CORPORATE', status: 'ACTIVE', createdAt: new Date('2026-01-05T10:00:00Z') },
  { id: 'o2', name: 'Franchise One', type: 'FRANCHISE', status: 'ACTIVE' },
] as unknown as Org[];
const reloadBranches = vi.fn();
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: orgs[0],
    orgs,
    orgsLoading: false,
    orgsError: null,
    reloadOrgs: () => undefined,
    setOrgId: () => undefined,
    branches,
    branchesLoading: false,
    branchesError: null,
    reloadBranches,
    branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id,
  }),
}));

const member = (over: Partial<StaffMembership> = {}): StaffMembership => ({
  uid: 'u1',
  orgId: 'o1',
  email: 'asha@example.test',
  displayName: 'Asha Rao',
  roles: ['LIBRARIAN'],
  branchIds: ['b1'],
  status: 'ACTIVE',
  employeeId: 'EMP-1',
  ...over,
});
let staff: StaffMembership[] = [];
let employees: Employee[] = [];
vi.mock('../data/org', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/org')>()),
  listStaff: async () => staff,
}));
vi.mock('../data/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hr')>()),
  listEmployees: async () => employees,
}));

const { resetBackendState } = await import('../data/api');
const { StaffPage } = await import('../admin/organization/Staff');
const { BranchesPage } = await import('../admin/organization/Branches');
const { OrganizationsPage } = await import('../admin/organization/Organizations');

const show = (page: React.ReactNode) => render(<MemoryRouter>{page}</MemoryRouter>);
const sent = (action: string) => calls.filter((c) => c.action === action);
const row = (text: string) => screen.getByText(text).closest('tr')!;
const more = (user: ReturnType<typeof userEvent.setup>, what: string) => user.click(screen.getByRole('button', { name: rc.moreFor(what) }));

beforeEach(() => {
  calls.length = 0;
  claims = { v: 1, sa: true, o: {} };
  answer = () => ({});
  staff = [
    member(),
    member({ uid: 'u2', email: 'ravi@example.test', displayName: 'Ravi Kumar', status: 'REVOKED', employeeId: 'EMP-2', lastAccess: { roles: ['LIBRARIAN'], customRoles: [], branchIds: ['b1'] } }),
    member({ uid: 'u3', email: 'meera@example.test', displayName: 'Meera Das', employeeId: null }),
  ];
  employees = [
    { id: 'e1', code: 'EMP-1', uid: 'u1', fullName: 'Asha Rao', phone: '+91 98450 12345', branchId: 'b1', status: 'ACTIVE' },
    { id: 'e2', code: 'EMP-2', uid: 'u2', fullName: 'Ravi Kumar', phone: '', branchId: 'b1', status: 'OFFBOARDED' },
    { id: 'e3', code: 'EMP-3', uid: null, fullName: 'Meera Das', phone: '', branchId: 'b1', status: 'ACTIVE' },
  ] as unknown as Employee[];
  reloadBranches.mockClear();
  resetBackendState();
});

describe('Organisation → Users', () => {
  it('lists each sign-in with their mobile, roles and branches and linked employee', async () => {
    show(<StaffPage />);
    expect(screen.getByRole('heading', { level: 1, name: ux.title })).toBeInTheDocument();
    const asha = within(await waitFor(() => row('Asha Rao')));
    await waitFor(() => expect(asha.getByRole('link', { name: ux.openEmployee('EMP-1', 'Asha Rao') })).toHaveAttribute('href', '/admin/people/e1'));
    expect(asha.getByText(ROLES.LIBRARIAN.label)).toBeInTheDocument();
    expect(asha.getByText('Central')).toBeInTheDocument();
    expect(asha.getAllByRole('link', { name: /98450/ }).length).toBeGreaterThan(0);
    expect(within(row('Meera Das')).getByText(ux.notLinked)).toBeInTheDocument();
  });

  it('edits access in a dialog and refuses to send it without a reason', async () => {
    const user = userEvent.setup();
    show(<StaffPage />);
    await waitFor(() => row('Asha Rao'));
    await user.click(screen.getByRole('button', { name: ux.editAccessFor('Asha Rao') }));
    const dialog = within(screen.getByRole('dialog', { name: ux.editAccessFor('Asha Rao') }));
    await user.click(dialog.getByRole('button', { name: t.save }));
    expect(dialog.getByText(ux.reasonRequired)).toBeInTheDocument();
    expect(sent('staff-setRoles')).toHaveLength(0);
    await user.type(dialog.getByLabelText(ux.reason), 'Moved to the counter');
    await user.click(dialog.getByRole('button', { name: t.save }));
    await waitFor(() =>
      expect(sent('staff-setRoles')).toEqual([expect.objectContaining({ orgId: 'o1', email: 'asha@example.test', roles: ['LIBRARIAN'], branchIds: ['b1'], reason: 'Moved to the counter' })]),
    );
  });

  it('deactivates and reactivates access with a reason, under More', async () => {
    const user = userEvent.setup();
    show(<StaffPage />);
    await waitFor(() => row('Asha Rao'));
    await more(user, 'Asha Rao');
    expect(screen.queryByRole('menuitem', { name: ux.reactivate })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: ux.deactivate }));
    let confirm = within(screen.getByRole('dialog', { name: ux.deactivateTitle('Asha Rao') }));
    await user.type(confirm.getByRole('textbox'), 'Left the library');
    await user.click(confirm.getByRole('button', { name: ux.deactivate }));
    expect(await screen.findByText(ux.deactivated('Asha Rao'))).toBeInTheDocument();
    expect(sent('staff-revoke')).toEqual([expect.objectContaining({ orgId: 'o1', uid: 'u1', reason: 'Left the library' })]);

    await more(user, 'Ravi Kumar');
    expect(screen.queryByRole('menuitem', { name: ux.deactivate })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: ux.reactivate }));
    confirm = within(screen.getByRole('dialog', { name: ux.reactivateTitle('Ravi Kumar') }));
    await user.type(confirm.getByRole('textbox'), 'Came back after leave');
    await user.click(confirm.getByRole('button', { name: ux.reactivate }));
    await waitFor(() => expect(sent('staff-reactivate')).toEqual([expect.objectContaining({ orgId: 'o1', uid: 'u2', reason: 'Came back after leave' })]));
  });

  it('offers no Reactivate for access taken away with nothing kept to give back, and says to use Edit access', async () => {
    staff[1] = member({ uid: 'u2', email: 'ravi@example.test', displayName: 'Ravi Kumar', status: 'REVOKED', employeeId: 'EMP-2', lastAccess: null });
    const user = userEvent.setup();
    show(<StaffPage />);
    await waitFor(() => row('Ravi Kumar'));
    await more(user, 'Ravi Kumar');
    const item = screen.getByRole('menuitem', { name: new RegExp(`^${ux.reactivate}`) });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription(ux.reactivateNothing);
    await user.click(item);
    expect(screen.queryByRole('dialog', { name: ux.reactivateTitle('Ravi Kumar') })).toBeNull();
  });

  it('unlinks an employee only once access is deactivated, and links a sign-in to an employee', async () => {
    const user = userEvent.setup();
    show(<StaffPage />);
    await waitFor(() => within(row('Asha Rao')).getByRole('link', { name: ux.openEmployee('EMP-1', 'Asha Rao') }));
    await more(user, 'Asha Rao');
    // Still active: the item says why it can't be used, and does nothing.
    const blocked = screen.getByRole('menuitem', { name: new RegExp(ux.unlink) });
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(blocked).toHaveTextContent(ux.unlinkActive);
    await user.keyboard('{Escape}');

    await more(user, 'Ravi Kumar');
    await user.click(screen.getByRole('menuitem', { name: ux.unlink }));
    const confirm = within(screen.getByRole('dialog', { name: ux.unlinkTitle('Ravi Kumar') }));
    await user.type(confirm.getByRole('textbox'), 'Linked to the wrong person');
    await user.click(confirm.getByRole('button', { name: ux.unlink }));
    await waitFor(() => expect(sent('employees-unlinkAccount')).toEqual([expect.objectContaining({ orgId: 'o1', employeeId: 'e2', reason: 'Linked to the wrong person' })]));

    await more(user, 'Meera Das');
    await user.click(screen.getByRole('menuitem', { name: ux.link }));
    const link = within(screen.getByRole('dialog', { name: ux.linkTitle('Meera Das') }));
    await user.click(link.getByRole('button', { name: ux.link }));
    expect(link.getByText(ux.linkRequired)).toBeInTheDocument();
    await user.selectOptions(link.getByLabelText(ux.linkPick), 'e3');
    await user.click(link.getByRole('button', { name: ux.link }));
    await waitFor(() => expect(sent('employees-linkAccount')).toEqual([expect.objectContaining({ orgId: 'o1', employeeId: 'e3', email: 'meera@example.test' })]));
  });

  it('runs the access check on request and fixes a row with a reason', async () => {
    const user = userEvent.setup();
    answer = (d) =>
      d.action === 'staff-accessCheck'
        ? {
            titles: [],
            rows: [
              {
                issue: 'LEFT_CAN_SIGN_IN',
                uid: 'u1',
                employeeId: 'e1',
                name: 'Asha Rao',
                email: 'asha@example.test',
                branchId: 'b1',
                designationName: 'Librarian',
                employeeStatus: 'OFFBOARDED',
                current: { roles: ['LIBRARIAN'], customRoles: [], branchIds: ['b1'] },
                expected: null,
                fix: { action: 'staff-revoke', input: { uid: 'u1' } },
              },
              {
                issue: 'NOT_LINKED',
                uid: 'u3',
                employeeId: null,
                name: 'Meera Das',
                email: 'meera@example.test',
                branchId: null,
                designationName: null,
                employeeStatus: null,
                current: { roles: ['LIBRARIAN'], customRoles: [], branchIds: ['b1'] },
                expected: null,
                fix: null,
              },
            ],
          }
        : {};
    show(<StaffPage />);
    await waitFor(() => row('Asha Rao'));
    // Nothing is read until asked: it reads every employee and sign-in.
    expect(sent('staff-accessCheck')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: ux.checkRun }));
    const left = within((await screen.findByText(ux.issues.LEFT_CAN_SIGN_IN)).closest('tr')!);
    expect(left.getByText(`${ROLES.LIBRARIAN.label} · Central`)).toBeInTheDocument();
    expect(within(screen.getByText(ux.issues.NOT_LINKED).closest('tr')!).queryByRole('button', { name: ux.fixFor('Meera Das') })).toBeNull();
    await user.click(left.getByRole('button', { name: ux.fixFor('Asha Rao') }));
    const confirm = within(screen.getByRole('dialog', { name: ux.fixTitle('Asha Rao') }));
    await user.click(confirm.getByRole('button', { name: ux.fix }));
    expect(sent('staff-revoke')).toHaveLength(0);
    await user.type(confirm.getByRole('textbox'), 'Left in November');
    await user.click(confirm.getByRole('button', { name: ux.fix }));
    expect(await screen.findByText(ux.fixed('Asha Rao'))).toBeInTheDocument();
    expect(sent('staff-revoke')).toEqual([expect.objectContaining({ orgId: 'o1', uid: 'u1', reason: 'Left in November' })]);
  });

  it('offers no access changes and no access check to someone who may not manage access', async () => {
    claims = { v: 1, sa: false, o: { o1: { r: ['LIB'], b: ['b1'] } } };
    show(<StaffPage />);
    await waitFor(() => row('Asha Rao'));
    expect(screen.queryByRole('button', { name: ux.editAccessFor('Asha Rao') })).toBeNull();
    expect(screen.queryByRole('button', { name: ux.checkRun })).toBeNull();
  });
});

describe('Organisation → Branches', () => {
  it('shows each branch’s address with a map link, and keeps rare actions under More', async () => {
    const user = userEvent.setup();
    show(<BranchesPage />);
    const central = within(row('Central'));
    expect(central.getByText('12 MG Road, Bengaluru, 560001')).toBeInTheDocument();
    expect(central.getByRole('link', { name: t.branchMapFor('Central') })).toHaveAttribute('href', 'https://maps.app.goo.gl/abc');
    // Without a saved link, the map opens on the branch's check-in place.
    expect(within(row('Old Town')).getByRole('link', { name: t.branchMapFor('Old Town') })).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=12.3,76.6');
    expect(central.getByRole('button', { name: t.edit })).toBeInTheDocument();
    expect(central.queryByRole('button', { name: t.archive })).toBeNull();
    await more(user, 'Central');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([lt.numbering, lt.payments, t.archive]);
  });

  it('restores an archived branch with a reason', async () => {
    const user = userEvent.setup();
    show(<BranchesPage />);
    await user.click(within(row('Old Town')).getByRole('button', { name: t.branchRestore }));
    const confirm = within(screen.getByRole('dialog', { name: t.branchRestoreTitle('Old Town') }));
    await user.click(confirm.getByRole('button', { name: t.branchRestore }));
    expect(sent('branches-restore')).toHaveLength(0);
    await user.type(confirm.getByRole('textbox'), 'Reopened after repairs');
    await user.click(confirm.getByRole('button', { name: t.branchRestore }));
    expect(await screen.findByText(t.branchRestored('Old Town'))).toBeInTheDocument();
    expect(sent('branches-restore')).toEqual([expect.objectContaining({ orgId: 'o1', branchId: 'b2', reason: 'Reopened after repairs' })]);
    expect(reloadBranches).toHaveBeenCalled();
  });

  it('checks a pasted map link is from Google Maps before saving', async () => {
    const user = userEvent.setup();
    show(<BranchesPage />);
    await user.click(within(row('Central')).getByRole('button', { name: t.edit }));
    const dialog = within(screen.getByRole('dialog', { name: t.branchEdit }));
    const link = dialog.getByLabelText(t.branchMapUrl);
    expect(link).toHaveValue('https://maps.app.goo.gl/abc');
    await user.clear(link);
    await user.type(link, 'https://example.com/maps/here');
    await user.click(dialog.getByRole('button', { name: t.save }));
    expect(dialog.getByText(t.branchMapUrlInvalid)).toBeInTheDocument();
    expect(sent('branches-update')).toHaveLength(0);
  });
});

describe('Organisations', () => {
  it('shows when each was made, and starts a new one from another’s settings', async () => {
    const user = userEvent.setup();
    show(<OrganizationsPage />);
    expect(within(row('Franchise One')).getByText('—')).toBeInTheDocument();
    expect(within(row('StoryMaze')).queryByText('—')).toBeNull();
    await user.click(screen.getByRole('button', { name: new RegExp(t.orgNew) }));
    const dialog = within(screen.getByRole('dialog', { name: t.orgNew }));
    await user.type(dialog.getByLabelText(t.orgName), 'Franchise Two');
    await user.selectOptions(dialog.getByLabelText(t.orgCopyFrom), 'o2');
    await user.click(dialog.getByRole('button', { name: t.create }));
    await waitFor(() => expect(sent('orgs-create')).toEqual([expect.objectContaining({ name: 'Franchise Two', copySettingsFrom: 'o2' })]));
  });
});
