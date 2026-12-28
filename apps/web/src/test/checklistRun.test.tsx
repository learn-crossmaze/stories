import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Run } from '../data/checklists';
import { paths } from '../paths';
import { ck } from '../strings/checklists';

// Facility → Checklists → one checklist (docs/FACILITY.md §8): items under their headings answered OK, Not OK or N/A,
// a note needed for Not OK and N/A, the answers and observations sent once complete, and the review (accept, or send
// back with a note). The server is faked where the app calls it: `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  run: null as unknown,
  canFill: true,
  canReview: false,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'checklists-run') return { data: { run: world.run, canFill: world.canFill, canReview: world.canReview, photos: [] } };
    if (data.action === 'checklists-submit') return { data: { runId: 'r1', status: 'SUBMITTED', late: false, notOk: 1, task: { taskId: 'ck-r1', number: 'UP-CEN-00007' } } };
    if (data.action === 'checklists-review') return { data: { runId: 'r1', status: 'RETURNED' } };
    return { data: { ok: true } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'corp', name: 'StoryMaze' }, branches: [], branchName: () => 'Central', moduleState: () => 'ON' }),
}));

const { ChecklistRunPage, itemProblems, sectionsOf } = await import('../admin/checklists/ChecklistRunPage');

const run = (over: Partial<Run> = {}): Run => ({
  runId: 'r1',
  branchId: 'cen',
  scheduleId: null,
  checklistId: 'c1',
  name: 'Pest control',
  kind: 'CUSTOM',
  day: '2026-12-31',
  dueBy: null,
  frequency: 'QUARTERLY',
  periodKey: '2026-Q3',
  periodLabel: 'October to December 2026',
  lastDay: '2027-01-10',
  items: [
    { key: 'a', label: 'Traps checked', needsPhoto: false, section: 'Shelves' },
    { key: 'b', label: 'No silverfish in the stacks', needsPhoto: false, section: 'Shelves' },
    { key: 'c', label: 'Service record signed', needsPhoto: false, section: 'Paperwork' },
  ],
  photos: {},
  answers: null,
  draft: null,
  observations: '',
  status: 'OPEN',
  late: false,
  review: true,
  reviewed: null,
  taskId: null,
  taskNumber: null,
  startedBy: { uid: 'me', name: 'Me' },
  submittedBy: null,
  submittedAt: null,
  ...over,
});

const page = () =>
  render(
    <MemoryRouter initialEntries={[paths.opsChecklistRun('r1')]}>
      <Routes>
        <Route path={paths.opsChecklistRun(':runId')} element={<ChecklistRunPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.run = run();
  world.canFill = true;
  world.canReview = false;
});

describe('checklist rules on the page', () => {
  it('needs an answer, a note for Not OK and N/A, and the photo unless N/A', () => {
    const items = [
      { key: 'a', label: 'A', needsPhoto: false, section: '' },
      { key: 'b', label: 'B', needsPhoto: true, section: '' },
      { key: 'c', label: 'C', needsPhoto: true, section: '' },
      { key: 'd', label: 'D', needsPhoto: false, section: '' },
    ];
    const problems = itemProblems(items, { a: { answer: 'NOT_OK', note: ' ' }, b: { answer: 'OK', note: '' }, c: { answer: 'NA', note: 'No scanner here' }, d: { answer: null, note: '' } }, {});
    expect(problems).toEqual({ a: ck.noteMissing, b: ck.photoMissing, d: ck.answerMissing });
  });

  it('groups items that follow each other under the same heading', () => {
    const parts = sectionsOf(run().items);
    expect(parts.map((p) => [p.title, p.items.length])).toEqual([
      ['Shelves', 2],
      ['Paperwork', 1],
    ]);
  });
});

