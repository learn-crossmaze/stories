import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../config/env';
import type { Enquiry, EnquiryDetail, MyReferral } from '../data/enquiries';
import { referralLink, rupeesToPaise } from '../data/enquiries';
import type { Membership } from '../data/me';
import { paths } from '../paths';
import { eq } from '../strings/enquiries';
import { lt } from '../strings/library';

// Enquiries (docs/ENQUIRIES.md) with the server faked where the app calls it: `world.respond` answers each action,
// `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A Senior Librarian at Central (SLIB holds enquiries.manage and members.manage there). */
  claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } } as unknown,
  /** The organisation's Master Control lists (null: the standard ones). */
  sources: null as { key: string; label: string; off: boolean }[] | null,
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
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

vi.mock('../admin/useControl', async () => {
  const { STANDARD_CONTROL } = await import('../data/control');
  return { useControl: () => (world.sources ? { ...STANDARD_CONTROL, sources: world.sources } : STANDARD_CONTROL) };
});

const { EnquiriesPage } = await import('../admin/enquiries/EnquiriesPage');
const { EnquiryPage } = await import('../admin/enquiries/EnquiryPage');
const { rewardOf } = await import('../admin/enquiries/EnquirySettings');
const { InviteFriends, referralOn } = await import('../member/Referral');
const { AskHost } = await import('../shared/Ask');

// As the server refuses it (errors.conflict, failed-precondition): its words name who asked.
const duplicate = () =>
  Object.assign(new FirebaseError('functions/failed-precondition', 'Asha Rao already asked with this mobile number, and that enquiry is still open. Open it instead, or add this one anyway.'), {
    details: { reason: 'DUPLICATE_ENQUIRY' },
  });

const enquiry = (over: Partial<Enquiry> = {}): Enquiry => ({
  id: 'e1',
  branchId: 'cen',
  source: 'WALK_IN',
  name: 'Asha Rao',
  phone: '+919876543210',
  email: '',
  interests: { children: true, adult: false, planId: null, planName: null },
  notes: '',
  owner: null,
  status: 'NEW',
  lostReason: null,
  lostNote: '',
  member: null,
  referrer: null,
  origin: null,
  nextFollowUp: null,
  version: 1,
  createdAt: Date.parse('2026-12-10T05:00:00Z'),
  updatedAt: null,
  ...over,
});
const detail = (over: Partial<Enquiry> = {}): EnquiryDetail => ({ enquiry: enquiry(over), followUps: [], samePhone: [], memberWithPhone: null });

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminEnquiries} element={<EnquiriesPage />} />
        <Route path={paths.adminEnquiry(':enquiryId')} element={<EnquiryPage />} />
      </Routes>
      <AskHost />
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
});

