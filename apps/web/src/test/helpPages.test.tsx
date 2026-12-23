import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeckMarks, TeamMember } from '../data/training';
import type { ModuleKey } from '../generated/modules';
import { paths } from '../paths';
import { hp } from '../strings/help';

// Help (the Help page, "Help for this page" in the top bar, what's new) and the Training hub (each person's decks,
// the deck viewer saving what was seen, and a branch's staff progress for those who see its staff).
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: false, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[] }> },
  off: [] as string[],
  branches: [{ id: 'cen', name: 'Central' }] as { id: string; name: string }[],
  marks: {} as Record<string, Record<string, string>>,
  mineFails: false,
  saveFails: 0,
  saved: [] as { deck: string; slides: { id: string; hash: string }[] }[],
  team: [] as unknown[],
  teamAsked: [] as (string | null)[],
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: world.branches[0] ?? null,
    myBranches: world.branches,
    branches: world.branches,
    modules: { states: Object.fromEntries(world.off.map((k) => [k, 'OFF'])), branches: {} },
    moduleState: (key: string) => (world.off.includes(key) ? 'OFF' : 'ON'),
  }),
}));
vi.mock('../data/training', () => ({
  myTraining: async () => {
    if (world.mineFails) throw new Error('offline');
    return { decks: world.marks, updatedAt: null };
  },
  markSeen: async (_org: string, deck: string, slides: { id: string; hash: string }[]) => {
    if (world.saveFails > 0) {
      world.saveFails--;
      throw new Error('offline');
    }
    world.saved.push({ deck, slides });
    return { deck, marked: slides.length, slides: {} };
  },
  teamTraining: async (_org: string, branchId: string | null) => {
    world.teamAsked.push(branchId);
    return { branchId, people: world.team };
  },
}));

const { HelpPage } = await import('../admin/help/HelpPage');
const { HelpButton } = await import('../admin/help/HelpButton');
const { TrainingPage } = await import('../admin/help/TrainingPage');
const { guidesFor } = await import('../admin/help/match');
const { moduleStateAt } = await import('../data/modules');
const { RELEASES } = await import('../admin/changelog');
const { deckOf } = await import('../help/decks');
const { GUIDES } = await import('../help/guides');
const { clear } = await import('../shared/asyncCache');

const desk = GUIDES.find((g) => g.key === 'desk')!;
const payroll = GUIDES.find((g) => g.key === 'payroll')!;
const deskDeck = deckOf(desk);
const allSeen = (key: string) => Object.fromEntries(deckOf(GUIDES.find((g) => g.key === key)!).slides.map((s) => [s.id, s.hash]));

function show(element: React.ReactNode, at: string) {
  const router = createMemoryRouter([{ path: '*', element }], { initialEntries: [at] });
  render(
    <div className="admin">
      <RouterProvider router={router} />
    </div>,
  );
  return router;
}
const guideTitles = () =>
  within(screen.getByRole('region', { name: hp.guidesHeading }))
    .queryAllByRole('heading', { level: 3 })
    .map((h) => h.textContent);

beforeEach(() => {
  cleanup();
  clear();
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
  world.off = [];
  world.branches = [{ id: 'cen', name: 'Central' }];
  world.marks = {};
  world.mineFails = false;
  world.saveFails = 0;
  world.saved = [];
  world.team = [];
  world.teamAsked = [];
});

