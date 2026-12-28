import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { UpkeepTask } from '../data/upkeep';
import { paths } from '../paths';
import { uk } from '../strings/upkeep';

// Facility → Tasks and Report a problem (docs/FACILITY.md §1–2): the board's columns and tiles, the "Mine &
// unassigned" filter, and a report sent only once it says what and where. The server is faked where the app calls
// it: `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  tasks: [] as unknown[],
  worker: true,
  claims: { v: 1, sa: false, o: { corp: { r: ['FAC'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'upkeep-list') return { data: { manager: world.worker, worker: world.worker, today: '2026-12-24', more: false, next: null, tasks: world.tasks } };
    if (data.action === 'upkeep-summary') return { data: { open: 3, overdue: 1, urgent: 2, toAttest: 1, closedThisMonth: 4, unattestedThisMonth: 0, averageDaysToClose: 2.5 } };
    if (data.action === 'upkeep-reports') return { data: { manager: false, today: '2026-12-24', next: null, reports: [] } };
    if (data.action === 'upkeep-report') return { data: { taskId: 't9', number: 'UP-CEN-00009' } };
    return { data: { ok: true } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));
vi.mock('../admin/useControl', async () => {
  const { STANDARD_CONTROL } = await import('../data/control');
  return { useControl: () => STANDARD_CONTROL };
});

const { UpkeepPage } = await import('../admin/upkeep/UpkeepPage');
const { ReportProblemPage } = await import('../admin/upkeep/ReportProblemPage');

const doer = { uid: 'bm', name: 'Meera' };
const task = (over: Partial<UpkeepTask>): UpkeepTask => ({
  taskId: 't1',
  number: 'UP-CEN-00001',
  branchId: 'cen',
  title: 'Leaking tap',
  where: 'Washroom',
  details: '',
  urgency: 'NORMAL',
  status: 'OPEN',
  category: null,
  asset: null,
  fromReport: false,
  reportedBy: doer,
  assignee: null,
  dueOn: '2026-12-28',
  overdue: false,
  assignedBy: null,
  subtasks: [],
  subtasksDone: 0,
  hold: null,
  setAside: null,
  done: null,
  doneOn: null,
  attestBy: null,
  cost: null,
  signedOff: null,
  closedOn: null,
  unattested: null,
  cancelled: null,
  reopened: 0,
  photoCount: 0,
  commentCount: 0,
  createdAt: '2026-12-20T10:00:00Z',
  updatedAt: null,
  ...over,
});

const board = (entry: string = paths.opsFacility) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path={paths.opsFacility} element={<UpkeepPage />} />
        <Route path={paths.opsUpkeepTask(':taskId')} element={<p>task page</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.worker = true;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['FAC'], b: ['cen'] } } };
  world.tasks = [
    task({ taskId: 't1', number: 'UP-CEN-00001', title: 'Leaking tap', assignee: null }),
    task({ taskId: 't2', number: 'UP-CEN-00002', title: 'Fan not working', status: 'IN_PROGRESS', assignee: { kind: 'STAFF', uid: 'me', name: 'Me' } }),
    task({
      taskId: 't3',
      number: 'UP-CEN-00003',
      title: 'Broken shelf',
      status: 'ON_HOLD',
      assignee: { kind: 'STAFF', uid: 'other', name: 'Ravi' },
      hold: { by: doer, at: null, reason: 'Waiting for the carpenter' },
    }),
    task({ taskId: 't4', number: 'UP-CEN-00004', title: 'Paint the wall', status: 'DONE', attestBy: '2027-01-08', assignee: { kind: 'HANDYMAN', name: 'Suresh', phone: '+919876543210' } }),
    task({ taskId: 't5', number: 'UP-CEN-00005', title: 'Replace bulb', status: 'CLOSED_UNATTESTED', closedOn: '2026-12-23' }),
  ];
});

describe('Facility → Tasks', () => {
  it('shows the tasks in their columns, and the tiles from the summary', async () => {
    board();
    expect(screen.getByRole('heading', { level: 1, name: uk.tasksTitle })).toBeTruthy();
    await screen.findByText('Leaking tap');
    const heads = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    for (const col of ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'CLOSED'] as const) expect(heads.some((h) => h?.includes(uk.columnCount(uk.column[col], 1)))).toBe(true);
    expect(screen.getByText('Waiting for the carpenter')).toBeTruthy();
    expect(await screen.findByText(uk.tileAverage)).toBeTruthy();
    expect(screen.getByText('2.5')).toBeTruthy();
    expect(sent('upkeep-list')).toEqual([expect.objectContaining({ orgId: 'corp', branchId: 'cen', view: 'OPEN' })]);
    expect(sent('upkeep-summary')).toHaveLength(1);
  });

  it('"Mine & unassigned" keeps the caller’s tasks and those nobody has', async () => {
    board(`${paths.opsFacility}?who=mineUnassigned`);
    await screen.findByText('Leaking tap');
    expect(screen.getByText('Fan not working')).toBeTruthy();
    expect(screen.getByText('Replace bulb')).toBeTruthy();
    expect(screen.queryByText('Broken shelf')).toBeNull();
    expect(screen.queryByText('Paint the wall')).toBeNull();
  });

  it('someone who only raises tasks sees no tiles and no New task button', async () => {
    world.worker = false;
    world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
    world.tasks = [task({})];
    board();
    await screen.findByText('Leaking tap');
    expect(screen.queryByRole('button', { name: uk.newTask })).toBeNull();
    expect(screen.queryByText(uk.tileAverage)).toBeNull();
    expect(sent('upkeep-summary')).toHaveLength(0);
  });
});

describe('Report a problem', () => {
  const page = () =>
    render(
      <MemoryRouter initialEntries={[paths.opsReportProblem]}>
        <Routes>
          <Route path={paths.opsReportProblem} element={<ReportProblemPage />} />
        </Routes>
      </MemoryRouter>,
    );

  it('sends a report only once it says what is wrong and where, then says what it became', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['EMP'], b: ['cen'] } } };
    page();
    expect(screen.getByRole('heading', { level: 1, name: uk.reportTitle })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: uk.report }));
    expect(await screen.findByText(uk.titleError)).toBeTruthy();
    expect(sent('upkeep-report')).toHaveLength(0);
    await userEvent.type(screen.getByLabelText(uk.title, { exact: false }), 'Door lock broken');
    await userEvent.type(screen.getByLabelText(uk.where, { exact: false }), 'Back door');
    await userEvent.selectOptions(screen.getByLabelText(uk.urgencyLabel, { exact: false }), 'URGENT');
    await userEvent.click(screen.getByRole('button', { name: uk.report }));
    expect(await screen.findByText(uk.reported('UP-CEN-00009'), { exact: false })).toBeTruthy();
    expect(sent('upkeep-report')).toEqual([expect.objectContaining({ orgId: 'corp', branchId: 'cen', title: 'Door lock broken', where: 'Back door', urgency: 'URGENT', photo: null })]);
    expect(screen.getByRole('link', { name: uk.open('UP-CEN-00009') }).getAttribute('href')).toBe(paths.opsUpkeepTask('t9'));
  });
});
