import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnswerableForm, FormSummary, Results } from '../data/feedback';
import { addTallies, average, feedbackPageUrl, filledAnswers, missingAnswers } from '../data/feedback';
import type { Membership } from '../data/me';
import { clear as clearCache } from '../shared/asyncCache';
import { t } from '../strings';
import { fb } from '../strings/feedback';
import { mt } from '../strings/member';

// Feedback forms (docs/FEEDBACK.md): the list and its moves, the editor's checks and what it sends, a form's results
// and their export, the QR posters, and a member answering on the home page.
const world = vi.hoisted(() => ({
  forms: [] as unknown[],
  results: null as unknown,
  ask: true,
  pages: {} as Record<string, { rows: unknown[]; next: string | null }[]>,
}));
const calls = vi.hoisted(() => ({
  save: vi.fn(),
  publish: vi.fn(),
  close: vi.fn(),
  mine: vi.fn(),
  answer: vi.fn(),
  asked: vi.fn(),
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ claims: { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['cen', 'nor'] } } }, user: { uid: 'u1', displayName: 'Asha Rao', email: 'asha@example.com' } }),
}));
const org = { id: 'corp', name: 'Corp Libraries', branding: { color: '#225588', logoUrl: null, shortName: 'Corp' } };
const branches = [
  { id: 'cen', name: 'Central', status: 'ACTIVE', contact: { phone: '98765 43210', email: '' }, address: { city: 'Pune' } },
  { id: 'nor', name: 'North', status: 'ACTIVE', contact: { phone: '020 2345 6789', email: '' }, address: { city: 'Pune' } },
];
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org, branches, myBranches: branches, branch: branches[0], branchesLoading: false, branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id }),
}));
vi.mock('../shared/askHost', () => ({
  confirmAsk: async (o: unknown) => {
    calls.asked(o);
    return world.ask;
  },
}));
vi.mock('../data/feedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/feedback')>()),
  listForms: async () => world.forms,
  formResults: async () => world.results,
  responsesPage: async (_o: string, _f: string, branchId: string, cursor: string | null) => world.pages[branchId][cursor === null ? 0 : Number(cursor)],
  saveForm: calls.save,
  publishForm: calls.publish,
  closeForm: calls.close,
  myFeedback: calls.mine,
  answerFeedback: calls.answer,
}));

vi.mock('../data/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/me')>()),
  loadJoinOptions: async () => ({
    organizations: [
      {
        orgId: 'corp',
        orgName: 'Corp Libraries',
        branches: [
          { id: 'cen', name: 'Central', code: 'CEN', city: 'Pune' },
          { id: 'nor', name: 'North', code: 'NOR', city: 'Pune' },
        ],
      },
    ],
  }),
}));
vi.mock('../member/memberData', () => ({ useMemberData: () => ({ overview: { reload: () => undefined }, select: () => undefined }) }));

const { FeedbackPage } = await import('../admin/feedback/FeedbackPage');
const { FeedbackResultsPage, buildExport } = await import('../admin/feedback/FeedbackResults');
const { joinUrl, posterBrand, posterTarget, PostersPage, STORIES_BRAND } = await import('../admin/feedback/Posters');
const { FeedbackForms, feedbackOn } = await import('../member/Feedback');
const { JoinMembership } = await import('../member/JoinMembership');

const summary = (over: Partial<FormSummary> = {}): FormSummary => ({
  id: 'f1',
  title: 'How was your visit?',
  status: 'DRAFT',
  open: false,
  audience: 'ANYONE',
  closesOn: null,
  branchIds: ['cen'],
  questions: 2,
  answers: 0,
  canEdit: true,
  version: 3,
  updatedAt: null,
  ...over,
});

const results = (over: Partial<Results['form']> = {}): Results => ({
  form: {
    id: 'f1',
    title: 'How was your visit?',
    intro: '',
    audience: 'ANYONE',
    closesOn: null,
    branchIds: ['cen', 'nor'],
    status: 'PUBLISHED',
    open: true,
    version: 4,
    canEdit: true,
    publishedAt: null,
    questions: [
      { key: 'q1', kind: 'RATING', label: 'How was the service?', required: true, options: [] },
      { key: 'q2', kind: 'CHOICE', label: 'How did you hear of us?', required: false, options: ['A friend', 'The website'] },
      { key: 'q3', kind: 'TEXT', label: 'Anything else?', required: false, options: [] },
    ],
    ...over,
  },
  branches: [
    { branchId: 'cen', tally: { responses: 3, ratings: { q1: { n: 3, sum: 12, c5: 1, c4: 1, c3: 1 } }, choices: { q2: { o0: 2, o1: 1 } }, texts: { q3: 1 } } },
    { branchId: 'nor', tally: { responses: 1, ratings: { q1: { n: 1, sum: 2, c2: 1 } }, choices: { q2: { o1: 1 } }, texts: {} } },
  ],
  comments: [{ branchId: 'cen', source: 'VISITOR', day: '2026-12-17', texts: [{ key: 'q3', text: 'Lovely <b>staff</b>' }] }],
});

