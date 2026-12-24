import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ht } from '../strings/hr';
import { rc } from '../strings/records';

// Employees → ID cards (docs/HRMS.md §17, D142) with the server faked at the Cloud Functions boundary.
type Sent = { action: string } & Record<string, unknown>;
const calls: Sent[] = [];
let respond: (d: Sent) => unknown = () => ({});

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    return { data: respond(data) };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: { o1: { r: ['HR_ADMIN'], b: ['*'] } } }, user: { uid: 'me' } }) }));
const branches = [{ id: 'b1', code: 'CEN', name: 'Central', status: 'ACTIVE', contact: { phone: '020 2345 6789', email: '' } }];
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'Corp', type: 'CORPORATE', status: 'ACTIVE' },
    branch: branches[0],
    branches,
    branchesLoading: false,
    branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id,
    modules: { states: {}, branches: {} },
  }),
}));
const cardRuns: { infos: { fullName: string; cardNo?: string | null; qr: string }[]; fileName: string; layout?: string }[] = [];
vi.mock('../shared/cardSheet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/cardSheet')>()),
  saveIdCards: async (infos: { fullName: string; qr: string }[], fileName: string, layout?: string) => {
    cardRuns.push({ infos, fileName, layout });
  },
}));

const card = (cardNo: string, issueNo = 1) => ({ cardId: `c-${cardNo}`, cardNo, issueNo, issuedAt: '2026-12-20T10:00:00.000Z', issuedByName: 'Hema' });
const holder = (employeeId: string, fullName: string, over: Record<string, unknown> = {}) => ({
  employeeId,
  fullName,
  code: employeeId.toUpperCase(),
  status: 'ACTIVE',
  designationName: 'Librarian',
  departmentName: null,
  photoUrl: 'https://example.test/p.jpg',
  exitDate: null,
  card: null,
  cardCode: null,
  ...over,
});

const listed = () => ({
  people: [
    holder('e1', 'Asha Rao', { card: card('IDC-00001'), cardCode: 'ABCDEFGHJKLM' }),
    holder('e2', 'Bina Shah', { photoUrl: null }),
    holder('e3', 'Chetan Iyer', { card: card('IDC-00004', 2), cardCode: 'NPQRSTUVWXYZ' }),
  ],
  leaversWithCard: [holder('e9', 'Leela Das', { status: 'OFFBOARDED', exitDate: '2026-12-01', card: card('IDC-00002'), cardCode: 'QWERTYUPASDF' })],
  summary: { people: 3, withCard: 2, without: 1, noPhoto: 1 },
});

const { resetBackendState } = await import('../data/api');
const { IdCardsPage } = await import('../admin/people/IdCards');

beforeEach(() => {
  calls.length = 0;
  cardRuns.length = 0;
  respond = (d) => (d.action === 'idCards-list' ? listed() : {});
  resetBackendState();
});

const page = () =>
  render(
    <MemoryRouter>
      <IdCardsPage />
    </MemoryRouter>,
  );

