import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScanPage } from '../admin/circulation/ScanPage';
import { navItemFor } from '../admin/nav';
import { scannedKind } from '../data/devices';
import { TEST_CARD } from '../data/kiosk';
import { SCAN_PAIRING_STORE, SCAN_PHONE_STORE, SCAN_SCREEN_PERMS, scanPhoneKey } from '../data/scanPhoneStore';
import { paths } from '../paths';
import { ScanPairPage } from '../scan/ScanPair';
import { dv } from '../strings/devices';

// The Scan screen of a scanner phone (docs/DEVICES.md §4, D141), the server faked at the Cloud Functions boundary and
// the reads in the data layer. The member's own panel is the Desk's (tested in desk.test.tsx), so it is a stand-in here.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as Sent[],
  respond: (() => ({})) as (data: Sent) => unknown,
  members: [] as unknown[],
  copy: null as unknown,
  elsewhere: null as unknown,
  transfers: [] as unknown[],
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', type: 'CORPORATE' },
    branches: [
      { id: 'b1', name: 'Central' },
      { id: 'b2', name: 'North' },
    ],
    moduleState: () => 'ON',
  }),
}));
vi.mock('../data/members', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/members')>()), searchMembers: async () => world.members }));
vi.mock('../data/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/inventory')>()),
  findCopy: async () => world.copy,
  locateCopy: async () => world.elsewhere,
  listLocations: async () => [
    { id: 'l1', code: 'A1', label: 'Fiction A1', kind: 'SHELF', status: 'ACTIVE' },
    { id: 'l2', code: 'B2', label: 'Children B2', kind: 'SHELF', status: 'ACTIVE' },
  ],
}));
vi.mock('../data/circulation', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/circulation')>()), listTransfers: async () => world.transfers }));
vi.mock('../admin/circulation/Desk', () => ({
  OpenMember: ({ member }: { member: { fullName: string } }) => <section aria-label="member">{member.fullName}</section>,
}));

const SECRET = 'S'.repeat(43);
const TOKEN = 'a'.repeat(64);
const phone = { orgId: 'o1', scanPhoneId: 'p1', name: 'Counter phone', branchId: 'b1', givenTo: null };
const copy = (over: Record<string, unknown>) => ({
  id: 'c1',
  code: 'BK-0001-01',
  barcode: 'BK-0001-01',
  bookId: 'bk1',
  bookCode: 'BK-0001',
  bookTitle: 'The Hobbit',
  owningBranchId: 'b1',
  currentBranchId: 'b1',
  locationId: null,
  status: 'AVAILABLE',
  condition: 'GOOD',
  acquisitionCostMinor: 0,
  activeLoanId: null,
  activeReservationId: null,
  lifetimeLoans: 3,
  ...over,
});
const refused = (reason: string, message: string) => Object.assign(new FirebaseError('functions/failed-precondition', message), { details: { reason } });

const open = () =>
  render(
    <MemoryRouter>
      <ScanPage />
    </MemoryRouter>,
  );
const paired = () => localStorage.setItem(SCAN_PHONE_STORE, `o1.p1.${SECRET}`);
const scan = async (user: ReturnType<typeof userEvent.setup>, code: string) => {
  await user.type(await screen.findByLabelText(dv.scanBox), `${code}{Enter}`);
};

beforeEach(() => {
  localStorage.clear();
  world.calls.length = 0;
  world.members = [];
  world.copy = null;
  world.elsewhere = null;
  world.transfers = [];
  world.respond = (d) => (d.action === 'scanPhones-seen' || d.action === 'scanPhones-pair' ? phone : {});
});

describe('pairing a scanner phone', () => {
  it('the pairing link is kept on the phone until someone signs in, without asking the server anything', async () => {
    window.history.replaceState(null, '', `/scan-pair#o1.p1.${TOKEN}`);
    render(
      <MemoryRouter>
        <ScanPairPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(localStorage.getItem(SCAN_PAIRING_STORE)).toBe(`o1.p1.${TOKEN}`));
    expect(world.calls).toEqual([]);
  });

  it('a link that is not a pairing link says so and keeps nothing', () => {
    window.history.replaceState(null, '', '/scan-pair#nonsense');
    render(
      <MemoryRouter>
        <ScanPairPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert').textContent).toBe(dv.pairBadLink);
    expect(localStorage.getItem(SCAN_PAIRING_STORE)).toBeNull();
  });

  it('once signed in, the phone pairs for that person with a secret made here, keeps its key and forgets the link', async () => {
    localStorage.setItem(SCAN_PAIRING_STORE, `o1.p1.${TOKEN}`);
    open();
    expect(await screen.findByText(dv.scanPaired('Counter phone'))).toBeTruthy();
    const pair = world.calls.find((c) => c.action === 'scanPhones-pair')!;
    expect(pair).toMatchObject({ orgId: 'o1', scanPhoneId: 'p1', token: TOKEN, secret: expect.stringMatching(/^[\w-]{43}$/) });
    expect(scanPhoneKey()).toEqual({ orgId: 'o1', scanPhoneId: 'p1', secret: pair.secret });
    expect(localStorage.getItem(SCAN_PAIRING_STORE)).toBeNull();
    await waitFor(() => expect(world.calls.find((c) => c.action === 'scanPhones-seen')).toMatchObject({ orgId: 'o1', scanPhoneId: 'p1', secret: pair.secret }));
    expect(await screen.findByLabelText(dv.scanBox)).toBeTruthy();
  });

  it('a pairing refused says why in plain words, and the link is not tried again', async () => {
    localStorage.setItem(SCAN_PAIRING_STORE, `o1.p1.${TOKEN}`);
    world.respond = () => refused('PHONE_NOT_YOURS', 'This phone is set up for Asha Rao. Ask a manager to change who uses it.');
    open();
    expect(await screen.findByText('This phone is set up for Asha Rao. Ask a manager to change who uses it.')).toBeTruthy();
    expect(screen.getByText(dv.scanNotPaired)).toBeTruthy();
    expect(localStorage.getItem(SCAN_PAIRING_STORE)).toBeNull();
    expect(scanPhoneKey()).toBeNull();
  });

  it('a phone never paired says how to pair it and asks the server nothing', async () => {
    open();
    expect(await screen.findByText(dv.scanNotPaired)).toBeTruthy();
    expect(screen.queryByLabelText(dv.scanBox)).toBeNull();
    expect(world.calls).toEqual([]);
  });

  it('a phone switched off forgets its key and says so', async () => {
    paired();
    world.respond = () => refused('PHONE_OFF', 'This phone has been switched off.');
    open();
    expect(await screen.findByText(dv.scanOff)).toBeTruthy();
    expect(screen.queryByLabelText(dv.scanBox)).toBeNull();
    expect(localStorage.getItem(SCAN_PHONE_STORE)).toBeNull();
  });
});

describe('scanning on the phone', () => {
  // 2026-12-22: a background check that fails (no internet, a busy server) must not throw away the counter's work.
  it('a later check that fails for any reason but PHONE_OFF keeps the member open, and says it will try again', async () => {
    paired();
    world.members = [{ id: 'm1', code: 'MEM-0042', fullName: 'Meera Iyer' }];
    const every = vi.spyOn(window, 'setInterval');
    try {
      const user = userEvent.setup();
      open();
      await scan(user, 'MEM-0042');
      expect(await screen.findByRole('region', { name: 'member' })).toBeTruthy();
      const recheck = every.mock.calls.find(([, ms]) => ms === 5 * 60_000)![0] as () => void;
      world.respond = (d) => (d.action === 'scanPhones-seen' ? new FirebaseError('functions/unavailable', 'Failed to fetch') : {});
      recheck();
      expect(await screen.findByText(dv.scanCheckFailed)).toBeTruthy();
      expect(screen.getByRole('region', { name: 'member' }).textContent).toBe('Meera Iyer');
      expect(screen.queryByText(dv.scanNotPaired)).toBeNull();
      expect(scanPhoneKey()).not.toBeNull();
      // The next check that works clears the note.
      world.respond = (d) => (d.action === 'scanPhones-seen' ? phone : {});
      recheck();
      await waitFor(() => expect(screen.queryByText(dv.scanCheckFailed)).toBeNull());
      expect(screen.getByRole('region', { name: 'member' })).toBeTruthy();
    } finally {
      every.mockRestore();
    }
  });

  it('a member card opens the member, as at the Desk', async () => {
    paired();
    world.members = [{ id: 'm1', code: 'MEM-0042', fullName: 'Meera Iyer' }];
    const user = userEvent.setup();
    open();
    await scan(user, 'mem-0042');
    expect((await screen.findByRole('region', { name: 'member' })).textContent).toBe('Meera Iyer');
  });

  it('a book on loan is taken back with the Desk’s own action', async () => {
    paired();
    world.copy = copy({ status: 'ISSUED', locationId: null, activeLoanId: 'ln1' });
    const user = userEvent.setup();
    open();
    await scan(user, 'BK-0001-01');
    expect(await screen.findByRole('heading', { name: dv.copyTitle('The Hobbit') })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: dv.copyReturn }));
    expect(await screen.findByText(dv.copyReturned)).toBeTruthy();
    expect(world.calls.find((c) => c.action === 'circulation-return')).toMatchObject({ orgId: 'o1', branchId: 'b1', barcodes: ['BK-0001-01'] });
  });

  it('a book here shows its shelf and is shelved on the one chosen', async () => {
    paired();
    world.copy = copy({ locationId: 'l1' });
    world.respond = (d) => (d.action === 'scanPhones-seen' ? phone : d.action === 'copies-shelve' ? { shelved: 1 } : {});
    const user = userEvent.setup();
    open();
    await scan(user, 'BK-0001-01');
    expect(await screen.findByText(`${dv.copyShelf}: Fiction A1`)).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(dv.copyShelveOn), 'l2');
    await user.click(screen.getByRole('button', { name: dv.copyShelve }));
    expect(await screen.findByText(dv.copyShelved('Children B2'))).toBeTruthy();
    expect(world.calls.find((c) => c.action === 'copies-shelve')).toMatchObject({ orgId: 'o1', branchId: 'b1', locationId: 'l2', copyIds: ['c1'] });
  });

  it('a book on its way here from another branch says where it is, and is received from its transfer', async () => {
    paired();
    world.elsewhere = {
      copyId: 'c9',
      code: 'BK-0009-01',
      bookId: 'bk9',
      bookTitle: 'Matilda',
      status: 'IN_TRANSIT',
      currentBranchId: 'b2',
      currentBranchName: 'North',
      owningBranchName: 'North',
      canOpen: false,
    };
    world.transfers = [
      {
        id: 'tr1',
        fromBranchId: 'b2',
        toBranchId: 'b1',
        status: 'IN_TRANSIT',
        items: [{ copyId: 'c9', code: 'BK-0009-01', barcode: 'BK-0009-01', bookTitle: 'Matilda', received: false, conditionIn: null }],
        itemCount: 1,
        note: null,
        createdAt: null,
      },
    ];
    world.respond = (d) => (d.action === 'scanPhones-seen' ? phone : d.action === 'transfers-receive' ? { transferId: 'tr1', complete: true, shelved: 0, allocated: [] } : {});
    const user = userEvent.setup();
    open();
    await scan(user, 'BK-0009-01');
    expect(await screen.findByText(dv.copyElsewhere('North'))).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: dv.copyReceive }));
    expect(await screen.findByText(dv.copyReceived)).toBeTruthy();
    expect(world.calls.find((c) => c.action === 'transfers-receive')).toMatchObject({ orgId: 'o1', transferId: 'tr1', items: [{ barcode: 'BK-0009-01' }] });
  });

  it('a code that is nothing here says so', async () => {
    paired();
    const user = userEvent.setup();
    open();
    await scan(user, 'XYZ-1');
    expect(await screen.findByText(dv.scanNothing('XYZ-1'))).toBeTruthy();
  });

  it('asks whether a staff card works, new or printed before, and says so; the test card needs no look-up', async () => {
    paired();
    const cards: Record<string, unknown> = {
      'STORYMAZE-STAFF:ABCDEFGHJKLM': { state: 'WORKS', name: 'Asha Rao', cardNo: 'IDC-00001' },
      'STORIES-STAFF:NPQRSTUVWXYZ': { state: 'CANCELLED', name: 'Ravi Kumar', cardNo: 'IDC-00002' },
      'STORYMAZE-STAFF:ZZZZZZZZZZZZ': { state: 'LEFT', name: null, cardNo: null },
    };
    world.respond = (d) => (d.action === 'scanPhones-seen' ? phone : d.action === 'idCards-scan' ? cards[d.scanned as string] : {});
    const user = userEvent.setup();
    open();
    await scan(user, 'STORYMAZE-STAFF:ABCDEFGHJKLM');
    expect(await screen.findByText(`${dv.scanStaffWorks('Asha Rao', 'IDC-00001')} ${dv.scanStaffCard}`)).toBeTruthy();
    await scan(user, 'STORIES-STAFF:NPQRSTUVWXYZ');
    expect(await screen.findByText(dv.scanStaffState.CANCELLED('IDC-00002'))).toBeTruthy();
    await scan(user, 'STORYMAZE-STAFF:ZZZZZZZZZZZZ');
    expect(await screen.findByText(dv.scanStaffState.LEFT(null))).toBeTruthy();
    await scan(user, TEST_CARD);
    expect(await screen.findByText(dv.scanTestCard)).toBeTruthy();
    expect(world.calls.map((c) => c.action)).toEqual(['scanPhones-seen', 'idCards-scan', 'idCards-scan', 'idCards-scan']);
    expect(world.calls[1]).toMatchObject({ orgId: 'o1', branchId: 'b1', scanned: 'STORYMAZE-STAFF:ABCDEFGHJKLM' });
  });

  it('still says it is a staff card when the look-up fails', async () => {
    paired();
    world.respond = (d) => (d.action === 'scanPhones-seen' ? phone : d.action === 'idCards-scan' ? new FirebaseError('functions/unavailable', 'Failed to fetch') : {});
    const user = userEvent.setup();
    open();
    await scan(user, 'STORIES-STAFF:ABCDEFGHJKLM');
    expect(await screen.findByText(dv.scanOldStaffCard)).toBeTruthy();
  });
});

describe('what a scanned code is', () => {
  it('tells new and old staff cards, the test card and codes to look up apart', () => {
    expect(scannedKind('STORYMAZE-STAFF:ABCDEFGHJKLM')).toBe('STAFF_CARD');
    expect(scannedKind(' STORIES-STAFF:ABCDEFGHJKLM\n')).toBe('OLD_STAFF_CARD');
    expect(scannedKind(TEST_CARD)).toBe('TEST_CARD');
    expect(scannedKind('MEM-0042')).toBe('LOOK_UP');
    expect(scannedKind('STORYMAZE:ABC')).toBe('LOOK_UP');
    expect(scannedKind('   ')).toBe('EMPTY');
  });
});

describe('who may use a scanner phone', () => {
  it('the Scan screen’s page asks for the same rights as pairing a phone (and the sign-in gate)', () => {
    expect(navItemFor(paths.adminScan)?.requires).toEqual(SCAN_SCREEN_PERMS);
  });
});
