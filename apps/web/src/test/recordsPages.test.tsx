import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import type { BirthdayPerson, BirthdayRange, MissingRecord } from '../data/records';
import { t } from '../strings';
import { rc } from '../strings/records';

// Members → Birthdays and Members → Missing details (docs/LIBRARY.md, docs/HRMS.md): what each person sees follows
// what they may see at the branch, each birthday has a call and WhatsApp link (a child's goes to the guardian), and
// each record missing a detail links to where it is filled in. The data layer is faked; its queries are checked
// against the indexes in queryIndexes.test.ts.

const world = vi.hoisted(() => ({
  claims: null as unknown,
  members: {} as Record<string, unknown[]>,
  staff: {} as Record<string, unknown[]>,
  asked: [] as { who: string; range: string }[],
  indexed: [] as unknown[],
  memberNeeds: ['phone', 'dob', 'guardian'] as string[],
  missing: [] as { kind: string; detail?: string }[],
  saved: [] as unknown[],
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'u1' } }) }));
const org = { id: 'corp', name: 'Corp Libraries', branding: { color: '#225588', logoUrl: null, shortName: 'Corp' } };
const branches = [{ id: 'cen', name: 'Central', status: 'ACTIVE', contact: { phone: '', email: '' }, address: { city: 'Pune' } }];
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org, branches, myBranches: branches, branch: branches[0], branchesLoading: false, branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id }),
}));
vi.mock('../data/records', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/records')>()),
  memberBirthdays: async (_o: string, _b: string, range: BirthdayRange) => {
    world.asked.push({ who: 'members', range });
    return world.members[range] ?? [];
  },
  staffBirthdays: async (_o: string, _b: string, range: BirthdayRange) => {
    world.asked.push({ who: 'staff', range });
    return world.staff[range] ?? [];
  },
  indexRecords: async (...args: unknown[]) => {
    world.indexed.push(args);
    return false;
  },
  memberNeeds: async () => world.memberNeeds,
  employeeNeeds: async () => ['phone', 'email', 'bank'],
  saveMemberNeeds: async (_o: string, members: string[]) => {
    world.saved.push(members);
    world.memberNeeds = members;
    return { members };
  },
  memberMissingCounts: async (_o: string, _b: string, needs: string[]) => ({ any: 2, each: Object.fromEntries(needs.map((n) => [n, n === 'phone' ? 1 : n === 'guardian' ? 1 : 0])) }),
  employeeMissingCounts: async () => ({ any: 1, each: { phone: 0, email: 0, bank: 1 } }),
  membersMissing: async (_o: string, _b: string, _n: string[], detail?: string): Promise<{ rows: MissingRecord[]; more: boolean }> => {
    world.missing.push({ kind: 'members', detail });
    const all: MissingRecord[] = [
      { id: 'm1', fullName: 'Asha Rao', code: 'CEN-M000001', missing: ['phone'] },
      { id: 'm2', fullName: 'Kiran Rao', code: 'CEN-M000002', isMinor: true, missing: ['guardian'] },
    ];
    return { rows: detail ? all.filter((r) => r.missing.includes(detail)) : all, more: false };
  },
  employeesMissing: async (_o: string, _b: string, _n: string[], detail?: string) => {
    world.missing.push({ kind: 'employees', detail });
    return { rows: [{ id: 'e1', fullName: 'Meera Iyer', code: 'EMP-0001', missing: ['bank'] }], more: true };
  },
}));

const { BirthdaysPage } = await import('../admin/records/Birthdays');
const { MissingDetailsPage } = await import('../admin/records/MissingDetails');
const { LIST_LIMIT } = await import('../data/records');
const { paths } = await import('../paths');

const claims = (r: string[], b = ['*']): StoriesClaims => ({ v: 1, sa: false, o: { corp: { r, b } } });
const owner = claims(['OWN']);
const librarian = claims(['LIB'], ['cen']);
const hr = claims(['HR']);

const person = (over: Partial<BirthdayPerson>): BirthdayPerson => ({ id: 'x', kind: 'member', fullName: 'Someone', birthMD: '12-19', code: 'CEN-M000001', phone: null, ...over });

