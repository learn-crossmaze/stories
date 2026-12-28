import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import { DIRECTORY_LIMIT, type Employee, FEW_MAX, type Stage, STAGE_STATUSES, stageCut } from '../data/hr';
import { t } from '../strings';
import { ht } from '../strings/hr';
import { rc } from '../strings/records';

// People → Employees with the reads faked in the data layer and the server at the Cloud Functions boundary.
type Sent = { action: string; fullName: string; email: string; branchId: string | null; employmentType: string; joiningDate: string | null; managerId: string | null; requestId: string };
const calls: Sent[] = [];
/** When set, the server answers only once the test lets it. */
let hold: Promise<void> | null = null;

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    const n = calls.length;
    await hold;
    // Numbered ID cards (D142): Asha has none yet and is issued one; Zoya has hers.
    if (data.action === 'idCards-issue')
      return {
        data: {
          issued: 1,
          more: false,
          cards: { e1: { code: 'ABCDEFGHJKLM', cardNo: 'IDC-00003', issueNo: 1 }, e3: { code: 'NPQRSTUVWXYZ', cardNo: 'IDC-00001', issueNo: 1 } },
        },
      };
    return { data: { employeeId: `new${n}`, code: `EMP-00${n}`, linked: data.email === 'has.account@example.test' } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
const SUPER_ADMIN: StoriesClaims = { v: 1, sa: true, o: {} };
let claims: StoriesClaims = SUPER_ADMIN;
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims, user: { uid: 'me' } }) }));
const branches = [
  { id: 'b1', code: 'CEN', name: 'Central', status: 'ACTIVE', contact: { phone: '020 2345 6789', email: '' } },
  { id: 'b2', code: 'NOR', name: 'North', status: 'ACTIVE', contact: { phone: '', email: '' } },
];
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', type: 'CORPORATE' },
    branches,
    branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id,
    modules: { states: { kiosk: 'ON' }, branches: {} },
  }),
}));

const person = (id: string, fullName: string, over: Partial<Employee> = {}) =>
  ({
    id,
    orgId: 'o1',
    code: id.toUpperCase(),
    uid: null,
    email: null,
    fullName,
    phone: '',
    branchId: 'b1',
    status: 'ACTIVE',
    employmentType: 'FULL_TIME',
    designationName: null,
    departmentName: null,
    joiningDate: null,
    ...over,
  }) as Employee;

let directory: Employee[] = [];
const listEmployees = vi.fn(async () => directory);
/** The list a page at a time (2026-12-24): the people at the stage chosen, as the query would give them. */
const byStage = async (_orgId: string, _scope: unknown, f: { stage: Stage }) => ({
  items: directory.filter((p) => f.stage === 'EVERYONE' || STAGE_STATUSES[f.stage].includes(p.status)),
  cursor: null,
});
const peoplePage = vi.fn(byStage);
/** Staff with roles but no record, as the data layer counts them (data/hr.ts, tested in staffWithoutRecord.test.ts). */
const staffWithoutRecord = vi.fn(async () => 0);
/** The two lists of the dialog arrive when the test says so. */
let lists: { designations: (v: unknown) => void; departments: (v: unknown) => void };
const listDesignations = vi.fn(() => new Promise((r) => (lists.designations = r)));
const listDepartments = vi.fn(() => new Promise((r) => (lists.departments = r)));
vi.mock('../data/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hr')>()),
  listEmployees: () => listEmployees(),
  peoplePage: (orgId: string, scope: unknown, f: { stage: Stage }) => peoplePage(orgId, scope, f),
  stageCounts: async () => ({ JOINING: 1, WORKING: 1, LEAVING: 0, LEFT: 0, EVERYONE: 2 }),
  listDesignations: () => listDesignations(),
  staffWithoutRecord: () => staffWithoutRecord(),
}));
vi.mock('../data/org', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/org')>()),
  listDepartments: () => listDepartments(),
}));

const cardRuns: { infos: { fullName: string; kind?: string; role?: string | null }[]; fileName: string }[] = [];
vi.mock('../shared/cardSheet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/cardSheet')>()),
  saveIdCards: async (infos: { fullName: string }[], fileName: string) => {
    cardRuns.push({ infos, fileName });
  },
}));

const { resetBackendState } = await import('../data/api');
const { EmployeeDialog, PeoplePage } = await import('../admin/people/People');

beforeEach(() => {
  claims = SUPER_ADMIN;
  calls.length = 0;
  hold = null;
  directory = [person('e1', 'Asha Rao', { uid: 'u1' })];
  lists = { designations: () => undefined, departments: () => undefined };
  for (const f of [listEmployees, staffWithoutRecord, listDesignations, listDepartments, peoplePage]) f.mockClear();
  peoplePage.mockImplementation(byStage);
  staffWithoutRecord.mockResolvedValue(0);
  cardRuns.length = 0;
  resetBackendState();
});

