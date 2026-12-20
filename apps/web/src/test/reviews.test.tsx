import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mondayOf, overdue, type ReviewList, type ReviewWeek, type WeekFigures } from '../data/reviews';
import { clear as clearCache } from '../shared/asyncCache';
import { rv } from '../strings/reviews';

// Weekly branch reviews (docs/REVIEWS.md): the weeks to choose from, the agenda the figures suggest, starting, saving
// with the version shown, closing, and action points with an owner and a due date.
const world = vi.hoisted(() => ({ list: null as unknown, week: null as unknown, ask: true }));
const calls = vi.hoisted(() => ({
  get: vi.fn(),
  start: vi.fn(),
  save: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
  refresh: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  done: vi.fn(),
  setBranch: vi.fn(),
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } }, user: { uid: 'u1' } }) }));
const branch = { id: 'cen', name: 'Central', status: 'ACTIVE' };
const north = { id: 'nor', name: 'North', status: 'ACTIVE' };
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'Corp' },
    branch,
    branches: [branch, north],
    myBranches: [branch, north],
    branchesLoading: false,
    setBranchId: calls.setBranch,
    branchName: () => 'Central',
  }),
}));
vi.mock('../shared/askHost', () => ({ confirmAsk: async () => world.ask }));
vi.mock('../data/reviews', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/reviews')>()),
  listReviews: async () => world.list,
  getReview: async (...args: unknown[]) => {
    calls.get(...args);
    return world.week;
  },
  startReview: calls.start,
  saveReview: calls.save,
  closeReview: calls.close,
  reopenReview: calls.reopen,
  refreshFigures: calls.refresh,
  addAction: calls.add,
  updateAction: calls.update,
  setActionDone: calls.done,
}));

const { figureRows, ReviewsPage, startingAgenda, weekChoices } = await import('../admin/reviews/ReviewsPage');

const figures = (over: Partial<WeekFigures> = {}): WeekFigures => ({
  members: { joined: 4, renewalsDue: 6, renewed: 5 },
  endingNextWeek: 3,
  lending: { issued: 40, returned: 38, exchanges: 12 },
  reservations: { waiting: 2, holds: 1 },
  payments: null,
  deliveries: null,
  attendance: null,
  ...over,
});

const list = (over: Partial<ReviewList> = {}): ReviewList => ({ thisWeek: '2026-12-14', reviews: [{ week: '2026-12-07', status: 'CLOSED', closedAt: 1 }], openActions: 2, overdueActions: 1, ...over });

const week = (over: Partial<ReviewWeek> = {}): ReviewWeek => ({
  week: '2026-12-14',
  thisWeek: '2026-12-14',
  branch: { id: 'cen', name: 'Central' },
  review: { status: 'OPEN', agenda: [], minutes: '', attendees: '', version: 2, complete: false, figuresAt: Date.parse('2026-12-16T05:00:00Z'), closedAt: null },
  sees: { members: true, lending: true, reservations: true, payments: false, deliveries: true, attendance: true },
  figures: { week: figures(), previous: figures({ lending: { issued: 60, returned: 50, exchanges: 10 } }) },
  suggested: [
    { key: 'issuesDown', value: 40, previous: 60 },
    { key: 'endingNextWeek', value: 3 },
  ],
  actions: [
    { id: 'a1', text: 'Call members whose plans end', owner: { uid: 'u2', name: 'Ravi' }, dueOn: '2026-12-10', status: 'OPEN', raisedWeek: '2026-12-07', doneWeek: null, note: '' },
    { id: 'a2', text: 'Tidy the picture books', owner: { uid: null, name: 'Volunteer' }, dueOn: '2026-12-20', status: 'DONE', raisedWeek: '2026-12-07', doneWeek: '2026-12-14', note: '' },
  ],
  people: [
    { uid: 'u1', name: 'Asha' },
    { uid: 'u2', name: 'Ravi' },
  ],
  ...over,
});

const show = (path = '/admin/reviews') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ReviewsPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  cleanup();
  clearCache();
  world.list = list();
  world.week = week();
  world.ask = true;
  for (const c of Object.values(calls)) c.mockReset();
  for (const c of [calls.start, calls.save, calls.close, calls.reopen, calls.refresh, calls.add, calls.update, calls.done]) c.mockResolvedValue({ version: 3 });
});