beforeEach(() => {
  world.claims = owner;
  world.asked.length = 0;
  world.indexed.length = 0;
  world.missing.length = 0;
  world.saved.length = 0;
  world.memberNeeds = ['phone', 'dob', 'guardian'];
  world.members = {
    today: [
      person({ id: 'm1', fullName: 'Asha Rao', phone: '+919876543210' }),
      person({ id: 'm2', fullName: 'Kiran Rao', code: 'CEN-M000002', guardian: { memberId: 'm1', name: 'Asha Rao', phone: '+919876543210' } }),
      person({ id: 'm3', fullName: 'Zoya Khan', code: 'CEN-M000003' }),
    ],
    week: [person({ id: 'm4', fullName: 'Ravi Menon', code: 'CEN-M000004', phone: '+919811111111' })],
  };
  world.staff = { today: [person({ id: 'e1', kind: 'staff', fullName: 'Meera Iyer', code: 'EMP-0001', phone: '+919822222222', designation: 'Librarian' })] };
});

const open = (page: React.ReactNode) => render(<MemoryRouter>{page}</MemoryRouter>);

describe('Birthdays', () => {
  it("lists today's members and staff with a call and WhatsApp link, a child's going to their guardian", async () => {
    open(<BirthdaysPage />);
    expect(screen.getByRole('heading', { level: 1, name: rc.birthdaysTitle })).toBeInTheDocument();
    const members = await screen.findByRole('region', { name: rc.birthdayMembers });
    expect(await within(members).findByRole('link', { name: 'Asha Rao' })).toHaveAttribute('href', paths.adminMember('m1'));
    const asha = within(members).getByRole('link', { name: 'Asha Rao' }).closest('tr')!;
    expect(within(asha).getByRole('link', { name: t.phoneCall('98765 43210', 'Asha Rao') })).toHaveAttribute('href', 'tel:+919876543210');
    const wa = within(asha).getByRole('link', { name: t.phoneWhatsApp('98765 43210', 'Asha Rao') });
    expect(wa.getAttribute('href')).toContain('https://wa.me/919876543210');
    expect(decodeURIComponent(wa.getAttribute('href') ?? '')).toContain(rc.birthdayWish('Asha', 'Corp'));
    // The child: their guardian's number, the greeting in the child's name.
    const kiran = within(members).getByRole('link', { name: 'Kiran Rao' }).closest('tr')!;
    expect(kiran).toHaveTextContent(rc.birthdayChild('Asha Rao'));
    const toGuardian = within(kiran).getByRole('link', { name: t.phoneWhatsApp('98765 43210', 'Asha Rao') });
    expect(decodeURIComponent(toGuardian.getAttribute('href') ?? '')).toContain(rc.birthdayWish('Kiran', 'Corp'));
    // Without a number it says so.
    expect(within(members).getByRole('link', { name: 'Zoya Khan' }).closest('tr')).toHaveTextContent(rc.birthdayNoPhone);
    // Staff, linked to their profile.
    const staff = screen.getByRole('region', { name: rc.birthdayStaff });
    expect(within(staff).getByRole('link', { name: 'Meera Iyer' })).toHaveAttribute('href', paths.adminEmployee('e1'));
    expect(within(staff).getByText(/Librarian/)).toBeInTheDocument();
    // The wishes sent by StoryMaze itself are off until chosen.
    expect(screen.getByText(rc.birthdaysWishesNote)).toBeInTheDocument();
    // The branch's older records are made ready once.
    expect(world.indexed).toEqual([['corp', 'cen', { members: true, staff: true }]]);
  });

  it('reads the next seven days and this month when chosen', async () => {
    const user = userEvent.setup();
    open(<BirthdaysPage />);
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: rc.birthdayRanges.week }));
    expect(await screen.findByRole('link', { name: 'Ravi Menon' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Asha Rao' })).toBeNull();
    expect(screen.getByRole('button', { name: rc.birthdayRanges.week })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('region', { name: rc.birthdayStaff })).getByText(rc.birthdayNone)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: rc.birthdayRanges.month }));
    await waitFor(() => expect(world.asked).toContainEqual({ who: 'members', range: 'month' }));
    expect(world.asked).toContainEqual({ who: 'staff', range: 'month' });
  });

  it('shows only what the person may see: members at the counter, staff for HR', async () => {
    world.claims = librarian;
    const { unmount } = open(<BirthdaysPage />);
    await screen.findByRole('link', { name: 'Asha Rao' });
    expect(screen.queryByRole('region', { name: rc.birthdayStaff })).toBeNull();
    expect(world.asked.every((a) => a.who === 'members')).toBe(true);
    unmount();

    world.claims = hr;
    world.asked.length = 0;
    open(<BirthdaysPage />);
    expect(await screen.findByRole('link', { name: 'Meera Iyer' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: rc.birthdayMembers })).toBeNull();
    expect(world.asked.every((a) => a.who === 'staff')).toBe(true);
  });
});