describe('adding an enquiry', () => {
  // 2026-12-22 (review of D95): a new enquiry never starts on a source the organisation switched off.
  it('starts on the first source still offered when Walk-in is switched off', async () => {
    const user = userEvent.setup();
    world.sources = [
      { key: 'WALK_IN', label: '', off: true },
      { key: 'CALL', label: '', off: false },
      { key: 'BOOK_FAIR', label: 'Book fair', off: false },
    ];
    world.respond = ((d: Sent) => {
      if (d.action === 'enquiries-list') return { items: [] };
      if (d.action === 'enquiries-form') return { owners: [], plans: [] };
      if (d.action === 'enquiries-create') return { enquiryId: 'e9' };
      return {};
    }) as never;
    try {
      route(paths.adminEnquiries);
      await user.click(await screen.findByRole('button', { name: eq.add }));
      const dialog = await screen.findByRole('dialog', { name: eq.dialogNew });
      const source = within(dialog).getByRole('combobox', { name: eq.heardFrom });
      expect(source).toHaveValue('CALL');
      expect(within(source).queryByRole('option', { name: eq.source.WALK_IN })).toBeNull();
      await user.type(within(dialog).getByLabelText(eq.name), 'Asha Rao');
      await user.type(within(dialog).getByLabelText(eq.phone), '98765 43210');
      await user.click(within(dialog).getByRole('button', { name: eq.add }));
      await waitFor(() => expect(sent('enquiries-create')).toHaveLength(1));
      expect(sent('enquiries-create')[0]).toMatchObject({ source: 'CALL' });
    } finally {
      world.sources = null;
    }
  });

  it('stops at a number already asked about, and adds it only when told to', async () => {
    const user = userEvent.setup();
    let anyway = 0;
    world.respond = ((d: Sent) => {
      if (d.action === 'enquiries-list') return { items: [] };
      if (d.action === 'enquiries-form') return { owners: [{ uid: 'u2', name: 'Ravi' }], plans: [] };
      if (d.action === 'enquiries-create') return d.allowDuplicate ? (anyway++, { enquiryId: 'e9' }) : duplicate();
      return {};
    }) as never;
    route(paths.adminEnquiries);
    await user.click(await screen.findByRole('button', { name: eq.add }));
    const dialog = await screen.findByRole('dialog', { name: eq.dialogNew });
    await user.type(within(dialog).getByLabelText(eq.name), 'Asha Rao');
    await user.type(within(dialog).getByLabelText(eq.phone), '98765 43210');
    await user.click(within(dialog).getByRole('button', { name: eq.add }));
    // The server's own words say who asked before; nothing was added.
    expect(await within(dialog).findByText(/Asha Rao already asked with this mobile number/)).toBeInTheDocument();
    expect(sent('enquiries-create')).toHaveLength(1);
    expect(sent('enquiries-create')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', name: 'Asha Rao', phone: '98765 43210', source: 'WALK_IN', allowDuplicate: false });

    await user.click(within(dialog).getByRole('button', { name: eq.addAnyway }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(anyway).toBe(1);
    expect(sent('enquiries-create').at(-1)).toMatchObject({ allowDuplicate: true });
    // A new requestId: "anyway" is a new decision, not a replay of the refused one.
    expect(sent('enquiries-create')[1].requestId).not.toBe(sent('enquiries-create')[0].requestId);
    expect(await screen.findByRole('link', { name: eq.openMadeEnquiry })).toHaveAttribute('href', paths.adminEnquiry('e9'));
  });

  it('asks for a name and a way to reach them before sending anything', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'enquiries-list' ? { items: [] } : d.action === 'enquiries-form' ? { owners: [], plans: [] } : {})) as never;
    route(paths.adminEnquiries);
    await user.click(await screen.findByRole('button', { name: eq.add }));
    const dialog = await screen.findByRole('dialog', { name: eq.dialogNew });
    await user.click(within(dialog).getByRole('button', { name: eq.add }));
    expect(within(dialog).getByLabelText(eq.phone)).toHaveAccessibleDescription(expect.stringContaining(eq.phoneHint));
    expect(sent('enquiries-create')).toHaveLength(0);
  });

  it('offers no Add button where the person may only look', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['nor'] } } };
    world.respond = ((d: Sent) => (d.action === 'enquiries-list' ? { items: [enquiry()] } : {})) as never;
    route(paths.adminEnquiries);
    expect(await screen.findByRole('link', { name: 'Asha Rao' })).toHaveAttribute('href', paths.adminEnquiry('e1'));
    expect(screen.queryByRole('button', { name: eq.add })).toBeNull();
  });
});

describe('due today', () => {
  const item = (id: string, dueOn: string, overdue: boolean) => ({ id, enquiryId: `e${id}`, name: `Person ${id}`, phone: null, owner: null, dueOn, note: '', overdue });

  it("lists today's follow-ups and says when older overdue ones were left off", async () => {
    let more = true;
    world.respond = ((d: Sent) => (d.action === 'enquiries-due' ? { today: '2026-12-18', items: [item('1', '2026-12-10', true), item('2', '2026-12-18', false)], moreOverdue: more } : {})) as never;
    const first = route(`${paths.adminEnquiries}?view=DUE`);
    expect(await screen.findByText(new RegExp(eq.dueMore))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Person 2' })).toHaveAttribute('href', paths.adminEnquiry('e2'));
    expect(sent('enquiries-due')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', mine: false });
    first.unmount();

    more = false;
    route(`${paths.adminEnquiries}?view=DUE`);
    expect(await screen.findByRole('link', { name: 'Person 1' })).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(eq.dueMore))).toBeNull();
  });
});