const member = (over: Partial<Membership['branch']> = {}) =>
  ({
    orgId: 'corp',
    memberId: 'm1',
    member: { status: 'ACTIVE' },
    branch: { id: 'cen', name: 'Central', modules: { reservations: true, deliveries: true, onlinePayments: true, feedback: true }, ...over },
  }) as unknown as Membership;

beforeEach(() => {
  cleanup();
  clearCache();
  world.forms = [summary()];
  world.results = results();
  world.ask = true;
  for (const c of Object.values(calls)) c.mockReset();
  calls.save.mockResolvedValue({ formId: 'f9', version: 1 });
  calls.publish.mockResolvedValue({ status: 'PUBLISHED', version: 4 });
  calls.close.mockResolvedValue({ status: 'CLOSED', version: 4 });
});

describe('the arithmetic of results', () => {
  it('averages a rating to one decimal, and adds branches together', () => {
    expect(average(undefined)).toBeNull();
    expect(average({ n: 0, sum: 0 })).toBeNull();
    expect(average({ n: 3, sum: 13 })).toBe(4.3);
    const all = addTallies(results().branches.map((b) => b.tally));
    expect(all.responses).toBe(4);
    expect(all.ratings.q1).toMatchObject({ n: 4, sum: 14, c5: 1, c2: 1 });
    expect(all.choices.q2).toEqual({ o0: 2, o1: 2 });
    expect(all.texts.q3).toBe(1);
  });

  it('sends only real answers, and names the required questions left blank', () => {
    const qs = results().form.questions;
    expect(filledAnswers({ q1: 4, q2: '', q3: '  ' })).toEqual({ q1: 4 });
    expect(missingAnswers(qs, { q3: 'hi' })).toEqual(['q1']);
    expect(missingAnswers(qs, { q1: 5 })).toEqual([]);
  });

  it("links a branch's feedback page with the organization and the branch in its address", () => {
    expect(feedbackPageUrl('https://storiesforall.in', 'corp', 'b 1')).toBe('https://storiesforall.in/feedback?o=corp&b=b%201');
  });
});

describe('the forms list', () => {
  it('lists the forms with their status, and publishes one once asked, with the version it showed', async () => {
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    const row = (await screen.findByRole('link', { name: 'How was your visit?' })).closest('tr')!;
    expect(within(row).getByText(fb.status.DRAFT)).toBeTruthy();
    expect(within(row).getByText(fb.audienceShort.ANYONE)).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: fb.publish }));
    expect(calls.asked).toHaveBeenCalledWith(expect.objectContaining({ title: fb.publishAsk }));
    await waitFor(() => expect(calls.publish).toHaveBeenCalledWith('corp', 'f1', 3));
    expect(await screen.findByText(fb.published('How was your visit?'))).toBeTruthy();
  });

  it('does nothing when the question is answered no, and closes a published form', async () => {
    world.forms = [summary({ status: 'PUBLISHED', open: true })];
    world.ask = false;
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: fb.close }));
    expect(calls.close).not.toHaveBeenCalled();
    world.ask = true;
    await userEvent.click(screen.getByRole('button', { name: fb.close }));
    await waitFor(() => expect(calls.close).toHaveBeenCalledWith('corp', 'f1', 3));
  });

  it("offers only results and Copy for a form with a branch the person doesn't manage", async () => {
    world.forms = [summary({ canEdit: false })];
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    const row = (await screen.findByRole('link', { name: 'How was your visit?' })).closest('tr')!;
    expect(within(row).queryByRole('button', { name: fb.edit })).toBeNull();
    expect(within(row).queryByRole('button', { name: fb.publish })).toBeNull();
    expect(within(row).getByRole('button', { name: fb.copy })).toBeTruthy();
    expect(screen.getByText(fb.onlyYours)).toBeTruthy();
  });
});

