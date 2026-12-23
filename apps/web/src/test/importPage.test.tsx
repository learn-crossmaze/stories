import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImportBatch } from '../data/imports';
import { paths } from '../paths';
import { im } from '../strings/imports';

// Organization → Import from old system (docs/IMPORT.md) with the server faked where the app calls it.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  superAdmin: false,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: world.superAdmin, o: { corp: { r: ['BO'], b: ['*'] } } }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'corp', name: 'StoryMaze', type: 'CORPORATE' }, branches: [], branchName: () => 'Central', moduleState: () => 'ON' }),
}));

const { ImportPage } = await import('../admin/organization/Import');

const batch = (over: Partial<ImportBatch> = {}): ImportBatch => ({
  batchId: 'b1',
  kind: 'MEMBERS',
  fileName: 'members.csv',
  rowCount: 2,
  keepNumbers: false,
  status: 'CHECKED',
  phase: null,
  counts: { OK: 1, PROBLEM: 1 },
  progress: { done: 2, total: 2 },
  rollbackRefused: null,
  reason: null,
  stopped: null,
  createdByEmail: 'own@stories.test',
  createdAt: Date.parse('2026-12-18T05:00:00Z'),
  checkedAt: null,
  importedAt: null,
  rolledBackAt: null,
  heartbeatAt: null,
  ...over,
});
const problemRow = {
  n: 3,
  cells: {},
  state: 'PROBLEM',
  issues: [{ field: 'phone', level: 'PROBLEM', message: '"123" is not a mobile number.', fix: 'Write the 10-digit mobile number.' }],
  error: null,
  blocker: null,
  memberId: null,
};

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminImport} element={<ImportPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.superAdmin = false;
});