describe('one enquiry', () => {
  const open = (over: Partial<Enquiry>) => {
    world.respond = ((d: Sent) => (d.action === 'enquiries-get' ? detail(over) : {})) as never;
    route(paths.adminEnquiry('e1'));
  };

  it('offers the next steps the enquiry can take, and no others', async () => {
    open({ status: 'NEW' });
    await screen.findByRole('heading', { name: 'Asha Rao', level: 1 });
    for (const name of [eq.markContacted, eq.bookVisit, eq.markLost, eq.joined, eq.linkExisting]) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: eq.reopen })).toBeNull();
    expect(screen.queryByRole('button', { name: eq.unlink })).toBeNull();
  });

  it('a lost enquiry can be opened again; a joined one only unlinked', async () => {
    open({ status: 'LOST', lostReason: 'PRICE' });
    await screen.findByRole('heading', { name: 'Asha Rao', level: 1 });
    expect(screen.getByRole('button', { name: eq.reopen })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: eq.markLost })).toBeNull();
    expect(screen.getByText(eq.lostWhy(eq.lostReason.PRICE, ''), { exact: false })).toBeInTheDocument();
  });

  it('shows the member a joined enquiry is linked to, and unlinks only when told yes', async () => {
    const user = userEvent.setup();
    open({ status: 'JOINED', member: { id: 'm1', code: 'CEN-M000001', name: 'Asha Rao' } });
    await screen.findByRole('heading', { name: 'Asha Rao', level: 1 });
    expect(screen.getByRole('link', { name: eq.memberLinked })).toHaveAttribute('href', paths.adminMember('m1'));
    for (const name of [eq.markContacted, eq.markLost, eq.joined, eq.reopen]) expect(screen.queryByRole('button', { name })).toBeNull();
    await user.click(screen.getByRole('button', { name: eq.unlink }));
    const ask = screen.getByRole('dialog', { name: eq.unlinkAsk });
    await user.click(within(ask).getByRole('button', { name: eq.unlink }));
    await waitFor(() => expect(sent('enquiries-unlinkMember')).toHaveLength(1));
    expect(sent('enquiries-unlinkMember')[0]).toMatchObject({ orgId: 'corp', enquiryId: 'e1' });
  });

  it('asks why before marking it lost', async () => {
    const user = userEvent.setup();
    open({ status: 'CONTACTED' });
    await user.click(await screen.findByRole('button', { name: eq.markLost }));
    const dialog = screen.getByRole('dialog', { name: eq.lostAsk });
    await user.click(within(dialog).getByRole('button', { name: eq.markLost }));
    expect(sent('enquiries-setStatus')).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText(eq.lostReasonLabel), eq.lostReason.DISTANCE);
    await user.click(within(dialog).getByRole('button', { name: eq.markLost }));
    await waitFor(() => expect(sent('enquiries-setStatus')).toHaveLength(1));
    expect(sent('enquiries-setStatus')[0]).toMatchObject({ enquiryId: 'e1', status: 'LOST', lostReason: 'DISTANCE' });
  });

  it('opens the member form filled in from the enquiry, and registers them through it', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'enquiries-get' ? detail({ email: 'asha@example.com' }) : d.action === 'enquiries-convert' ? { memberId: 'm7' } : {})) as never;
    route(paths.adminEnquiry('e1'));
    await user.click(await screen.findByRole('button', { name: eq.joined }));
    const dialog = screen.getByRole('dialog', { name: lt.registerMember });
    expect(within(dialog).getByLabelText(lt.fullName)).toHaveValue('Asha Rao');
    expect(within(dialog).getByLabelText(lt.mobile)).toHaveValue('9876543210');
    expect(within(dialog).getByLabelText(lt.email)).toHaveValue('asha@example.com');
    await user.type(within(dialog).getByLabelText(lt.dob), '1990-04-05');
    await user.click(within(dialog).getByRole('button', { name: lt.registerMember }));
    await waitFor(() => expect(sent('enquiries-convert')).toHaveLength(1));
    expect(sent('enquiries-convert')[0]).toMatchObject({ orgId: 'corp', enquiryId: 'e1', homeBranchId: 'cen', fullName: 'Asha Rao', phone: '9876543210', dob: '1990-04-05' });
    expect(sent('members-register')).toHaveLength(0);
  });

  it('shows no buttons to someone of another branch', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['nor'] } } };
    open({ status: 'NEW' });
    await screen.findByRole('heading', { name: 'Asha Rao', level: 1 });
    for (const name of [eq.markContacted, eq.joined, eq.edit]) expect(screen.queryByRole('button', { name })).toBeNull();
  });
});