const page = () =>
  render(
    <MemoryRouter>
      <PeoplePage />
    </MemoryRouter>,
  );

describe('People → Employees', () => {
  it('counts staff without a record once, and reads no directory until someone searches', async () => {
    staffWithoutRecord.mockResolvedValue(1);
    page();
    expect(await screen.findByRole('heading', { name: ht.backfillTitle(1) })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Asha Rao' })).toBeInTheDocument();
    expect(staffWithoutRecord).toHaveBeenCalledTimes(1);
    // The directory (up to 1,000 records) is the search's alone: the first load reads none of it.
    expect(listEmployees).not.toHaveBeenCalled();
    // The list itself is read a page at a time, of the people working (the default stage).
    expect(peoplePage).toHaveBeenCalledTimes(1);
    expect(peoplePage.mock.calls[0][2]).toMatchObject({ stage: 'WORKING', branch: '', designationId: '', employmentType: '', departmentId: '' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'asha' } });
    await waitFor(() => expect(listEmployees).toHaveBeenCalled());
    expect(await screen.findByRole('link', { name: 'Asha Rao' })).toBeInTheDocument();
  });

  it('shows the people who left under Left and Everyone, and finds anyone by search whatever the stage', async () => {
    const user = userEvent.setup();
    directory = [person('e1', 'Asha Rao'), person('e4', 'Leela Das', { status: 'OFFBOARDED' }), person('e5', 'Mohan Pillai', { status: 'NOTICE_PERIOD' })];
    page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    expect(screen.queryByRole('link', { name: 'Leela Das' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(ht.show), 'LEFT');
    expect(await screen.findByRole('link', { name: 'Leela Das' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Asha Rao' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(ht.show), 'EVERYONE');
    expect(await screen.findByRole('link', { name: 'Mohan Pillai' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leela Das' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(ht.show), 'WORKING');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Leela Das' })).not.toBeInTheDocument());
    // The search looks through everyone, the people who left included.
    await user.type(screen.getByLabelText(ht.searchLabel), 'leela');
    expect(await screen.findByRole('link', { name: 'Leela Das' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Asha Rao' })).not.toBeInTheDocument();
  });

  it('shows the Add employee form at once, and adds several people in a row with one refresh at the end', async () => {
    const user = userEvent.setup();
    page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: ht.addEmployee }));
    const dialog = within(screen.getByRole('dialog'));

    // The form is usable before its lists arrive: its first field (Role: the branch) has focus, and only the boxes still
    // loading wait. 2026-12-24: the form is in sections, Role first (docs/HRMS.md §5).
    expect(dialog.getByLabelText(ht.branch)).toHaveFocus();
    expect(dialog.getByRole('heading', { name: ht.sectionRole })).toBeInTheDocument();
    expect(dialog.getByRole('heading', { name: ht.sectionPersonal })).toBeInTheDocument();
    expect(dialog.getByRole('heading', { name: ht.sectionTimings })).toBeInTheDocument();
    expect(dialog.getByLabelText(ht.department)).toBeDisabled();
    expect(dialog.getByLabelText(ht.designation)).toBeDisabled();
    // "Reports to" comes from the directory, which the page has not read (no search): the form reads it, once, with
    // its other lists.
    expect(dialog.getByLabelText(ht.manager)).toBeDisabled();
    expect(listEmployees).toHaveBeenCalledTimes(1);
    lists.designations([]);
    lists.departments([]);
    await waitFor(() => expect(dialog.getByLabelText(ht.department)).toBeEnabled());
    expect(dialog.getByLabelText(ht.manager)).toBeEnabled();
    expect(dialog.getByRole('option', { name: 'Asha Rao (E1)' })).toBeInTheDocument();

    await user.type(dialog.getByLabelText(ht.fullName), 'Bina Shah');
    await user.type(dialog.getByLabelText(ht.workEmail), 'bina@example.test');
    await user.selectOptions(dialog.getByLabelText(ht.branch), 'b2');
    await user.selectOptions(dialog.getByLabelText(ht.employmentTypeLabel), 'PART_TIME');
    await user.type(dialog.getByLabelText(ht.joiningDate), '2026-12-01');
    await user.click(dialog.getByRole('button', { name: ht.addAnother }));

    // Still open: who was added is said, the person's own fields are empty, the placement is kept, the name has focus.
    expect(await dialog.findByText(ht.addedOne('Bina Shah', 'EMP-001'))).toBeInTheDocument();
    expect(dialog.getByLabelText(ht.fullName)).toHaveValue('');
    expect(dialog.getByLabelText(ht.fullName)).toHaveFocus();
    expect(dialog.getByLabelText(ht.workEmail)).toHaveValue('');
    expect(dialog.getByLabelText(ht.branch)).toHaveValue('b2');
    expect(dialog.getByLabelText(ht.employmentTypeLabel)).toHaveValue('PART_TIME');
    expect(dialog.getByLabelText(ht.joiningDate)).toHaveValue('2026-12-01');

    // The next person can report to the one just added.
    await user.type(dialog.getByLabelText(ht.fullName), 'Chetan Iyer');
    await user.type(dialog.getByLabelText(ht.workEmail), 'has.account@example.test');
    await user.selectOptions(dialog.getByLabelText(ht.manager), 'new1');
    await user.click(dialog.getByRole('button', { name: ht.addAnother }));
    // They have an account: the access step is not offered in this mode, and the line says where to give it.
    expect(await dialog.findByText(ht.addedOneLinked('Chetan Iyer', 'EMP-002'))).toBeInTheDocument();

    expect(calls.map((c) => [c.action, c.fullName, c.branchId, c.employmentType, c.joiningDate, c.managerId])).toEqual([
      ['employees-create', 'Bina Shah', 'b2', 'PART_TIME', '2026-12-01', null],
      ['employees-create', 'Chetan Iyer', 'b2', 'PART_TIME', '2026-12-01', 'new1'],
    ]);
    // Two people, two requests: never one request id replayed.
    expect(new Set(calls.map((c) => c.requestId)).size).toBe(2);

    // Nothing was read again while adding; closing reads the list once and counts the staff without a record again
    // (someone added with an account may have been one), and the directory not at all (no search).
    expect(listEmployees).toHaveBeenCalledTimes(1);
    expect(peoplePage).toHaveBeenCalledTimes(1);
    expect(staffWithoutRecord).toHaveBeenCalledTimes(1);
    await user.click(dialog.getByRole('button', { name: t.close }));
    await waitFor(() => expect(peoplePage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(staffWithoutRecord).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(listEmployees).toHaveBeenCalledTimes(1);
  });

  it('asks for gender, date of birth and address only from someone who may see personal details', async () => {
    // 2026-12-24: the server refuses them from anyone without employees.privateData there (a branch head).
    const user = userEvent.setup();
    const first = page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: ht.addEmployee }));
    expect(within(screen.getByRole('dialog')).getByLabelText(ht.dob)).toBeInTheDocument();
    first.unmount();

    claims = { v: 1, sa: false, o: { o1: { r: ['SLIB'], b: ['b1'] } } };
    page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: ht.addEmployee }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('heading', { name: ht.sectionPersonal })).toBeInTheDocument();
    expect(dialog.getByLabelText(ht.fullName)).toBeInTheDocument();
    expect(dialog.queryByLabelText(ht.dob)).not.toBeInTheDocument();
    expect(dialog.queryByLabelText(ht.gender)).not.toBeInTheDocument();
    expect(dialog.queryByLabelText(ht.currentAddress)).not.toBeInTheDocument();
  });

  it('says when a search may miss people, and when a joining list was cut short', async () => {
    directory = Array.from({ length: DIRECTORY_LIMIT }, (_, i) => person(`p${i}`, `Person ${i}`));
    // The list itself a page at a time: only the first few rows, so the page stays quick to draw.
    peoplePage.mockImplementation(async () => ({ items: directory.slice(0, 3), cursor: null }));
    page();
    await screen.findByRole('link', { name: 'Person 0' });
    expect(screen.queryByText(ht.searchCut(DIRECTORY_LIMIT))).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Person 999' } });
    expect(await screen.findByText(ht.searchCut(DIRECTORY_LIMIT))).toBeInTheDocument();
    expect(
      stageCut(
        'JOINING',
        Array.from({ length: FEW_MAX }, (_, i) => person(`j${i}`, `J ${i}`, { status: 'ONBOARDING' })),
      ),
    ).toBe(true);
    expect(
      stageCut(
        'JOINING',
        Array.from({ length: FEW_MAX - 1 }, (_, i) => person(`j${i}`, `J ${i}`, { status: 'ONBOARDING' })),
      ),
    ).toBe(false);
    expect(
      stageCut(
        'WORKING',
        Array.from({ length: FEW_MAX }, (_, i) => person(`w${i}`, `W ${i}`)),
      ),
    ).toBe(false);
  });

  it('stays open on Escape while a person is being added, so the addition is said and the list read again', async () => {
    const user = userEvent.setup();
    let answer = () => undefined as void;
    hold = new Promise((r) => (answer = r));
    page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: ht.addEmployee }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText(ht.fullName), 'Bina Shah');
    await user.click(dialog.getByRole('button', { name: ht.addAnother }));
    await waitFor(() => expect(calls).toHaveLength(1));

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    answer();
    expect(await dialog.findByText(ht.addedOne('Bina Shah', 'EMP-001'))).toBeInTheDocument();
    expect(listEmployees).toHaveBeenCalledTimes(1);

    // Once the answer is in, Escape closes as usual and the list is read again for the person added.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(peoplePage).toHaveBeenCalledTimes(2));
  });

  it('keeps the current department, job title and manager on show while the lists load when editing', async () => {
    const employee = person('e9', 'Dev Nair', { departmentId: 'd1', departmentName: 'Circulation', designationId: 'g1', designationName: 'Librarian', managerId: 'e1', managerName: 'Asha Rao' });
    const onSaved = vi.fn();
    render(<EmployeeDialog org={{ id: 'o1', name: 'Org', type: 'CORPORATE', status: 'ACTIVE' }} employee={employee} onClose={() => undefined} onSaved={onSaved} />);

    expect(screen.getByLabelText(ht.department)).toHaveDisplayValue('Circulation');
    expect(screen.getByLabelText(ht.designation)).toHaveDisplayValue('Librarian');
    expect(screen.getByLabelText(ht.manager)).toHaveDisplayValue('Asha Rao');
    expect(screen.getByLabelText(ht.manager)).toBeDisabled();
    // Editing has one save button only, and reads the directory itself.
    expect(screen.queryByRole('button', { name: ht.addAnother })).not.toBeInTheDocument();
    expect(listEmployees).toHaveBeenCalledTimes(1);

    lists.designations([{ id: 'g1', name: 'Librarian', status: 'ACTIVE' }]);
    lists.departments([{ id: 'd1', name: 'Circulation', branchId: null, status: 'ACTIVE' }]);
    await waitFor(() => expect(screen.getByLabelText(ht.manager)).toBeEnabled());
    expect(screen.getByLabelText(ht.manager)).toHaveDisplayValue('Asha Rao (E1)');
    expect(screen.getByLabelText(ht.department)).toHaveDisplayValue('Circulation');
  });
});