describe('weeks and the agenda', () => {
  it('lists the latest twelve weeks and any older one with a review, newest first, saying which is this week and which are closed', () => {
    const choices = weekChoices(
      list({
        reviews: [
          { week: '2026-06-01', status: 'OPEN', closedAt: null },
          { week: '2026-12-07', status: 'CLOSED', closedAt: 1 },
        ],
      }),
    );
    expect(choices).toHaveLength(13);
    expect(choices[0]).toEqual({ value: '2026-12-14', label: expect.stringContaining(rv.thisWeek) });
    expect(choices[1].label).toContain(rv.closedMark);
    expect(choices[12]).toEqual({ value: '2026-06-01', label: expect.stringContaining(rv.openMark) });
  });

  it('finds the Monday of any day, and marks an action point overdue once its day has passed', () => {
    expect(mondayOf('2026-12-18')).toBe('2026-12-14');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
    expect(overdue({ status: 'OPEN', dueOn: '2026-12-17' }, '2026-12-18')).toBe(true);
    expect(overdue({ status: 'OPEN', dueOn: '2026-12-18' }, '2026-12-18')).toBe(false);
    expect(overdue({ status: 'DONE', dueOn: '2026-12-01' }, '2026-12-18')).toBe(false);
  });

  it('starts the agenda from the suggestions and the action points still to do', () => {
    expect(startingAgenda([{ key: 'issuesDown', value: 40, previous: 60 }], 2)).toEqual([
      { text: rv.suggestion.issuesDown(40, 60), done: false },
      { text: rv.carriedOver(2), done: false },
    ]);
    expect(startingAgenda([], 0)).toEqual([]);
  });

  it('shows only the parts of the figures there are, the week before beside each', () => {
    const parts = figureRows(figures(), null);
    expect(parts.map((p) => p.title)).toEqual([rv.part.members, rv.part.lending, rv.part.reservations]);
    expect(parts[0].rows.map((r) => r.label)).toContain(rv.row.endingNextWeek);
    expect(parts[1].rows[0]).toEqual({ label: rv.row.issued, now: 40, before: null });
  });

  it('gives no week before for what is counted as it stands (reservations, memberships ending next week)', () => {
    const before = figures({ endingNextWeek: 9, reservations: { waiting: 7, holds: 5 } });
    const parts = figureRows(figures(), before);
    const row = (label: string) => parts.flatMap((p) => p.rows).find((r) => r.label === label)!;
    expect([rv.row.endingNextWeek, rv.row.waiting, rv.row.holds].map((l) => row(l).before)).toEqual([null, null, null]);
    expect(row(rv.row.issued).before).toBe(40);
  });
});