describe('Employees → ID cards', () => {
  it('shows the counts, the cards and who has none, and filters without a card or a photo', async () => {
    const user = userEvent.setup();
    page();
    expect(await screen.findByRole('link', { name: 'Asha Rao' })).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ action: 'idCards-list', orgId: 'o1', branchId: 'b1' });
    expect(screen.getByText('IDC-00001')).toBeInTheDocument();
    expect(screen.getByText(ht.idCardOf('IDC-00004', 2))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: ht.issueAll(1) })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(ht.idFilter), 'WITHOUT');
    expect(screen.getByRole('link', { name: 'Bina Shah' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Asha Rao' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(ht.idFilter), 'NO_PHOTO');
    expect(screen.getByRole('link', { name: 'Bina Shah' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Chetan Iyer' })).not.toBeInTheDocument();
    // The search finds a card by its number too.
    await user.selectOptions(screen.getByLabelText(ht.idFilter), 'ALL');
    await user.type(screen.getByLabelText(ht.idSearch), 'idc-00004');
    expect(screen.getByRole('link', { name: 'Chetan Iyer' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Asha Rao' })).not.toBeInTheDocument();
  });

  it('warns about people who have left but still hold a working card, and cancels one with a press', async () => {
    const user = userEvent.setup();
    page();
    const warning = (await screen.findByRole('heading', { name: ht.leaversTitle(1) })).closest('section')!;
    expect(within(warning).getByRole('link', { name: 'Leela Das' })).toBeInTheDocument();
    await user.click(within(warning).getByRole('button', { name: ht.cancelLeaver('Leela Das') }));
    expect(await screen.findByText(ht.cancelDone)).toBeInTheDocument();
    expect(calls.find((c) => c.action === 'idCards-cancel')).toMatchObject({ orgId: 'o1', employeeId: 'e9', cardId: 'c-IDC-00002', reason: 'LEFT' });
    // The list is read again, so the warning follows what the server now says.
    await waitFor(() => expect(calls.filter((c) => c.action === 'idCards-list')).toHaveLength(2));
  });

  it('issues cards to everyone without one at the branch', async () => {
    const user = userEvent.setup();
    respond = (d) => (d.action === 'idCards-list' ? listed() : d.action === 'idCards-issue' ? { issued: 1, more: false, cards: {} } : {});
    page();
    await user.click(await screen.findByRole('button', { name: ht.issueAll(1) }));
    expect(await screen.findByText(ht.issuedSome(1))).toBeInTheDocument();
    expect(calls.find((c) => c.action === 'idCards-issue')).toMatchObject({ orgId: 'o1', branchId: 'b1' });
  });

  it('replaces a lost card with the reason, and asks why a card is cancelled for another reason', async () => {
    const user = userEvent.setup();
    respond = (d) => (d.action === 'idCards-list' ? listed() : d.action === 'idCards-replace' ? { cardNo: 'IDC-00005', issueNo: 2 } : {});
    page();
    await user.click(await screen.findByRole('button', { name: rc.moreFor('Asha Rao') }));
    await user.click(screen.getByRole('menuitem', { name: ht.replace }));
    const replace = within(screen.getByRole('dialog', { name: ht.replaceTitle('Asha Rao') }));
    await user.selectOptions(replace.getByLabelText(ht.reasonLabel), 'DAMAGED');
    await user.click(replace.getByRole('button', { name: ht.replace }));
    expect(await screen.findByText(ht.replaceDone('IDC-00005'))).toBeInTheDocument();
    expect(calls.find((c) => c.action === 'idCards-replace')).toMatchObject({ employeeId: 'e1', cardId: 'c-IDC-00001', reason: 'DAMAGED' });

    await user.click(screen.getByRole('button', { name: rc.moreFor('Chetan Iyer') }));
    await user.click(screen.getByRole('menuitem', { name: ht.cancelCard }));
    const cancel = within(screen.getByRole('dialog', { name: ht.cancelTitle('Chetan Iyer') }));
    await user.selectOptions(cancel.getByLabelText(ht.reasonLabel), 'OTHER');
    await user.click(cancel.getByRole('button', { name: ht.cancelCard }));
    expect(await cancel.findByText(ht.cardNoteNeeded)).toBeInTheDocument();
    expect(calls.some((c) => c.action === 'idCards-cancel')).toBe(false);
    await user.type(cancel.getByLabelText(ht.cardNote), 'Name spelt wrong');
    await user.click(cancel.getByRole('button', { name: ht.cancelCard }));
    expect(await screen.findByText(ht.cancelDone)).toBeInTheDocument();
    expect(calls.find((c) => c.action === 'idCards-cancel')).toMatchObject({ employeeId: 'e3', cardId: 'c-IDC-00004', reason: 'OTHER', note: 'Name spelt wrong' });
  });

  it('prints on a card printer, one card a page, issuing first to whoever has no card', async () => {
    const user = userEvent.setup();
    respond = (d) =>
      d.action === 'idCards-list'
        ? listed()
        : d.action === 'idCards-issue'
          ? {
              issued: 1,
              more: false,
              cards: {
                e1: { code: 'ABCDEFGHJKLM', cardNo: 'IDC-00001', issueNo: 1 },
                e2: { code: 'ZXCVBNMQWERT', cardNo: 'IDC-00006', issueNo: 1 },
                e3: { code: 'NPQRSTUVWXYZ', cardNo: 'IDC-00004', issueNo: 2 },
              },
            }
          : {};
    page();
    await user.click(await screen.findByRole('button', { name: ht.printCardPrinter }));
    await waitFor(() => expect(cardRuns).toHaveLength(1));
    expect(cardRuns[0].layout).toBe('CR80');
    expect(cardRuns[0].infos.map((c) => [c.fullName, c.cardNo, c.qr])).toEqual([
      ['Asha Rao', 'IDC-00001', 'STORYMAZE-STAFF:ABCDEFGHJKLM'],
      ['Bina Shah', 'IDC-00006', 'STORYMAZE-STAFF:ZXCVBNMQWERT'],
      ['Chetan Iyer', 'IDC-00004', 'STORYMAZE-STAFF:NPQRSTUVWXYZ'],
    ]);
    expect(calls.find((c) => c.action === 'idCards-issue')).toMatchObject({ employeeIds: ['e1', 'e2', 'e3'] });
  });
});