describe('the Help page', () => {
  it('shows the guides for the person signed in, for another role, or all of them, and finds any word in them', async () => {
    const user = userEvent.setup();
    show(<HelpPage />, paths.adminHelp);
    expect(screen.getByRole('heading', { level: 1, name: hp.helpTitle })).toBeInTheDocument();
    expect(guideTitles()).toContain(desk.title);
    expect(guideTitles()).not.toContain(payroll.title);

    await user.selectOptions(screen.getByRole('combobox', { name: hp.showFor }), 'HR_ADMIN');
    expect(guideTitles()).toContain(payroll.title);
    expect(guideTitles()).not.toContain(desk.title);

    await user.selectOptions(screen.getByRole('combobox', { name: hp.showFor }), 'all');
    expect(guideTitles()).toHaveLength(GUIDES.length);
    // A word from a guide's steps, not its headings.
    await user.type(screen.getByRole('searchbox', { name: hp.search }), 'payslip');
    expect(guideTitles()).toContain(payroll.title);
    expect(guideTitles()).not.toContain(desk.title);
    expect(screen.getByRole('status')).toHaveTextContent(hp.matches(guideTitles().length));

    await user.clear(screen.getByRole('searchbox', { name: hp.search }));
    await user.type(screen.getByRole('searchbox', { name: hp.search }), 'zzzz');
    expect(guideTitles()).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent(hp.noMatch('zzzz'));
  });

  it('links each guide to its own page', async () => {
    const user = userEvent.setup();
    const router = show(<HelpPage />, paths.adminHelp);
    await user.click(screen.getByRole('link', { name: desk.title }));
    expect(router.state.location.search).toBe('?guide=desk');
    expect(screen.getByRole('heading', { level: 1, name: desk.title })).toBeInTheDocument();
  });

  it('hides a guide whose module is not in use', () => {
    world.off = ['desk'];
    show(<HelpPage />, paths.adminHelp);
    expect(guideTitles()).not.toContain(desk.title);
  });

  it('lists what is new for the roles shown, newest first, and not what is only for members', async () => {
    const user = userEvent.setup();
    show(<HelpPage />, paths.adminHelp);
    const news = () => screen.getByRole('region', { name: hp.whatsNew });
    const older = within(news()).queryByRole('button', { name: /older/ });
    if (older) await user.click(older);
    const titles = within(news())
      .getAllByRole('heading', { level: 4 })
      .map((h) => h.textContent);
    const forLib = RELEASES.filter((r) => r.for.includes('LIBRARIAN') || r.for.includes('ALL_STAFF')).map((r) => r.title);
    expect(titles).toEqual(forLib);
    const onlyHr = RELEASES.find((r) => r.for.includes('HR_ADMIN') && !r.for.includes('LIBRARIAN') && !r.for.includes('ALL_STAFF'));
    if (onlyHr) expect(titles).not.toContain(onlyHr.title);
    expect(titles).not.toContain(RELEASES.find((r) => r.for.length === 1 && r.for[0] === 'MEMBERS')?.title ?? '∅');
  });

  it('shows one guide: its steps, flow charts and tips, and a link to its slide deck while the Training hub is on', () => {
    show(<HelpPage />, paths.adminHelpGuide('desk'));
    expect(screen.getByRole('heading', { level: 1, name: desk.title })).toBeInTheDocument();
    const steps = screen.getByRole('list', { name: hp.stepsOf(desk.tasks[0].title) });
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(desk.tasks[0].steps);
    expect(screen.getByRole('list', { name: hp.flowLabel(desk.flows[0].title) })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: hp.tipsHeading })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: hp.openDeck })).toHaveAttribute('href', paths.adminTrainingDeck('desk'));
    cleanup();
    world.off = ['training'];
    show(<HelpPage />, paths.adminHelpGuide('desk'));
    expect(screen.queryByRole('link', { name: hp.openDeck })).toBeNull();
  });

  it('says so when a guide is not found', () => {
    show(<HelpPage />, paths.adminHelpGuide('nope'));
    expect(screen.getByRole('alert')).toHaveTextContent(hp.unknownGuide);
  });
});