describe('the referral reward', () => {
  it('reads what the owner typed as a rule, in paise or days', () => {
    expect(rewardOf({ kind: 'NONE', rupees: '', days: '' })).toEqual({ rule: { kind: 'NONE' } });
    expect(rewardOf({ kind: 'DISCOUNT', rupees: ' 150 ', days: '' })).toEqual({ rule: { kind: 'DISCOUNT', amountMinor: 15000 } });
    expect(rewardOf({ kind: 'DISCOUNT', rupees: '12.50', days: '' })).toEqual({ error: { at: 'rupees', text: eq.wholeRupees } });
    expect(rewardOf({ kind: 'DISCOUNT', rupees: '0', days: '' })).toEqual({ error: { at: 'rupees', text: eq.wholeRupees } });
    expect(rewardOf({ kind: 'DAYS', rupees: '', days: '14' })).toEqual({ rule: { kind: 'DAYS', days: 14 } });
    expect(rewardOf({ kind: 'DAYS', rupees: '', days: '400' })).toEqual({ error: { at: 'days', text: eq.daysRange } });
    expect(rupeesToPaise('abc')).toBeNull();
  });
});

describe('inviting a friend (member area)', () => {
  const m = (over: { status?: 'ACTIVE' | 'SUSPENDED'; enquiries?: boolean } = {}) =>
    ({
      orgId: 'corp',
      orgName: 'StoryMaze',
      memberId: 'm1',
      self: true,
      branding: { shortName: 'StoryMaze', color: null, logoUrl: null },
      member: { status: over.status ?? 'ACTIVE' },
      branch: { id: 'cen', name: 'Central', modules: { enquiries: over.enquiries ?? true } },
    }) as unknown as Membership;
  const answer = (r: MyReferral) => {
    world.respond = ((d: Sent) => (d.action === 'me-referral' ? r : {})) as never;
  };

  it('shows only where Enquiries is on at the home branch, for an active member', () => {
    expect(referralOn(m())).toBe(true);
    expect(referralOn(m({ enquiries: false }))).toBe(false);
    expect(referralOn(m({ status: 'SUSPENDED' }))).toBe(false);
  });

  it('gives the member their link to the website, its QR code and the reward in words', async () => {
    answer({ code: 'ABCD2345', reward: { kind: 'DAYS', days: 14 }, friends: 2, joined: 1, rewards: [{ friendName: 'Ravi', status: 'AVAILABLE', terms: null }] });
    render(<InviteFriends m={m()} />);
    const link = referralLink(env.siteUrl, 'ABCD2345');
    expect(await screen.findByLabelText(eq.referLink)).toHaveValue(link);
    expect(link).toBe(`${env.siteUrl}/refer?c=ABCD2345`);
    expect(screen.getByText(eq.referQr)).toBeInTheDocument();
    expect(screen.getByText(/14 extra days on your next plan/)).toBeInTheDocument();
    expect(screen.getByText(eq.referStats(2, 1))).toBeInTheDocument();
    expect(screen.getByText(eq.referRewardFor('Ravi', false))).toBeInTheDocument();
    expect(sent('me-referral')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', memberId: 'm1' });
  });

  it('says the link works while the membership is active when there is no code', async () => {
    answer({ code: null, reward: null, friends: 0, joined: 0, rewards: [] });
    render(<InviteFriends m={m()} />);
    expect(await screen.findByText(eq.referInactive)).toBeInTheDocument();
    expect(screen.queryByLabelText(eq.referLink)).toBeNull();
  });
});