describe('the editor', () => {
  it('checks the title, the branches and a choice question before sending, then sends the questions in order', async () => {
    world.forms = [];
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: fb.newForm }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    expect(calls.save).not.toHaveBeenCalled();
    expect(within(dialog).getByText(fb.needBranch)).toBeTruthy();

    await userEvent.type(within(dialog).getByLabelText(fb.title, { exact: false }), 'Our new shelves');
    await userEvent.click(within(dialog).getByLabelText('Central'));
    await userEvent.type(within(dialog).getByLabelText(fb.questionLabel), 'How easy is it to find a book?');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.addQuestion }));
    await userEvent.selectOptions(within(dialog).getByLabelText(`${fb.questionN(2)}: ${fb.questionKind}`), 'CHOICE');
    const labels = within(dialog).getAllByLabelText(fb.questionLabel);
    await userEvent.type(labels[1], 'Which shelf do you visit first?');
    await userEvent.type(within(dialog).getByLabelText(fb.options, { exact: false }), 'Picture books');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    // One option is not a choice.
    expect(calls.save).not.toHaveBeenCalled();
    expect(within(dialog).getAllByText(fb.optionsHint).length).toBeGreaterThan(1);
    await userEvent.type(within(dialog).getByLabelText(fb.options, { exact: false }), '\nNovels\n\n');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1));
    const [orgId, body, existing] = calls.save.mock.calls[0];
    expect(orgId).toBe('corp');
    expect(existing).toBeUndefined();
    expect(body).toEqual({
      title: 'Our new shelves',
      intro: '',
      audience: 'ANYONE',
      closesOn: null,
      branchIds: ['cen'],
      questions: [
        { kind: 'RATING', label: 'How easy is it to find a book?', required: true, options: [] },
        { kind: 'CHOICE', label: 'Which shelf do you visit first?', required: true, options: ['Picture books', 'Novels'] },
      ],
    });
  });

  it("keeps a published form's questions as they are, and sends its version", async () => {
    world.forms = [summary({ status: 'PUBLISHED', open: true })];
    world.results = results();
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: fb.edit }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(fb.locked)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: fb.addQuestion })).toBeNull();
    await userEvent.clear(within(dialog).getByLabelText(fb.title, { exact: false }));
    await userEvent.type(within(dialog).getByLabelText(fb.title, { exact: false }), 'How was your visit today?');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1));
    const [, body, existing] = calls.save.mock.calls[0];
    expect(existing).toEqual({ formId: 'f1', version: 4 });
    expect(body.title).toBe('How was your visit today?');
    expect(body.questions.map((q: { label: string }) => q.label)).toEqual(['How was the service?', 'How did you hear of us?', 'Anything else?']);
    expect(body.questions[0]).not.toHaveProperty('key');
  });

  it('lets a form whose last day has passed be corrected without moving that day, but not given another day gone', async () => {
    world.forms = [summary({ status: 'CLOSED', closesOn: '2025-01-31' })];
    world.results = results({ status: 'CLOSED', open: false, closesOn: '2025-01-31' });
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: fb.edit }));
    const dialog = await screen.findByRole('dialog');
    const lastDay = within(dialog).getByLabelText(fb.closesOn, { exact: false });
    expect((lastDay as HTMLInputElement).value).toBe('2025-01-31');
    fireEvent.change(lastDay, { target: { value: '2025-02-01' } });
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    expect(calls.save).not.toHaveBeenCalled();
    expect(within(dialog).getByText(fb.lastDayPassed)).toBeTruthy();
    // Back to the day it had, the title can be corrected (the server allows an unchanged last day, too).
    fireEvent.change(lastDay, { target: { value: '2025-01-31' } });
    await userEvent.clear(within(dialog).getByLabelText(fb.title, { exact: false }));
    await userEvent.type(within(dialog).getByLabelText(fb.title, { exact: false }), 'How was your visit last year?');
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1));
    expect(calls.save.mock.calls[0][1]).toMatchObject({ title: 'How was your visit last year?', closesOn: '2025-01-31' });
  });

  it('starts a copy as a new draft with the same questions and "(copy)" in its title', async () => {
    world.forms = [summary({ status: 'CLOSED' })];
    render(
      <MemoryRouter>
        <FeedbackPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: fb.copy }));
    const dialog = await screen.findByRole('dialog', { name: fb.editorCopy });
    expect((within(dialog).getByLabelText(fb.title, { exact: false }) as HTMLInputElement).value).toBe(fb.copyTitle('How was your visit?'));
    expect(within(dialog).getAllByLabelText(fb.questionLabel)).toHaveLength(3);
    await userEvent.click(within(dialog).getByRole('button', { name: fb.save }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1));
    expect(calls.save.mock.calls[0][2]).toBeUndefined();
  });
});