describe('Help for this page', () => {
  it('opens the guide for the page on screen, with a link to it on the Help page', async () => {
    const user = userEvent.setup();
    show(<HelpButton />, paths.adminDesk);
    await user.click(screen.getByRole('button', { name: hp.pageHelp }));
    const dialog = screen.getByRole('dialog', { name: desk.title });
    expect(await within(dialog).findByRole('list', { name: hp.stepsOf(desk.tasks[0].title) })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: hp.openInHelp })).toHaveAttribute('href', paths.adminHelpGuide('desk'));
  });

  it('says there is no guide for a page without one, or whose module is off, and links to all of them', async () => {
    const user = userEvent.setup();
    show(<HelpButton />, '/admin/nowhere');
    await user.click(screen.getByRole('button', { name: hp.pageHelp }));
    let dialog = screen.getByRole('dialog', { name: hp.pageHelp });
    expect(dialog).toHaveTextContent(hp.pageHelpNone);
    expect(within(dialog).getByRole('link', { name: hp.allGuides })).toHaveAttribute('href', paths.adminHelp);
    cleanup();
    world.off = ['desk'];
    show(<HelpButton />, paths.adminDesk);
    await user.click(screen.getByRole('button', { name: hp.pageHelp }));
    dialog = screen.getByRole('dialog', { name: hp.pageHelp });
    expect(dialog).toHaveTextContent(hp.pageHelpNone);
  });
});

