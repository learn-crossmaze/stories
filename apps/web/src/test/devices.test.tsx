import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScanPhone } from '../data/devices';
import { type Kiosk, TEST_CARD } from '../data/kiosk';
import { dv } from '../strings/devices';
import { rc } from '../strings/records';

// Organisation → Devices (docs/HRMS.md §8, D140): a branch's kiosks with their state in plain words, added from any
// computer with a one-time pairing link, and looked after from each kiosk's More menu. The server is faked.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({ calls: [] as unknown[], kiosks: [] as unknown[], phones: [] as unknown[], scanners: [] as unknown[], modules: {} as Record<string, string> }));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'kiosk-list') return { data: { kiosks: world.kiosks } };
    if (data.action === 'kiosk-create') return { data: { kioskId: 'k9', pairExpiresAt: '2026-12-22T05:05:00Z' } };
    if (data.action === 'kiosk-pairLink') return { data: { orgId: 'corp', kioskId: data.kioskId, token: 'f'.repeat(64), expiresAt: '2026-12-22T05:05:00Z' } };
    if (data.action === 'scanPhones-list') return { data: { phones: world.phones } };
    if (data.action === 'scanPhones-staff') return { data: { staff: [{ uid: 'u-asha', name: 'Asha Rao' }] } };
    if (data.action === 'scanPhones-create') return { data: { scanPhoneId: 'p9', pairExpiresAt: '2026-12-22T05:05:00Z' } };
    if (data.action === 'scanPhones-pairLink') return { data: { orgId: 'corp', scanPhoneId: data.scanPhoneId, token: 'e'.repeat(64), expiresAt: '2026-12-22T05:05:00Z' } };
    if (data.action === 'usbScanners-list') return { data: { scanners: world.scanners } };
    if (data.action === 'usbScanners-assets') return { data: { assets: [{ assetId: 'a1', tag: 'AST-0007', name: '2-D imager' }] } };
    if (data.action === 'usbScanners-save') return { data: { usbScannerId: 's9' } };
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
    moduleState: (key: string) => world.modules[key] ?? 'ON',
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
  world.modules = {};
  world.phones = [];
  world.scanners = [];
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

  // 2026-12-22: the Scanner phones and USB scanners tabs, until now placeholders, are in use (docs/DEVICES.md, D141).
  it('a scanner phone is added with who uses it, paired from a link, and listed with who used it last', async () => {
    world.phones = [
      phone({}),
      phone({ scanPhoneId: 'p2', name: 'Asha’s phone', givenTo: { uid: 'u-asha', name: 'Asha Rao' }, status: 'REVOKED', revokeReason: 'Lost', lastSeenAt: null, lastSeenBy: null }),
    ];
    const user = userEvent.setup();
    open('/admin/devices?tab=phones');
    expect(screen.getByRole('tab', { name: dv.tabs.phones, selected: true })).toBeTruthy();
    const counter = await row('Counter phone');
    expect(within(counter).getByText(dv.givenToBranch)).toBeTruthy();
    expect(within(counter).getByText(dv.phoneStateWorking)).toBeTruthy();
    expect(within(counter).getByText(/^Ravi Kumar · /)).toBeTruthy();
    expect(within(await row('Asha’s phone')).getByText(dv.stateOff)).toBeTruthy();
    await user.type(screen.getByLabelText(dv.phoneName), 'Desk phone');
    await user.selectOptions(screen.getByLabelText(dv.givenTo), 'u-asha');
    await user.click(screen.getByRole('button', { name: dv.setUpPhone }));
    await waitFor(() => expect(calls.find((c) => c.action === 'scanPhones-create')).toMatchObject({ orgId: 'corp', branchId: 'cen', name: 'Desk phone', givenToUid: 'u-asha' }));
    const dialog = await screen.findByRole('dialog', { name: dv.pairTitle('Desk phone') });
    expect(within(dialog).getByLabelText(dv.pairLinkLabel)).toHaveProperty('value', `${window.location.origin}/scan-pair#corp.p9.${'e'.repeat(64)}`);
  });

  it('a phone in use is switched off with a reason before it can be deleted', async () => {
    world.phones = [phone({})];
    const user = userEvent.setup();
    open('/admin/devices?tab=phones');
    await user.click(within(await row('Counter phone')).getByRole('button', { name: rc.moreFor('Counter phone') }));
    expect(screen.getByRole('menuitem', { name: new RegExp(dv.delete) }).getAttribute('aria-disabled')).toBe('true');
    await user.click(screen.getByRole('menuitem', { name: dv.switchOff }));
    const dialog = await screen.findByRole('dialog', { name: dv.switchOffTitle('Counter phone') });
    expect(within(dialog).getByText(dv.phoneSwitchOffBody)).toBeTruthy();
  });

  it('lists the branch’s USB scanners with desk, asset and last test, and adds one linked to the asset register', async () => {
    world.scanners = [
      {
        usbScannerId: 's1',
        name: 'Counter scanner',
        branchId: 'cen',
        connection: 'USB',
        desk: 'Front counter',
        model: 'Zebra DS2208',
        asset: { assetId: 'a1', tag: 'AST-0007', name: '2-D imager' },
        lastTest: { result: 'BARCODES_ONLY', at: '2026-12-22T04:00:00Z', by: { uid: 'me', name: 'Ravi Kumar' } },
        createdAt: null,
      },
    ];
    const user = userEvent.setup();
    open('/admin/devices?tab=usb');
    const r = await row('Counter scanner');
    expect(within(r).getByText('Front counter')).toBeTruthy();
    expect(within(r).getByRole('link', { name: 'AST-0007' })).toBeTruthy();
    expect(within(r).getByText(dv.testBarcodesOnly)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: dv.addScanner }));
    const dialog = await screen.findByRole('dialog', { name: dv.usbAddTitle });
    await user.type(within(dialog).getByLabelText(dv.scannerName), 'Kids scanner');
    await user.selectOptions(within(dialog).getByLabelText(dv.connection), 'BLUETOOTH');
    await user.type(within(dialog).getByLabelText(dv.desk), 'Children’s corner');
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'AST-0007 · 2-D imager' })).toBeTruthy());
    await user.selectOptions(within(dialog).getByLabelText(dv.asset), 'a1');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((c) => c.action === 'usbScanners-save')).toMatchObject({
        orgId: 'corp',
        branchId: 'cen',
        name: 'Kids scanner',
        connection: 'BLUETOOTH',
        desk: 'Children’s corner',
        assetId: 'a1',
      }),
    );
  });

  it('“Test a scanner” shows what it typed, says cards and labels are QR codes, and notes the result', async () => {
    world.scanners = [{ usbScannerId: 's1', name: 'Counter scanner', branchId: 'cen', connection: 'USB', desk: '', model: '', asset: null, lastTest: null, createdAt: null }];
    const user = userEvent.setup();
    open('/admin/devices?tab=usb');
    expect(await screen.findByText(dv.testScannerIntro)).toBeTruthy();
    await user.click(screen.getByLabelText(dv.testBox));
    await user.keyboard('STORYMAZE-STAFF:ABCDEFGHJKLM{Enter}');
    expect(await screen.findByText(dv.testRead('STORYMAZE-STAFF:ABCDEFGHJKLM'))).toBeTruthy();
    expect(screen.getByText(dv.testKind.STAFF_CARD)).toBeTruthy();
    expect(screen.getByText(dv.testOk)).toBeTruthy();
    await user.keyboard('STORIES-STAFF:ABCDEFGHJKLM{Enter}');
    expect(await screen.findByText(dv.testKind.OLD_STAFF_CARD)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: dv.testSaveQr }));
    await waitFor(() => expect(calls.find((c) => c.action === 'usbScanners-recordTest')).toMatchObject({ orgId: 'corp', usbScannerId: 's1', result: 'READS_QR' }));
  });

  // 2026-12-22: a member number, a copy code or an ISBN may be a barcode a 1-D scanner read: only a QR-only code, scanned
  // (not typed or pasted), says the scanner reads QR codes.
  it('“Test a scanner” never says a barcode, or text pasted in, proves the scanner reads QR codes', async () => {
    const user = userEvent.setup();
    open('/admin/devices?tab=usb');
    await user.click(await screen.findByLabelText(dv.testBox));
    await user.keyboard('9780261103344{Enter}');
    expect(await screen.findByText(dv.testRead('9780261103344'))).toBeTruthy();
    expect(screen.getByText(dv.testKind.LOOK_UP)).toBeTruthy();
    expect(screen.getByText(dv.testNotProven)).toBeTruthy();
    expect(screen.queryByText(dv.testOk)).toBeNull();
    await user.paste(TEST_CARD);
    await user.keyboard('{Enter}');
    expect(await screen.findByText(dv.testKind.TEST_CARD)).toBeTruthy();
    expect(screen.getByText(dv.testPasted)).toBeTruthy();
    expect(screen.queryByText(dv.testOk)).toBeNull();
    await user.keyboard(`${TEST_CARD}{Enter}`);
    await waitFor(() => expect(screen.getByText(dv.testOk)).toBeTruthy());
    expect(screen.queryByText(dv.testPasted)).toBeNull();
  });

  it('shows each tab only while its module is on', async () => {
    world.modules = { scanners: 'OFF' };
    open('/admin/devices?tab=phones');
    expect(screen.queryByRole('tab', { name: dv.tabs.phones })).toBeNull();
    expect(screen.getByRole('tab', { name: dv.tabs.kiosks, selected: true })).toBeTruthy();
    world.modules = { kiosk: 'OFF' };
    open('/admin/devices');
    expect(screen.getAllByRole('tab', { name: dv.tabs.phones, selected: true }).length).toBeGreaterThan(0);
  });
});

const phone = (over: Partial<ScanPhone>): ScanPhone => ({
  scanPhoneId: 'p1',
  name: 'Counter phone',
  branchId: 'cen',
  status: 'ACTIVE',
  givenTo: null,
  pairExpiresAt: null,
  pairedAt: '2026-12-20T04:10:00Z',
  pairedBy: { uid: 'me', name: 'Ravi Kumar' },
  lastSeenAt: '2026-12-22T04:35:00Z',
  lastSeenBy: { uid: 'u-ravi', name: 'Ravi Kumar' },
  createdAt: '2026-12-20T04:00:00Z',
  createdBy: { uid: 'me', name: 'Ravi Kumar' },
  revokedAt: null,
  revokeReason: null,
  ...over,
});