describe("a form's results", () => {
  const show = () =>
    render(
      <MemoryRouter initialEntries={['/ops/feedback/f1']}>
        <FeedbackResultsPage />
      </MemoryRouter>,
    );

  it('shows the averages, the spread, the choices and the written answers as text', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'How was your visit?' })).toBeTruthy();
    expect(screen.getByText(fb.answers(4))).toBeTruthy();
    expect(screen.getByText(fb.average(3.5))).toBeTruthy();
    const choices = screen.getByRole('table', { name: 'How did you hear of us?' });
    expect(within(choices).getByRole('row', { name: /A friend 2 50%/ })).toBeTruthy();
    // What a visitor wrote shows as they wrote it, never as markup.
    expect(screen.getByText('Lovely <b>staff</b>')).toBeTruthy();
  });

  it('shares the form with a link and a poster for each branch', async () => {
    show();
    const links = await screen.findAllByRole('link', { name: new RegExp(fb.openLink) });
    expect(links.map((l) => l.getAttribute('href'))).toEqual([expect.stringMatching(/\/feedback\?o=corp&b=cen$/), expect.stringMatching(/\/feedback\?o=corp&b=nor$/)]);
    const poster = screen.getAllByRole('link', { name: new RegExp(fb.makePoster) })[0];
    expect(poster.getAttribute('href')).toBe('/ops/posters?kind=feedback&branch=cen');
  });

  it('says how members answer a form only for members', async () => {
    world.results = results({ audience: 'MEMBERS' });
    show();
    expect(await screen.findByText(fb.shareMembersOnly)).toBeTruthy();
  });

  it('exports every answer of every branch shown, page after page, one column per question', async () => {
    world.pages = {
      cen: [
        { rows: [{ branchId: 'cen', source: 'VISITOR', day: '2026-12-17', answers: { q1: 5, q3: 'Great' } }], next: '1' },
        { rows: [{ branchId: 'cen', source: 'MEMBER', day: '2026-12-16', answers: { q1: 3, q2: 'A friend' } }], next: null },
      ],
      nor: [{ rows: [{ branchId: 'nor', source: 'VISITOR', day: '2026-12-15', answers: { q1: 2 } }], next: null }],
    };
    const data = await buildExport('corp', results(), (id) => (id === 'cen' ? 'Central' : 'North'));
    expect(data.capped).toBe(false);
    expect(data.baseName).toMatch(/^feedback-how-was-your-visit-\d{4}-\d{2}-\d{2}$/);
    expect(data.sheet.rows).toEqual([
      [fb.colBranch, fb.colDate, fb.colFrom, 'How was the service?', 'How did you hear of us?', 'Anything else?'],
      ['Central', '2026-12-17', fb.fromVisitor, 5, '', 'Great'],
      ['Central', '2026-12-16', fb.fromMember, 3, 'A friend', ''],
      ['North', '2026-12-15', fb.fromVisitor, 2, '', ''],
    ]);
  });
});