describe('the review page', () => {
  it('offers to start a week that has no review, and starts it', async () => {
    world.week = week({ review: null, figures: null, suggested: [], actions: [] });
    show();
    expect(await screen.findByText(rv.notStarted)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: rv.start }));
    await waitFor(() => expect(calls.start).toHaveBeenCalledWith('corp', 'cen', '2026-12-14'));
  });

  it("opens the week a notice links to, at the link's branch", async () => {
    show('/admin/reviews?branch=cen&week=2026-12-09');
    await waitFor(() => expect(calls.get).toHaveBeenCalledWith('corp', 'cen', '2026-12-07'));
    expect(calls.setBranch).not.toHaveBeenCalled();
  });

  it("moves to the link's branch once, so choosing another branch afterwards sticks", async () => {
    const page = () => (
      <MemoryRouter initialEntries={['/admin/reviews?branch=nor&week=2026-12-09']}>
        <ReviewsPage />
      </MemoryRouter>
    );
    const { rerender } = render(page());
    await waitFor(() => expect(calls.setBranch).toHaveBeenCalledWith('nor'));
    // The person then works at Central again (the top bar's choice): the page drawn again leaves it there.
    rerender(page());
    rerender(page());
    expect(calls.setBranch.mock.calls).toEqual([['nor']]);
  });

  it("shows the week's figures and suggestions, and saves the agenda they start with, with the version shown", async () => {
    show();
    expect(await screen.findByRole('table', { name: rv.figures })).toBeTruthy();
    expect(screen.getByText(rv.notShown)).toBeTruthy();
    expect(screen.getByText(rv.standingNote)).toBeTruthy();
    expect(screen.getAllByText(rv.suggestion.issuesDown(40, 60)).length).toBeGreaterThan(0);
    const items = screen.getAllByLabelText(/^Agenda item \d+$/) as HTMLInputElement[];
    expect(items.map((i) => i.value)).toEqual([rv.suggestion.issuesDown(40, 60), rv.suggestion.endingNextWeek(3), rv.carriedOver(1)]);
    await userEvent.click(screen.getByRole('checkbox', { name: rv.agendaDone(1) }));
    await userEvent.type(screen.getByLabelText(rv.attendees, { exact: false }), 'Asha, Ravi');
    await userEvent.type(screen.getByLabelText(rv.minutes, { exact: false }), 'Talked about the dip.');
    await userEvent.click(screen.getByRole('button', { name: rv.save }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1));
    const [orgId, branchId, w, body] = calls.save.mock.calls[0];
    expect([orgId, branchId, w]).toEqual(['corp', 'cen', '2026-12-14']);
    expect(body).toEqual({
      version: 2,
      agenda: [
        { text: rv.suggestion.issuesDown(40, 60), done: true },
        { text: rv.suggestion.endingNextWeek(3), done: false },
        { text: rv.carriedOver(1), done: false },
      ],
      minutes: 'Talked about the dip.',
      attendees: 'Asha, Ravi',
    });
  });

  it('closes the review once asked, and shows a closed one without anything to change', async () => {
    show();
    await userEvent.click(await screen.findByRole('button', { name: rv.close }));
    await waitFor(() => expect(calls.close).toHaveBeenCalledWith('corp', 'cen', '2026-12-14', 2));
    cleanup();
    world.week = week({ review: { ...week().review!, status: 'CLOSED', agenda: [{ text: 'Shelves', done: true }], closedAt: 5 } });
    show();
    expect(await screen.findByText('Shelves')).toBeTruthy();
    expect(screen.queryByRole('button', { name: rv.save })).toBeNull();
    expect(screen.queryByRole('button', { name: rv.addAction })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: rv.reopen }));
    await waitFor(() => expect(calls.reopen).toHaveBeenCalledWith('corp', 'cen', '2026-12-14', 2));
  });

  it('lists the action points, marks the overdue ones, and marks one done', async () => {
    show();
    const row = (await screen.findByText('Call members whose plans end')).closest('tr')!;
    expect(within(row).getByText(rv.overdue)).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: rv.markDone }));
    await waitFor(() => expect(calls.done).toHaveBeenCalledWith('corp', 'a1', true));
    const done = screen.getByText('Tidy the picture books').closest('tr')!;
    expect(within(done).getByRole('button', { name: rv.markUndone })).toBeTruthy();
  });

  it('adds an action point for someone on the staff, or someone named', async () => {
    show();
    await userEvent.click(await screen.findByRole('button', { name: new RegExp(rv.addAction) }));
    let dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(rv.actionText), 'Order more picture books');
    await userEvent.selectOptions(within(dialog).getByLabelText(rv.owner), 'u2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.add).toHaveBeenCalledWith('corp', 'cen', '2026-12-14', { text: 'Order more picture books', ownerUid: 'u2', ownerName: '', dueOn: '2026-12-21' }));

    await userEvent.click(await screen.findByRole('button', { name: new RegExp(rv.addAction) }));
    dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(rv.actionText), 'Paint the reading corner');
    await userEvent.selectOptions(within(dialog).getByLabelText(rv.owner), '');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    // Someone else needs a name.
    expect(calls.add).toHaveBeenCalledTimes(1);
    await userEvent.type(within(dialog).getByLabelText(rv.ownerName), 'Volunteer');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.add).toHaveBeenLastCalledWith('corp', 'cen', '2026-12-14', expect.objectContaining({ ownerUid: null, ownerName: 'Volunteer' })));
  });
});
