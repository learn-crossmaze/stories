import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Kiosk } from '../data/kiosk';
import { dv } from '../strings/devices';
import { rc } from '../strings/records';

// Organisation → Devices (docs/HRMS.md §8, D140): a branch's kiosks with their state in plain words, added from any
// computer with a one-time pairing link, and looked after from each kiosk's More menu. The server is faked.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({ calls: [] as unknown[], kiosks: [] as unknown[] }));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'kiosk-list') return { data: { kiosks: world.kiosks } };
    if (data.action === 'kiosk-create') return { data: { kioskId: 'k9', pairExpiresAt: '2026-12-22T05:05:00Z' } };
    if (data.action === 'kiosk-pairLink') return { data: { orgId: 'corp', kioskId: data.kioskId, token: 'f'.repeat(64), expiresAt: '2026-12-22T05:05:00Z' } };
    return { data: { ok: true } };
  },
}));
vi.mock('../data/hr', () => ({ listEmployees: async () => [] }));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen', 'nor'] } } }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [
      { id: 'cen', name: 'Central', status: 'ACTIVE' },
      { id: 'nor', name: 'North', status: 'ACTIVE' },
    ],
    myBranches: [
      { id: 'cen', name: 'Central', status: 'ACTIVE' },
      { id: 'nor', name: 'North', status: 'ACTIVE' },
    ],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: (id: string) => (id === 'nor' ? 'North' : 'Central'),
    moduleState: () => 'ON',
  }),
}));

const { DevicesPage } = await import('../admin/organization/Devices');

const kiosk = (over: Partial<Kiosk>): Kiosk => ({
  kioskId: 'k1',
  name: 'Front door',
  branchId: 'cen',
  status: 'ACTIVE',
  sleep: 'HOURS',
  createdAt: '2026-12-20T04:00:00Z',
  createdByEmail: 'bm@storymaze.test',
  pairExpiresAt: null,
  pairedAt: '2026-12-20T04:10:00Z',
  // 10:05 in India.
  lastSeenAt: '2026-12-22T04:35:00Z',
  lastPunchAt: null,
  revokedAt: null,
  revokeReason: null,
  asleep: false,
  asleepUntil: null,
  quiet: false,
  refusedScans: 0,
  lastRefusedAt: null,
  ...over,
});

const open = (at = '/admin/devices') =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <DevicesPage />
    </MemoryRouter>,
  );
const row = async (name: string) => (await screen.findByText(name, { selector: 'td' })).closest('tr') as HTMLElement;

beforeEach(() => {
  calls.length = 0;
  world.kiosks = [
    kiosk({}),
    kiosk({ kioskId: 'k2', name: 'Side door', quiet: true }),
    kiosk({ kioskId: 'k3', name: 'Back room', asleep: true, asleepUntil: '2026-12-23T01:30:00Z' }),
    kiosk({ kioskId: 'k4', name: 'New tablet', status: 'WAITING', pairedAt: null, lastSeenAt: null, pairExpiresAt: new Date(Date.now() + 20 * 60_000).toISOString() }),
    kiosk({ kioskId: 'k5', name: 'Old tablet', status: 'REVOKED', revokeReason: 'Stolen' }),
  ];
});