describe('QR posters', () => {
  it("wears the organization's colour and name, and the Stories look where it has none", () => {
    expect(posterBrand({ name: 'Corp Libraries', branding: { color: '#225588', shortName: 'Corp', logoUrl: 'https://x/logo.png' } })).toMatchObject({
      color: '#225588',
      name: 'Corp',
      logoUrl: 'https://x/logo.png',
    });
    expect(posterBrand({ name: 'Corp Libraries', branding: null })).toMatchObject({ color: STORIES_BRAND.color, name: 'Corp Libraries', logoUrl: STORIES_BRAND.logoUrl });
    expect(posterBrand({ name: '', branding: { color: 'red' } })).toMatchObject({ color: STORIES_BRAND.color, name: STORIES_BRAND.name });
  });

  it('opens sign-up with the branch chosen, the feedback page, or a chat with the branch', () => {
    const join = new URL(joinUrl('https://storiesforall.in/account', 'corp', 'cen'));
    expect(join.pathname).toBe('/account/sign-in');
    expect(join.searchParams.get('create')).toBe('1');
    expect(join.searchParams.get('next')).toBe('/membership?org=corp&branch=cen');
    expect(posterTarget('feedback', 'corp', 'cen', '')).toMatch(/\/feedback\?o=corp&b=cen$/);
    expect(posterTarget('contact', 'corp', 'cen', '98765 43210')).toBe('https://wa.me/919876543210');
    // A landline is called; no number, no code.
    expect(posterTarget('contact', 'corp', 'cen', '020 2345 6789')).toBe('tel:+912023456789');
    expect(posterTarget('contact', 'corp', 'cen', '  ')).toBeNull();
  });

  it('starts from the kind and branch in its address, says when no form for everyone is open, and prints the poster alone', async () => {
    world.forms = [summary({ audience: 'MEMBERS', status: 'PUBLISHED', open: true })];
    render(
      <MemoryRouter initialEntries={['/ops/posters?kind=feedback&branch=nor']}>
        <PostersPage />
      </MemoryRouter>,
    );
    expect((screen.getByLabelText(fb.posterKind) as HTMLSelectElement).value).toBe('feedback');
    expect((screen.getByLabelText(fb.colBranch) as HTMLSelectElement).value).toBe('nor');
    expect(screen.getByRole('heading', { level: 2, name: fb.feedbackHeadline })).toBeTruthy();
    expect(await screen.findByText(fb.noFeedbackForm)).toBeTruthy();
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      expect(document.body.classList.contains('printing-poster')).toBe(true);
      expect(document.head.querySelector('style')?.textContent).toContain('size: A4 portrait');
    });
    await userEvent.click(screen.getByRole('button', { name: new RegExp(fb.print) }));
    expect(print).toHaveBeenCalled();
    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.classList.contains('printing-poster')).toBe(false);
    print.mockRestore();
  });

  it('a "Scan to join" link opens sign-up with its branch chosen, if that branch takes new members', async () => {
    const branchShown = async (search: string) => {
      cleanup();
      window.history.replaceState(null, '', `/membership${search}`);
      render(<JoinMembership />);
      return ((await screen.findByLabelText(t.meJoinBranch)) as HTMLSelectElement).value;
    };
    expect(await branchShown('?org=corp&branch=nor')).toBe('nor');
    // A branch that no longer takes members is not chosen for them: they pick one.
    expect(await branchShown('?org=corp&branch=gone')).toBe('');
    window.history.replaceState(null, '', '/');
  });

  it("uses the branch's number for the contact poster, and says when it has none", async () => {
    render(
      <MemoryRouter initialEntries={['/ops/posters?kind=contact&branch=cen']}>
        <PostersPage />
      </MemoryRouter>,
    );
    expect(screen.getByText(fb.call('98765 43210'))).toBeTruthy();
    await userEvent.clear(screen.getByLabelText(fb.whatsapp));
    expect(screen.getByText(fb.noPhone)).toBeTruthy();
  });
});

describe('a member answering', () => {
  const form: AnswerableForm = { id: 'f1', title: 'How was your visit?', intro: '', closesOn: null, questions: results().form.questions, answered: false };

  it('shows only where the home branch has Feedback on', () => {
    expect(feedbackOn(member())).toBe(true);
    expect(feedbackOn(member({ modules: { reservations: true, deliveries: true, onlinePayments: true } }))).toBe(false);
  });

  it('asks for the required answers, sends only what was answered, and thanks them', async () => {
    calls.mine.mockResolvedValueOnce([form]).mockResolvedValue([{ ...form, answered: true }]);
    calls.answer.mockResolvedValue({ formId: 'f1' });
    render(<FeedbackForms m={member()} />);
    await userEvent.click(await screen.findByRole('button', { name: new RegExp(mt.feedbackAnswer('How was your visit?')) }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: mt.feedbackSend }));
    expect(calls.answer).not.toHaveBeenCalled();
    expect(within(dialog).getByText(mt.feedbackNeeded)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: mt.feedbackRating(4) }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'The website' }));
    await userEvent.click(within(dialog).getByRole('button', { name: mt.feedbackSend }));
    await waitFor(() => expect(calls.answer).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'm1' }), 'f1', { q1: 4, q2: 'The website' }));
    expect(await screen.findByText(mt.feedbackThanks)).toBeTruthy();
    expect(await screen.findByText(new RegExp(mt.feedbackAnswered))).toBeTruthy();
  });

  it('shows nothing when there is nothing to answer', async () => {
    calls.mine.mockResolvedValue([]);
    const { container } = render(<FeedbackForms m={member()} />);
    await waitFor(() => expect(calls.mine).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
