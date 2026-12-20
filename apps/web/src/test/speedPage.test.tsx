import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import { ct } from '../strings/control';

// Master control → Speed (Super Admins): the slowest and the most read-heavy work on the live site over the last
// days. The server is faked at the Cloud Functions boundary, as in the other page tests.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  report: null as unknown,
  fail: null as unknown,
}));
const sent = () => (world.calls as Sent[]).filter((c) => c.action === 'platform-speed');

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'platform-speed') {
      if (world.fail) throw world.fail;
      return { data: world.report };
    }
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));

const { SpeedPage } = await import('../admin/control/Speed');
const { SETTINGS_AREAS } = await import('../admin/control/settingsIndex');
const { visibleNav } = await import('../admin/nav');
const { mostReads, slowest } = await import('../data/speed');
const { paths } = await import('../paths');

const call = (name: string, over: Partial<Record<string, number>> = {}) => ({
  name,
  calls: 10,
  avgMs: 100,
  maxMs: 300,
  avgReads: 2,
  maxReads: 4,
  reads: 20,
  slow: 0,
  refused: 0,
  failed: 0,
  ...over,
});
const REPORT = {
  days: 7,
  from: '2026-12-12',
  to: '2026-12-18',
  slowMs: 2000,
  calls: [
    call('books-create', { calls: 40, avgMs: 350, maxMs: 2600, slow: 2, reads: 120, avgReads: 3 }),
    call('job:maintenance', { calls: 672, avgMs: 1800, maxMs: 9000, slow: 90, reads: 50_000, avgReads: 74.4, maxReads: 900, failed: 1 }),
    call('webhook:razorpay', { calls: 5, avgMs: 2400, maxMs: 5000, slow: 1, reads: 15 }),
    call('ping', { calls: 300, avgMs: 40, reads: 300, avgReads: 1, maxReads: 1 }),
  ],
};

const superAdmin: StoriesClaims = { v: 1, sa: true, o: {} };
const owner: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['BRANCH_OWNER'], b: ['*'] } } };

beforeEach(() => {
  world.calls.length = 0;
  world.report = REPORT;
  world.fail = null;
});

const rowsOf = (heading: string) => {
  const section = screen.getByRole('heading', { level: 2, name: heading }).closest('section')!;
  return within(section)
    .getAllByRole('row')
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    );
};

describe('Master control → Speed', () => {
  it('shows the slowest work and the work that reads most, actions by name and the rest in words', async () => {
    render(<SpeedPage />);
    expect(screen.getByRole('heading', { level: 1, name: ct.speedTitle })).toBeInTheDocument();
    expect(await screen.findByText('1,017 calls from 12 Dec 2026 to 18 Dec 2026.')).toBeInTheDocument();
    expect(sent()).toEqual([{ action: 'platform-speed', days: 7 }]);

    expect(rowsOf(ct.speedSlowestHeading)).toEqual([
      [ct.speedNames['webhook:razorpay'], '2.4 s', '5 s', '5', '1', '0'],
      [ct.speedJob('maintenance'), '1.8 s', '9 s', '672', '90', '1'],
      ['books-create', '350 ms', '2.6 s', '40', '2', '0'],
      [ct.speedNames.ping, '40 ms', '300 ms', '300', '0', '0'],
    ]);
    expect(rowsOf(ct.speedReadsHeading)).toEqual([
      [ct.speedJob('maintenance'), '50,000', '74.4', '900', '672'],
      [ct.speedNames.ping, '300', '1', '1', '300'],
      ['books-create', '120', '3', '4', '40'],
      [ct.speedNames['webhook:razorpay'], '15', '2', '4', '5'],
    ]);
    // The headings name the slow mark the server uses.
    expect(screen.getByRole('columnheader', { name: 'Over 2 s' })).toBeInTheDocument();
  });

  it('reads the period chosen', async () => {
    const user = userEvent.setup();
    render(<SpeedPage />);
    await screen.findByText(/calls from/);
    await user.selectOptions(screen.getByLabelText(ct.speedPeriod), ct.speedDays[30]);
    await user.selectOptions(screen.getByLabelText(ct.speedPeriod), ct.speedDays[1]);
    await waitFor(() => expect(sent().map((c) => c.days)).toEqual([7, 30, 1]));
  });

  it('says why there is nothing to show, and when the figures could not be read', async () => {
    world.report = { ...REPORT, calls: [] };
    const { unmount } = render(<SpeedPage />);
    expect(await screen.findByRole('heading', { name: ct.speedEmptyTitle })).toBeInTheDocument();
    expect(screen.getByText(ct.speedEmptyMessage)).toBeInTheDocument();
    unmount();

    world.fail = new FirebaseError('functions/permission-denied', "You don't have permission to perform this action.");
    render(<SpeedPage />);
    expect(await screen.findByText("You don't have permission to perform this action.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('keeps the top of each list', () => {
    const many = Array.from({ length: 30 }, (_, i) => call(`a-${i}`, { avgMs: i, reads: 100 - i }));
    expect(slowest(many, 15).map((c) => c.name)).toEqual(Array.from({ length: 15 }, (_, i) => `a-${29 - i}`));
    expect(mostReads(many, 3).map((c) => c.name)).toEqual(['a-0', 'a-1', 'a-2']);
  });

  it('is in Master control and its settings search for Super Admins only', () => {
    expect(visibleNav(superAdmin, 'corp').map((i) => i.to)).toContain(paths.adminSpeed);
    expect(visibleNav(owner, 'corp').map((i) => i.to)).not.toContain(paths.adminSpeed);
    expect(SETTINGS_AREAS.find((a) => a.to === paths.adminSpeed)).toMatchObject({ id: 'speed', requires: 'superAdmin' });
  });
});