describe('staff ID cards in bulk', () => {
  const idCards = new RegExp(`^${rc.idCards.replace(/[()]/g, '\\$&')}`);

  it('makes the cards of the people chosen who work here, with their job, and of everyone listed', async () => {
    const user = userEvent.setup();
    directory = [person('e1', 'Asha Rao', { designationName: 'Librarian' }), person('e2', 'Ravi Menon', { status: 'DRAFT' }), person('e3', 'Zoya Khan', { status: 'ONBOARDING' })];
    page();
    await screen.findByRole('link', { name: 'Asha Rao' });
    // Everyone, so the draft record shows too.
    await user.selectOptions(screen.getByLabelText(ht.show), 'EVERYONE');
    await screen.findByRole('link', { name: 'Ravi Menon' });
    await user.click(screen.getByRole('button', { name: rc.bulk }));
    expect(screen.getByRole('menuitem', { name: idCards })).toHaveAccessibleDescription(rc.noneEmployees);
    await user.keyboard('{Escape}');
    // Someone not yet working here (a draft record) has no card.
    await user.click(screen.getByRole('checkbox', { name: rc.choose('Ravi Menon') }));
    await user.click(screen.getByRole('button', { name: rc.bulkCount(1) }));
    expect(screen.getByRole('menuitem', { name: idCards })).toHaveAccessibleDescription(rc.onlyWorking);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('checkbox', { name: rc.choose('Asha Rao') }));
    await user.click(screen.getByRole('button', { name: rc.bulkCount(2) }));
    await user.click(screen.getByRole('menuitem', { name: idCards }));
    await waitFor(() => expect(cardRuns).toHaveLength(1));
    // Each card printed is numbered and works at the kiosk: it is issued first, to those at work only (D142). 2026-12-22:
    // printed with the StoryMaze prefix (docs/HRMS.md §8).
    expect(cardRuns[0].infos).toEqual([expect.objectContaining({ fullName: 'Asha Rao', kind: 'staff', role: 'Librarian', qr: 'STORYMAZE-STAFF:ABCDEFGHJKLM', cardNo: 'IDC-00003' })]);
    expect(calls.filter((c) => c.action === 'idCards-issue').at(-1)).toMatchObject({ orgId: 'o1', employeeIds: ['e1'] });
    expect(await screen.findByText(new RegExp(rc.idCardsSkipped(1).replace('.', '\\.')))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: rc.bulkCount(2) }));
    await user.click(screen.getByRole('menuitem', { name: rc.idCardsListed }));
    await waitFor(() => expect(cardRuns).toHaveLength(2));
    expect(cardRuns[1].infos.map((c) => c.fullName)).toEqual(expect.arrayContaining(['Asha Rao', 'Zoya Khan']));
    expect(cardRuns[1].infos).toHaveLength(2);
    expect(calls.filter((c) => c.action === 'idCards-issue').at(-1)).toMatchObject({ employeeIds: ['e1', 'e3'] });
  });
});