describe('Organisation → Devices', () => {
  it('shows each kiosk’s state in plain words, with tabs for the kinds of device', async () => {
    open();
    expect(screen.getByRole('heading', { level: 1, name: dv.title })).toBeTruthy();
    expect(screen.getByRole('tab', { name: dv.tabs.kiosks, selected: true })).toBeTruthy();
    expect(within(await row('Front door')).getByText(dv.stateWorking('10:05 am'))).toBeTruthy();
    expect(within(await row('Side door')).getByText(dv.stateQuiet('10:05 am'))).toBeTruthy();
    expect(within(await row('Back room')).getByText(dv.stateAsleepUntil('7:00 am'))).toBeTruthy();
    expect(within(await row('New tablet')).getByText(dv.stateWaiting)).toBeTruthy();
    expect(within(await row('Old tablet')).getByText(dv.stateOff)).toBeTruthy();
    expect(calls.find((c) => c.action === 'kiosk-list')).toMatchObject({ orgId: 'corp', branchId: 'cen' });
  });

  it('says when scans a kiosk kept without internet could not be recorded, for a week after the last', async () => {
    world.kiosks = [
      kiosk({ refusedScans: 2, lastRefusedAt: new Date(Date.now() - 3_600_000).toISOString() }),
      kiosk({ kioskId: 'k2', name: 'Side door', refusedScans: 1, lastRefusedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() }),
    ];
    open();
    expect(within(await row('Front door')).getByText(/^2 scans kept without internet could not be recorded/)).toBeTruthy();
    expect(within(await row('Side door')).queryByText(/could not be recorded/)).toBeNull();
  });

  it('“Add a kiosk” names it, then shows the one-time pairing link and its QR code', async () => {
    const user = userEvent.setup();
    open();
    await user.type(screen.getByRole('textbox', { name: /Name/ }), 'Reading room');
    await user.click(screen.getByRole('button', { name: dv.setUpTablet }));
    expect(calls.find((c) => c.action === 'kiosk-create')).toMatchObject({ orgId: 'corp', branchId: 'cen', name: 'Reading room', sleep: 'HOURS' });
    const dialog = await screen.findByRole('dialog', { name: dv.pairTitle('Reading room') });
    const link = await within(dialog).findByRole('textbox', { name: dv.pairLinkLabel });
    expect((link as HTMLInputElement).value).toBe(`${window.location.origin}/kiosk#pair=corp.k9.${'f'.repeat(64)}`);
    expect(within(dialog).getByRole('img', { name: /QR code/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: dv.copyLink })).toBeTruthy();
  });

  it('the More menu moves a kiosk to another branch, and a kiosk in use is switched off before it is deleted', async () => {
    const user = userEvent.setup();
    open();
    await user.click(within(await row('Front door')).getByRole('button', { name: rc.moreFor('Front door') }));
    const del = screen.getByRole('menuitem', { name: new RegExp(dv.delete) });
    expect(del.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getAllByText(dv.deleteNeedsOff).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('menuitem', { name: dv.move }));
    const dialog = await screen.findByRole('dialog', { name: dv.moveTitle('Front door') });
    expect(within(dialog).getByRole('combobox', { name: dv.moveTo })).toHaveProperty('value', 'nor');
    await user.click(within(dialog).getByRole('button', { name: dv.moveAction }));
    await waitFor(() => expect(calls.find((c) => c.action === 'kiosk-move')).toMatchObject({ orgId: 'corp', kioskId: 'k1', branchId: 'nor' }));
    expect(await screen.findByText(dv.moved('Front door', 'North'))).toBeTruthy();
  });

  it('a switched-off kiosk is paired again with a new link', async () => {
    const user = userEvent.setup();
    open();
    await user.click(within(await row('Old tablet')).getByRole('button', { name: rc.moreFor('Old tablet') }));
    expect(screen.queryByRole('menuitem', { name: dv.rename })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: dv.pairAgain }));
    await waitFor(() => expect(calls.find((c) => c.action === 'kiosk-pairAgain')).toMatchObject({ orgId: 'corp', kioskId: 'k5' }));
    expect(await screen.findByRole('dialog', { name: dv.pairTitle('Old tablet') })).toBeTruthy();
  });

  it('scanner phones and USB scanners come next: their tabs say so', async () => {
    open('/admin/devices?tab=phones');
    expect(screen.getByRole('tab', { name: dv.tabs.phones, selected: true })).toBeTruthy();
    expect(screen.getByText(dv.phonesEmpty)).toBeTruthy();
    expect(calls).toEqual([]);
  });
});