describe('Missing details', () => {
  it('lists the members missing what the organization needs, with counts, and links each to its record', async () => {
    const user = userEvent.setup();
    open(<MissingDetailsPage />);
    expect(screen.getByRole('heading', { level: 1, name: rc.missingTitle })).toBeInTheDocument();
    const asha = (await screen.findByRole('link', { name: 'Asha Rao' })).closest('tr')!;
    expect(asha).toHaveTextContent(rc.memberDetails.phone);
    expect(within(asha).getByRole('link', { name: rc.missingFix('Asha Rao') })).toHaveAttribute('href', paths.adminMember('m1'));
    expect(screen.getByRole('link', { name: 'Kiran Rao' }).closest('tr')).toHaveTextContent(rc.missingChild);
    // One detail at a time, from its chip and its count.
    const chips = screen.getByRole('group', { name: rc.missingFilter });
    await user.click(within(chips).getByRole('button', { name: new RegExp(`^${rc.memberDetails.guardian}`) }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Asha Rao' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Kiran Rao' })).toBeInTheDocument();
    expect(world.missing).toContainEqual({ kind: 'members', detail: 'guardian' });
  });

  it('has a tab for employees, linked to their profile, and says when there are more than it shows', async () => {
    const user = userEvent.setup();
    open(<MissingDetailsPage />);
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('tab', { name: rc.missingEmployees }));
    const meera = (await screen.findByRole('link', { name: 'Meera Iyer' })).closest('tr')!;
    expect(meera).toHaveTextContent(rc.employeeDetails.bank);
    expect(within(meera).getByRole('link', { name: rc.missingFix('Meera Iyer') })).toHaveAttribute('href', paths.adminEmployee('e1'));
    expect(screen.getByText(rc.missingMore(LIST_LIMIT))).toBeInTheDocument();
    expect(screen.getByText(rc.employeeNeedsNote)).toBeInTheDocument();
  });

  it('lets those who manage the settings choose what members need, and no one else', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: true, o: {} } satisfies StoriesClaims;
    const { unmount } = open(<MissingDetailsPage />);
    await screen.findByRole('link', { name: 'Asha Rao' });
    await user.click(screen.getByRole('button', { name: rc.needsButton }));
    const dialog = screen.getByRole('dialog', { name: rc.needsTitle });
    expect(within(dialog).getByRole('checkbox', { name: rc.memberDetails.phone })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: rc.memberDetails.email })).not.toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: rc.memberDetails.email }));
    await user.click(within(dialog).getByRole('checkbox', { name: rc.memberDetails.phone }));
    await user.click(within(dialog).getByRole('button', { name: rc.needsSave }));
    await waitFor(() => expect(world.saved).toEqual([['email', 'dob', 'guardian']]));
    expect(await screen.findByText(rc.needsSaved)).toBeInTheDocument();
    unmount();

    world.claims = librarian;
    open(<MissingDetailsPage />);
    await screen.findByRole('link', { name: 'Asha Rao' });
    expect(screen.queryByRole('button', { name: rc.needsButton })).toBeNull();
    // Only members here: no tabs.
    expect(screen.queryByRole('tab')).toBeNull();
  });
});