describe('the Training hub', () => {
  it('lists the decks for my roles with how far I am, a changed slide counting as not seen', async () => {
    const seen = allSeen('desk');
    const second = deskDeck.slides[1].id;
    world.marks = { desk: { ...seen, [second]: 'old' }, payroll: allSeen('payroll') };
    show(<TrainingPage />, paths.adminTraining);
    const total = deskDeck.slides.length;
    const card = (await screen.findByRole('heading', { name: desk.title })).closest('li')!;
    expect(card).toHaveTextContent(hp.deckProgress(total - 1, total));
    expect(card).toHaveTextContent(hp.deckChanged(1));
    expect(within(card).getByRole('progressbar', { name: hp.progressLabel(desk.title) })).toHaveAttribute('value', String(total - 1));
    expect(within(card).getByRole('link', { name: `${hp.deckContinue}: ${desk.title}` })).toHaveAttribute('href', paths.adminTrainingDeck('desk'));
    // Payroll is not a Librarian's deck: it is among the other decks, finished.
    expect(screen.queryByRole('heading', { name: payroll.title })).toBeNull();
    const mine = guidesFor({ roles: ['LIBRARIAN'], perms: new Set() }).length;
    expect(screen.getByText(hp.myProgress(0, mine))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('tab', { name: new RegExp(hp.tabOthers) }));
    const other = screen.getByRole('heading', { name: payroll.title }).closest('li')!;
    expect(other).toHaveTextContent(hp.deckDone);
    // Managers only.
    expect(screen.queryByRole('tab', { name: hp.tabStaff })).toBeNull();
  });

  it('still lists the decks when progress cannot be read', async () => {
    world.mineFails = true;
    show(<TrainingPage />, paths.adminTraining);
    expect(await screen.findByText(hp.progressFailed)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: desk.title })).toBeInTheDocument();
  });

  it('opens a deck at the first slide not seen, moves with the buttons and arrow keys, and saves what was seen', async () => {
    const user = userEvent.setup();
    world.marks = { desk: { intro: deskDeck.slides[0].hash } };
    show(<TrainingPage />, paths.adminTrainingDeck('desk'));
    const n = deskDeck.slides.length;
    expect(await screen.findByText(hp.slideOf(2, n))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: deskDeck.slides[1].title })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: hp.next }));
    expect(screen.getByText(hp.slideOf(3, n))).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByText(hp.slideOf(2, n))).toBeInTheDocument();
    // Seen on the way past.
    expect(screen.getByText(hp.slideSeen)).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    for (let i = 3; i < n; i++) await user.click(screen.getByRole('button', { name: hp.next }));
    expect(screen.getByText(hp.slideOf(n, n))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: hp.finish }));
    expect(screen.getByText(hp.deckFinished(desk.title))).toBeInTheDocument();
    await waitFor(() => expect(world.saved.length).toBeGreaterThan(0));
    const marked = Object.fromEntries(world.saved.flatMap((s) => s.slides.map((x) => [x.id, x.hash])));
    expect(world.saved.every((s) => s.deck === 'desk')).toBe(true);
    // Every slide but the one seen before, each with the hash it has now.
    expect(marked).toEqual(Object.fromEntries(deskDeck.slides.slice(1).map((s) => [s.id, s.hash])));
  });

  it('marks a changed slide, keeps a mark that could not be saved and saves it with the next', async () => {
    const user = userEvent.setup();
    world.marks = { desk: { ...allSeen('desk'), [deskDeck.slides[0].id]: 'old' } };
    world.saveFails = 1;
    show(<TrainingPage />, paths.adminTrainingDeck('desk'));
    // Everything else is seen: it opens on the changed slide.
    expect(await screen.findByText(hp.slideChanged)).toBeInTheDocument();
    expect(screen.getByText(hp.slideOf(1, deskDeck.slides.length))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: hp.next }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1700));
    });
    expect(await screen.findByText(hp.savedFailed)).toBeInTheDocument();
    expect(world.saved).toEqual([]);
    // The next move (here back) tries again the mark that failed; the second slide was seen as it is, so isn't sent.
    await user.click(screen.getByRole('button', { name: hp.previous }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1700));
    });
    await waitFor(() => expect(world.saved).toEqual([{ deck: 'desk', slides: [{ id: 'intro', hash: deskDeck.slides[0].hash }] }]));
    expect(screen.queryByText(hp.savedFailed)).toBeNull();
  });

  it('shows a manager how far each person at the branch is through the decks for their roles', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['cen'] } } };
    const lata: TeamMember = { uid: 'u2', name: 'Lata', roles: ['LIBRARIAN'], perms: [], allBranches: false, decks: { desk: allSeen('desk') } as DeckMarks, updatedAt: '2026-12-17T10:00:00Z' };
    const ravi: TeamMember = { uid: 'u3', name: 'Ravi', roles: [], perms: ['books.view', 'copies.manage'], allBranches: false, decks: {}, updatedAt: null };
    world.team = [lata, ravi];
    show(<TrainingPage />, paths.adminTraining);
    await user.click(await screen.findByRole('tab', { name: hp.tabStaff }));
    const lataRow = (await screen.findByRole('rowheader', { name: 'Lata' })).closest('tr')!;
    expect(world.teamAsked).toEqual(['cen']);
    // The decks as the switches have them at the branch: new modules (the reports, the daily summary) are Off there.
    const atCentral = (key: ModuleKey) => moduleStateAt({ states: {}, branches: {} }, key, 'cen');
    const decks = guidesFor({ roles: ['LIBRARIAN'], perms: new Set() }, atCentral);
    expect(decks.map((e) => e.key)).not.toContain('reports');
    expect(lataRow).toHaveTextContent(`1 / ${decks.length}`);
    expect(within(lataRow).getByText('Librarian')).toBeInTheDocument();
    const raviRow = screen.getByRole('rowheader', { name: 'Ravi' }).closest('tr')!;
    expect(raviRow).toHaveTextContent(hp.rolesOwn);
    expect(raviRow).toHaveTextContent(hp.never);
    // A role of the organization's own: the decks for the pages it opens.
    await user.click(
      within(raviRow)
        .getByText(/\(.*\)/, { selector: '.sr-only' })
        .closest('summary')!,
    );
    expect(within(raviRow).getByRole('list', { name: hp.personDecks('Ravi') })).toHaveTextContent('Catalogue');
  });

  it('offers head office to a manager with every branch', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['HR'], b: ['*'] } } };
    world.branches = [
      { id: 'cen', name: 'Central' },
      { id: 'nth', name: 'North' },
    ];
    show(<TrainingPage />, paths.adminTraining);
    await user.click(await screen.findByRole('tab', { name: hp.tabStaff }));
    await screen.findByText(hp.staffEmpty);
    await user.selectOptions(screen.getByRole('combobox', { name: hp.staffBranch }), '*');
    await waitFor(() => expect(world.teamAsked).toEqual(['cen', null]));
  });
});