describe('importing from an old system', () => {
  it('reads a file, sends its rows and starts the check', async () => {
    const user = userEvent.setup();
    let current = batch({ status: 'CHECKING', counts: {} });
    world.respond = ((d: Sent) =>
      d.action === 'imports-list'
        ? { imports: [] }
        : d.action === 'imports-create'
          ? { batchId: 'b1' }
          : d.action === 'imports-addRows'
            ? { received: 2 }
            : d.action === 'imports-check'
              ? { status: 'CHECKING' }
              : d.action === 'imports-get'
                ? current
                : d.action === 'imports-rows'
                  ? { rows: [], next: null }
                  : {}) as never;
    route(paths.adminImport);
    expect(await screen.findByRole('heading', { level: 1, name: im.title })).toBeInTheDocument();
    expect(await screen.findByText(im.empty)).toBeInTheDocument();
    // A line with nothing to import in the middle: rows keep their line in the file, so the last of 2 rows is row 4.
    const csv = 'Old member number,Full name,Date of birth,Mobile number,Branch,Notes\nOLD-1,Asha Rao,12/05/1985,9876500011,CEN,\n,,,,,moved away\nOLD-2,Meera Iyer,30/01/1979,123,CEN,\n';
    await user.upload(screen.getByLabelText(im.chooseFile), new File([csv], 'members.csv', { type: 'text/csv' }));
    expect(await screen.findByText(im.fileRead(2, 'members.csv'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: im.sendAndCheck }));
    await waitFor(() => expect(sent('imports-check')).toHaveLength(1));
    expect(sent('imports-create')[0]).toMatchObject({ orgId: 'corp', kind: 'MEMBERS', fileName: 'members.csv', rowCount: 2, lastRow: 4, keepNumbers: false });
    expect(sent('imports-addRows')[0].rows).toEqual([
      { n: 2, cells: { oldNumber: 'OLD-1', fullName: 'Asha Rao', dob: '12/05/1985', phone: '9876500011', branch: 'CEN' } },
      { n: 4, cells: { oldNumber: 'OLD-2', fullName: 'Meera Iyer', dob: '30/01/1979', phone: '123', branch: 'CEN' } },
    ]);
    // The page opens the import and shows the job's progress.
    expect(await screen.findByText(im.working)).toBeInTheDocument();
    current = batch();
  });

  it('refuses a file without the columns it needs, in plain words, before sending anything', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'imports-list' ? { imports: [] } : {})) as never;
    route(paths.adminImport);
    await user.upload(await screen.findByLabelText(im.chooseFile), new File(['Old member number,Full name\nOLD-1,Asha\n'], 'm.csv', { type: 'text/csv' }));
    expect(await screen.findByText(im.fileMissing([im.field.dob, im.field.branch]))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: im.sendAndCheck })).toBeDisabled();
    expect(sent('imports-create')).toHaveLength(0);
  });

  it('after the check: the rows to fix with how to fix them, and importing the ready ones', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'imports-get'
        ? batch()
        : d.action === 'imports-rows'
          ? { rows: d.state === 'PROBLEM' ? [problemRow] : [], next: null }
          : d.action === 'imports-run'
            ? { status: 'IMPORTING' }
            : {}) as never;
    route(`${paths.adminImport}?import=b1`);
    expect(await screen.findByText('"123" is not a mobile number.')).toBeInTheDocument();
    expect(screen.getByText('Write the 10-digit mobile number.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: im.run(1) }));
    await waitFor(() => expect(sent('imports-run')).toEqual([expect.objectContaining({ orgId: 'corp', batchId: 'b1' })]));
  });

  it('a rollback that was refused says why, row by row', async () => {
    world.respond = ((d: Sent) =>
      d.action === 'imports-get'
        ? batch({ status: 'DONE', counts: { DONE: 2 }, rollbackRefused: { count: 1, rows: [{ n: 2, reason: 'Notes were written on member CEN-M000001 since the import.' }] } })
        : d.action === 'imports-rows'
          ? { rows: [], next: null }
          : {}) as never;
    route(`${paths.adminImport}?import=b1`);
    expect(await screen.findByText(im.rollBackRefused(1), { exact: false })).toBeInTheDocument();
    expect(screen.getByText(`${im.colRow} 2: Notes were written on member CEN-M000001 since the import.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: im.rollBack })).toBeInTheDocument();
  });

  // 2026-12-20: an import the job is stuck on is stopped by a Super Admin, then can be rolled back.
  it('a Super Admin stops an import the job is stuck on, with a reason; nobody else sees the button', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'imports-get' ? batch({ status: 'IMPORTING', counts: {}, progress: { done: 1, total: 2 } }) : d.action === 'imports-stop' ? { status: 'STOPPED' } : {}) as never;
    const owner = route(`${paths.adminImport}?import=b1`);
    expect(await screen.findByText(im.working)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: im.stop })).not.toBeInTheDocument();
    owner.unmount();

    world.superAdmin = true;
    route(`${paths.adminImport}?import=b1`);
    await user.click(await screen.findByRole('button', { name: im.stop }));
    expect(screen.getByText(im.stopBody)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/reason/i), 'Stuck since Monday');
    await user.click(screen.getAllByRole('button', { name: im.stop }).at(-1)!);
    await waitFor(() => expect(sent('imports-stop')).toEqual([expect.objectContaining({ orgId: 'corp', batchId: 'b1', reason: 'Stuck since Monday' })]));
  });

  it('a stopped import says who stopped it and why, and offers to roll back what it brought in', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'imports-get'
        ? batch({
            status: 'STOPPED',
            counts: { DONE: 1, OK: 1200, WARN: 34 },
            stopped: { from: 'IMPORTING', reason: 'Stuck since Monday', byEmail: 'sa@stories.test', at: Date.parse('2026-12-20T05:00:00Z') },
          })
        : d.action === 'imports-rows'
          ? { rows: [], next: null }
          : d.action === 'imports-rollback'
            ? { status: 'ROLLING_BACK' }
            : {}) as never;
    route(`${paths.adminImport}?import=b1`);
    expect(await screen.findByText(/Stopped by sa@stories\.test on .*: Stuck since Monday/)).toBeInTheDocument();
    expect(screen.getByText(im.stoppedRollBack)).toBeInTheDocument();
    // The rows the stop left (still ready) are counted, to bring in by importing the file again.
    expect(screen.getByText(im.stoppedLeft)).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: im.rollBack }));
    await user.type(screen.getByLabelText(/reason/i), 'Half a file');
    await user.click(screen.getAllByRole('button', { name: im.rollBack }).at(-1)!);
    await waitFor(() => expect(sent('imports-rollback')).toEqual([expect.objectContaining({ batchId: 'b1', reason: 'Half a file' })]));
  });
});
