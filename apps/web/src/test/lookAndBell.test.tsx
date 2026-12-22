import { cleanup, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';

import { byUrgency, countAt, entryCount, levelOf, type MenuCount, together } from '../admin/attention';
import { ListScope } from '../admin/components/kit';
import type { NavItem } from '../admin/nav';
import { NavCount } from '../admin/NavCount';
import { waitingList } from '../admin/NotificationBell';
import { applyAppearance, DEFAULT_APPEARANCE, loadAppearance, useFullSize } from '../shared/appearance';
import { AppearanceSettings } from '../shared/AppearanceSettings';
import { t } from '../strings';

// The staff console made to look and behave as LITMUS's (D94): counts that age, the "Waiting for you" bell, the
// size on this screen, the scope line under a list.

const TODAY = '2026-12-22';
const root = document.documentElement;

describe('menu counts that age', () => {
  it('turn amber after 7 days and red after 14; a count with no date never changes colour', () => {
    expect([levelOf(null), levelOf(0), levelOf(7), levelOf(8), levelOf(14), levelOf(15)]).toEqual(['normal', 'normal', 'normal', 'amber', 'amber', 'red']);
    const counts = { '/a': 3, '/b': 2, '/c': 1, '/none': 0 };
    const since = { '/a': '2026-12-20', '/b': '2026-12-10', '/c': '2026-11-30' };
    expect(countAt(counts, since, '/a', TODAY)).toEqual({ count: 3, overdueDays: 2, level: 'normal' });
    expect(countAt(counts, since, '/b', TODAY)).toEqual({ count: 2, overdueDays: 12, level: 'amber' });
    expect(countAt(counts, since, '/c', TODAY)).toEqual({ count: 1, overdueDays: 22, level: 'red' });
    expect(countAt(counts, since, '/none', TODAY)).toBeUndefined();
    expect(countAt({ '/x': 4 }, {}, '/x', TODAY)).toEqual({ count: 4, overdueDays: null, level: 'normal' });
  });

  it('add up a module’s tabs and a closed group at the latest one’s colour', () => {
    const at = (to: string) => countAt({ '/a': 3, '/b': 2, '/soon': 9 }, { '/b': '2026-12-10' }, to, TODAY);
    const entry: NavItem = {
      to: '/a',
      label: 'A',
      icon: 'book',
      tabs: [
        { to: '/a', label: 'A' },
        { to: '/b', label: 'B' },
        { to: '/soon', label: 'Soon', soon: true },
      ],
    } as NavItem;
    // A tab still to come (or only a Super Admin's to try) adds nothing.
    expect(entryCount(entry, at)).toEqual({ count: 5, overdueDays: 12, level: 'amber' });
    expect(together([undefined, undefined])).toBeUndefined();
  });

  it('say how long the oldest has waited to screen readers, not only by colour', () => {
    render(<NavCount c={{ count: 3, overdueDays: 16, level: 'red' }} />);
    const badge = document.querySelector('.nav-count')!;
    expect(badge.className).toBe('nav-count red');
    expect(badge.textContent).toBe(`3${t.waitingForYou(3)}${t.waitingLate(16)}`);
    cleanup();
    render(<NavCount c={{ count: 120, overdueDays: 2, level: 'normal' }} />);
    expect(document.querySelector('.nav-count')!.className).toBe('nav-count');
    expect(document.querySelector('.nav-count [aria-hidden]')!.textContent).toBe('99+');
  });
});

describe('the bell: Waiting for you', () => {
  afterEach(cleanup);

  it('lists the pages with work waiting, most overdue first, each opening the tab with the most urgent work', () => {
    const counts = { '/desk': 4, '/leave': 1, '/docs': 2, '/docs/expired': 1, '/later': 5 };
    const since = { '/leave': '2026-11-30', '/docs/expired': '2026-12-12' };
    const at = (to: string) => countAt(counts, since, to, TODAY);
    const items = [
      { to: '/desk', label: 'Desk', icon: 'book' },
      { label: 'Staff', items: [{ to: '/leave', label: 'Leave', icon: 'leave' }] },
      {
        to: '/docs',
        label: 'Documents',
        icon: 'file',
        tabs: [
          { to: '/docs', label: 'Waiting' },
          { to: '/docs/expired', label: 'Expired' },
        ],
      },
      { to: '/later', label: 'Later', icon: 'book', upcoming: true },
    ] as never;
    const list = waitingList(items, at);
    expect(list.map((w) => [w.item.label, w.to, w.c.count, w.c.level])).toEqual([
      ['Leave', '/leave', 1, 'red'],
      ['Documents', '/docs/expired', 3, 'amber'],
      ['Desk', '/desk', 4, 'normal'],
    ]);
  });

  it('puts the most urgent first: colour, then how long, then how many', () => {
    const c = (count: number, overdueDays: number | null): MenuCount => ({ count, overdueDays, level: levelOf(overdueDays) });
    expect([c(9, null), c(1, 20), c(2, 3), c(1, 9), c(5, 3)].sort(byUrgency)).toEqual([c(1, 20), c(1, 9), c(5, 3), c(2, 3), c(9, null)]);
  });
});

describe('the size on this screen (staff console)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    delete root.dataset.app;
    applyAppearance(DEFAULT_APPEARANCE);
  });

  it('is Normal by default, chosen per device, and offered only in the staff console', async () => {
    root.dataset.app = 'staff';
    applyAppearance(DEFAULT_APPEARANCE);
    expect(root.dataset.size).toBe('normal');
    render(<AppearanceSettings />);
    await userEvent.click(within(screen.getByRole('group', { name: t.apSize })).getByLabelText(new RegExp(`^${t.apSizeLarge}`)));
    expect(root.dataset.size).toBe('large');
    expect(loadAppearance().size).toBe('large');
    cleanup();

    // The member area keeps its own size: no choice offered, nothing set.
    delete root.dataset.app;
    applyAppearance(loadAppearance());
    expect(root.dataset.size).toBeUndefined();
    render(<AppearanceSettings />);
    expect(screen.queryByText(t.apSize)).toBeNull();
  });

  it('a screen that needs full size (the kiosk) keeps it while it is open', () => {
    const { unmount } = renderHook(() => useFullSize());
    expect(root.dataset.fullSize).toBe('');
    unmount();
    expect(root.dataset.fullSize).toBeUndefined();
  });
});

describe('the scope line under a list', () => {
  it('says how many are shown and where', () => {
    render(
      <MemoryRouter>
        <ListScope count={24} what={(n) => (n === 1 ? 'member' : 'members')} where="Koramangala" />
        <ListScope count={null} what={() => 'x'} where="Nowhere" />
      </MemoryRouter>,
    );
    expect(screen.getByText('Showing 24 members at Koramangala')).toBeTruthy();
    expect(screen.queryByText(/Nowhere/)).toBeNull();
  });
});