describe('Facility → Checklists → one checklist', () => {
  it('shows the headings, refuses to send what is incomplete, and sends the answers with the task number back', async () => {
    const user = userEvent.setup();
    page();
    expect(await screen.findByRole('heading', { level: 2, name: 'Shelves' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Paperwork' })).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: ck.submit })[0]);
    expect(screen.getByText(ck.someMissing(3))).toBeTruthy();
    expect(sent('checklists-submit')).toHaveLength(0);

    const traps = screen.getByRole('group', { name: /Traps checked/ });
    await user.click(within(traps).getByRole('radio', { name: ck.answer.OK }));
    const silverfish = screen.getByRole('group', { name: /No silverfish/ });
    await user.click(within(silverfish).getByRole('radio', { name: ck.answer.NOT_OK }));
    const record = screen.getByRole('group', { name: /Service record/ });
    await user.click(within(record).getByRole('radio', { name: ck.answer.NA }));
    // Not OK and N/A both need a note before it goes.
    await user.click(screen.getAllByRole('button', { name: ck.submit })[0]);
    expect(screen.getByText(ck.someMissing(2))).toBeTruthy();
    expect(sent('checklists-submit')).toHaveLength(0);

    await user.type(within(silverfish).getByLabelText(ck.itemNoteNeeded), 'Seen near the reference shelf');
    await user.type(within(record).getByLabelText(ck.itemNoteNeeded), 'Contractor comes next week');
    await user.type(screen.getByLabelText(ck.observations), 'Damp corner by the window');
    await user.click(screen.getAllByRole('button', { name: ck.submit })[0]);

    await waitFor(() => expect(sent('checklists-submit')).toHaveLength(1));
    expect(sent('checklists-submit')[0]).toMatchObject({
      orgId: 'corp',
      runId: 'r1',
      observations: 'Damp corner by the window',
      answers: {
        a: { answer: 'OK', note: '' },
        b: { answer: 'NOT_OK', note: 'Seen near the reference shelf' },
        c: { answer: 'NA', note: 'Contractor comes next week' },
      },
    });
    expect(await screen.findByText(new RegExp(ck.taskRaised('UP-CEN-00007')))).toBeTruthy();
  });

  it('saves the answers for later without sending them', async () => {
    const user = userEvent.setup();
    page();
    const traps = await screen.findByRole('group', { name: /Traps checked/ });
    await user.click(within(traps).getByRole('radio', { name: ck.answer.OK }));
    await user.click(screen.getByRole('button', { name: ck.saveDraft }));
    await waitFor(() => expect(sent('checklists-save')).toHaveLength(1));
    expect(sent('checklists-save')[0]).toMatchObject({ runId: 'r1', answers: { a: { answer: 'OK', note: '' } } });
    expect(sent('checklists-submit')).toHaveLength(0);
    expect(await screen.findByText(ck.draftSaved)).toBeTruthy();
  });

  it('lets a reviewer send it back only with a note', async () => {
    const user = userEvent.setup();
    world.canFill = false;
    world.canReview = true;
    world.run = run({
      status: 'SUBMITTED',
      answers: { a: { answer: 'OK', note: '' }, b: { answer: 'NOT_OK', note: 'Seen' }, c: { answer: 'OK', note: '' } },
      submittedBy: { uid: 'ravi', name: 'Ravi' },
      submittedAt: '2026-12-24T10:00:00Z',
      taskId: 'ck-r1',
      taskNumber: 'UP-CEN-00007',
    });
    page();
    expect(await screen.findByRole('link', { name: ck.taskLink('UP-CEN-00007') })).toBeTruthy();
    // Read only: no answers to choose.
    expect(screen.queryByRole('radio')).toBeNull();

    await user.click(screen.getByRole('button', { name: ck.sendBack }));
    expect(screen.getByText(ck.reviewNoteMissing)).toBeTruthy();
    expect(sent('checklists-review')).toHaveLength(0);

    await user.type(screen.getByLabelText(ck.reviewNote), 'Add the photo of the traps');
    await user.click(screen.getByRole('button', { name: ck.sendBack }));
    await waitFor(() => expect(sent('checklists-review')).toHaveLength(1));
    expect(sent('checklists-review')[0]).toMatchObject({ runId: 'r1', decision: 'SEND_BACK', note: 'Add the photo of the traps' });
    expect(await screen.findByText(ck.sentBackDone)).toBeTruthy();
  });
});
