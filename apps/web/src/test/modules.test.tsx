import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import type { NavItem } from '../admin/nav';
import type { ModuleConfig, ModuleKey, ModuleState } from '../data/modules';
import { paths } from '../paths';
import { ct } from '../strings/control';

// Master Control → Modules in the staff console: the menu without what is switched off (and with what is coming soon
// greyed out), the counts, the page guard, and the page where a Super Admin sets the switches. The server refuses a
// switched-off module whatever the console shows (functions/test/emulator/modules.test.ts).
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: true, o: {} } as StoriesClaims,
  states: {} as Record<string, 'ON' | 'UPCOMING' | 'COMING_SOON' | 'OFF'>,
  stored: { states: {}, branches: {} } as unknown,
  sent: [] as unknown[][],
  reloadModules: vi.fn(),
  orgType: 'CORPORATE' as 'CORPORATE' | 'FRANCHISE',
}));

vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze Corporate', type: world.orgType },
    branches: [
      { id: 'cen', name: 'Central', code: 'CEN', status: 'ACTIVE' },
      { id: 'nth', name: 'North', code: 'NTH', status: 'ACTIVE' },
    ],
    branchName: (id: string) => ({ cen: 'Central', nth: 'North' })[id] ?? id,
    moduleState: (key: string) => world.states[key] ?? 'ON',
    reloadModules: world.reloadModules,
  }),
}));
vi.mock('../data/modules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/modules')>()),
  readModules: async () => world.stored,
  setModules: async (...args: unknown[]) => {
    world.sent.push(args);
    return { changed: Object.keys(args[2] as object) };
  },
}));

const { ALL_ON, isGroup, pageOn, visibleMenu, visibleNav } = await import('../admin/nav');
const { onlyOn } = await import('../admin/attention');
const { ModuleGate } = await import('../admin/guards');
const { ModulesPage } = await import('../admin/control/Modules');
const { configOf, moduleStateAt, onSomewhere, seenConfig, seenState, workingState } = await import('../data/modules');

const claims = (o: StoriesClaims['o'], sa = false): StoriesClaims => ({ v: 1, sa, o });
const lib = claims({ corp: { r: ['LIB'], b: ['cen'] } });
const hr = claims({ corp: { r: ['HR'], b: ['*'] } });
const web = claims({ corp: { r: ['WEB'], b: ['*'] } });
const stateOf = (states: Partial<Record<ModuleKey, ModuleState>>) => (k: ModuleKey) => states[k] ?? 'ON';
const soon = (i: NavItem) => (i.soon ? `${i.label} (soon)` : i.upcoming ? `${i.label} (upcoming)` : i.label);
const item = (i: NavItem) => (i.tabs ? `${soon(i)} [${i.tabs.map(soon).join(', ')}]` : soon(i));
const menu = (c: StoriesClaims, states: Partial<Record<ModuleKey, ModuleState>>) =>
  visibleMenu(c, 'corp', stateOf(states)).map((e) => (isGroup(e) ? `${e.label}: ${e.items.map(item).join(', ')}` : item(e)));
const labels = (c: StoriesClaims, states: Partial<Record<ModuleKey, ModuleState>>) => visibleNav(c, 'corp', stateOf(states)).map((i) => i.label);

beforeEach(() => {
  cleanup();
  world.claims = claims({}, true);
  world.states = {};
  world.stored = { states: {}, branches: {} };
  world.sent.length = 0;
  world.reloadModules.mockReset();
  world.orgType = 'CORPORATE';
});

describe('the menu follows the switches where the person works', () => {
  // 2026-12-22: one entry per module, its pages as tabs (D93), written "Module [Tab, Tab]"; the same pages as before.
  const MY = 'My employment [My profile, My attendance, My leave, My payslips, Complete my profile, My circulars, My assets, Resignation]';

  it('leaves out a page whose module is Off, and keeps one Coming soon greyed out', () => {
    expect(menu(lib, { deliveries: 'OFF', reservations: 'COMING_SOON' })).toEqual([
      'Dashboard',
      // Enquiries came on 2026-12-18 (docs/ENQUIRIES.md); Birthdays and Missing details joined Members the same day;
      // Letters and certificates and Shop orders came on 2026-12-19 (docs/MEMBER_LETTERS.md, docs/SHOP.md).
      'Members & enquiries: Enquiries [Enquiries, Enquiries overview], Members [Members, Birthdays, Missing details], Letters and certificates, Shop orders, Website [Website overview, Blog]',
      'Staff: Training hub',
      // Scan, the Scan screen of scanner phones, joined Circulation on 2026-12-22 (docs/DEVICES.md §4).
      'Circulation: Circulation desk, Reservations (soon), Transfers, Scan',
      'Collection: Catalogue [Catalogue, Receive books], Inventory [Inventory, Shelve books]',
      // 2026-12-18: a Librarian reports problems, fills in the checklists and sees the branch's assets (docs/BRANCH_OPS.md;
      // D67). Stock, Event photos and Partners came on 2026-12-19; the incident register and the password vault on
      // 2026-12-20 (docs/INCIDENTS.md, docs/VAULT.md). 2026-12-24: Facility's tabs are Tasks and Checklists for a
      // Librarian, and Report a problem is a menu entry of its own (docs/FACILITY.md, D162).
      'Operations: Incidents, Facility [Tasks, Checklists], Report a problem, Passwords, Assets [Assets, Asset report], Stock, Event photos, Partners',
      // The cash book and expenses came on 2026-12-18 (docs/CASHBOOK.md, docs/EXPENSES.md): a Librarian keeps the
      // branch's cash and raises expenses. Purchasing and Tax invoices came on 2026-12-19 (docs/PURCHASING.md,
      // docs/INVOICES.md). 2026-12-22: orders, bills, payments and vendors are one page, Purchases & payments (D111), and
      // the cash book is called Cash at branch (D130).
      'Finance: Membership payments [Payments & refunds], Purchases & payments [Orders, bills and payments, Purchasing reports], Cash at branch [Cash at branch, Cash reports], Tax invoices',
      'Analytics: Overviews [Members overview, Lending overview, Catalogue overview]',
      // 2026-12-18: one's own resignation (docs/HRMS.md §16), and one's circulars and the assets one holds
      // (docs/BRANCH_OPS.md §3–4). 2026-12-20: My interviews only for those booked to interview (docs/HIRING.md §1).
      MY,
      'Help',
    ]);
    expect(menu(lib, { hiring: 'OFF' }).find((g) => g.startsWith('My employment'))).toBe(
      'My employment [My profile, My attendance, My leave, My payslips, My deliveries, Complete my profile, My circulars, My assets, Resignation]',
    );
    expect(menu(lib, { enquiries: 'OFF' }).find((g) => g.startsWith('Members & enquiries'))).not.toMatch(/Enquiries \[/);
    // Each of the upkeep pages follows its own module; all three Off, Facility and Assets go (2026-12-18, D67).
    // 2026-12-24: Report a problem goes with Facility tasks (D162); Checklists stays while its own module is on.
    expect(menu(lib, { assets: 'OFF' }).find((g) => g.startsWith('Operations'))).toBe(
      'Operations: Incidents, Facility [Tasks, Checklists], Report a problem, Passwords, Stock, Event photos, Partners',
    );
    expect(menu(lib, { upkeep: 'OFF' }).find((g) => g.startsWith('Operations'))).toBe(
      'Operations: Incidents, Facility [Checklists], Passwords, Assets [Assets, Asset report], Stock, Event photos, Partners',
    );
    expect(menu(lib, { upkeep: 'OFF', checklists: 'OFF', assets: 'OFF' }).find((g) => g.startsWith('Operations'))).toBe('Operations: Incidents, Passwords, Stock, Event photos, Partners');
    expect(menu(lib, { circulars: 'OFF', assets: 'OFF' }).find((g) => g.startsWith('My employment'))).not.toMatch(/My circulars|My assets/);
    // Purchases & payments covers two modules: it stays while either is on, and goes with both (2026-12-22, D93, D111).
    expect(menu(lib, { purchasing: 'OFF' }).find((g) => g.startsWith('Finance'))).toBe(
      'Finance: Membership payments [Payments & refunds], Purchases & payments [Orders, bills and payments], Cash at branch [Cash at branch, Cash reports], Tax invoices',
    );
    expect(menu(lib, { expenses: 'OFF' }).find((g) => g.startsWith('Finance'))).toBe(
      'Finance: Membership payments [Payments & refunds], Purchases & payments [Orders, bills and payments, Purchasing reports], Cash at branch [Cash at branch, Cash reports], Tax invoices',
    );
    expect(menu(lib, { purchasing: 'OFF', expenses: 'OFF' }).find((g) => g.startsWith('Finance'))).toBe(
      'Finance: Membership payments [Payments & refunds], Cash at branch [Cash at branch, Cash reports], Tax invoices',
    );
    // Quick find and the Dashboard only offer what can be opened.
    expect(labels(lib, { reservations: 'COMING_SOON' })).not.toContain('Reservations');
    expect(labels(lib, {})).toContain('Reservations');
  });

  it('lists an Upcoming module only for a Super Admin, to open and try; staff don’t see it at all (D94)', () => {
    const sa = claims({}, true);
    // 2026-12-22: with Scan, the Scan screen of scanner phones (docs/DEVICES.md §4).
    const circulation = (who: StoriesClaims, states: Partial<Record<ModuleKey, ModuleState>>) => menu(who, states).find((g) => g.startsWith('Circulation'));
    expect(circulation(sa, { reservations: 'UPCOMING' })).toBe('Circulation: Circulation desk, Reservations (upcoming), Transfers, Scan, Deliveries');
    expect(circulation(sa, { reservations: 'OFF' })).toBe('Circulation: Circulation desk, Transfers, Scan, Deliveries');
    // Coming soon is greyed out for a Super Admin too: no one opens it.
    expect(circulation(sa, { reservations: 'COMING_SOON' })).toBe('Circulation: Circulation desk, Reservations (soon), Transfers, Scan, Deliveries');
    // Quick find offers it to them (it opens); not a Coming soon one.
    expect(labels(sa, { reservations: 'UPCOMING' })).toContain('Reservations');
    expect(labels(sa, { reservations: 'COMING_SOON' })).not.toContain('Reservations');
    // Staff meet Upcoming as Off (the console's switches go through seenState); the menu leaves it out even if not.
    expect(seenState('UPCOMING', false)).toBe('OFF');
    expect(seenState('UPCOMING', true)).toBe('UPCOMING');
    expect(circulation(lib, { reservations: seenState('UPCOMING', false) })).toBe('Circulation: Circulation desk, Transfers, Scan, Deliveries');
    expect(circulation(lib, { reservations: 'UPCOMING' })).toBe('Circulation: Circulation desk, Transfers, Scan, Deliveries');
    expect(labels(lib, { reservations: 'UPCOMING' })).not.toContain('Reservations');
  });

  it('drops a group with nothing left in it, and the module’s pages in other groups', () => {
    // Operations keeps the password vault and the print kit (2026-12-20) when the Website is off; with them off too,
    // the group goes. Members & enquiries goes with the Website for a Website Editor (its Submissions and Calls too).
    // 2026-12-24: everyone on staff reports problems, so a Website Editor keeps Facility and Report a problem too.
    expect(menu(web, { website: 'OFF' })).toEqual([
      'Dashboard',
      'Staff: Training hub',
      'Collection: Catalogue [Catalogue], Inventory [Inventory]',
      'Operations: Facility [Tasks], Report a problem, Passwords, Print & brand kit',
      'Analytics: Overviews [Catalogue overview]',
      MY,
      'Help',
    ]);
    // With Facility off as well (2026-12-24), Operations has nothing left for them and goes.
    const kitOff = { vault: 'OFF', printkit: 'OFF', upkeep: 'OFF' } as const;
    expect(menu(web, { website: 'OFF', ...kitOff })).toEqual([
      'Dashboard',
      'Staff: Training hub',
      'Collection: Catalogue [Catalogue], Inventory [Inventory]',
      'Analytics: Overviews [Catalogue overview]',
      MY,
      'Help',
    ]);
    // The overviews are a module of their own: off, they leave Analytics, and a group with nothing else goes.
    expect(menu(web, { website: 'OFF', insights: 'OFF', ...kitOff })).toEqual(['Dashboard', 'Staff: Training hub', 'Collection: Catalogue [Catalogue], Inventory [Inventory]', MY, 'Help']);
    // Birthdays and Missing details are modules of their own: off, the group goes for someone who sees only them.
    expect(menu(hr, { birthdays: 'OFF', missingDetails: 'OFF' }).slice(1, 3)).toEqual([expect.stringMatching(/^Staff: /), expect.stringMatching(/^Operations: /)]);
    // Help stays for everyone; the Training hub is a module of its own, under Staff (2026-12-22, D93).
    expect(menu(web, { training: 'OFF' }).filter((g) => g.startsWith('Staff'))).toEqual([]);
    expect(menu(web, { training: 'OFF' }).at(-1)).toBe('Help');
    expect(menu(hr, { payroll: 'COMING_SOON', hrDocuments: 'OFF' })).toEqual([
      'Dashboard',
      // Birthdays and Missing details cover staff too (2026-12-18).
      'Members & enquiries: Members [Birthdays, Missing details]',
      // Kiosks came on 2026-12-19 (module `kiosk`, docs/HRMS.md §8), for those who manage a branch's kiosks.
      // Holiday calendar and Leave policies came on 2026-12-19 (modules `attendance` and `leave`, docs/HRMS.md §8, §9).
      // 2026-12-18: Org chart and Resignations (module `people`), Hiring (module `hiring`), Reporting lines and notice,
      // My interviews and Resignation (docs/HRMS.md §15–16, docs/HIRING.md). Documents and Letters go with HR documents.
      'Staff: Employees [People, ID cards, Overview, Org chart, Review data, Resignations], Attendance [Attendance, Holiday calendar], Leave, Payroll (soon), Hiring [Job openings, Website applications], Circulars, Training hub',
      // 2026-12-18: HR reports problems and sees the assets (docs/BRANCH_OPS.md; D67); the incident register and the
      // password vault came on 2026-12-20 (docs/INCIDENTS.md, docs/VAULT.md). 2026-12-24: Facility's Tasks tab and
      // Report a problem (docs/FACILITY.md, D162).
      'Operations: Incidents, Facility [Tasks], Report a problem, Passwords, Assets [Assets, Asset report]',
      // 2026-12-18: HR raises expenses and approves those above a branch's limit (docs/EXPENSES.md).
      // 2026-12-22: on Purchases & payments' one page (D111); HR may hold staff petty cash (docs/STAFF_CASH.md, D131).
      'Finance: Purchases & payments [Orders, bills and payments, Expense reports], Staff petty cash',
      'Analytics: Monthly report',
      // 2026-12-22: Departments are under Settings → Master data (D95); "Staff access" is now Users (D96); Kiosks are
      // Devices (D140).
      'Organisation: Branches, Users, Devices, Audit log',
      // A tab coming soon is listed greyed out in the menu's list of tabs, and left out of the module's page (D93).
      // 2026-12-22: the staff settings are sections of Master Control, in its order, and Job titles & checklists and
      // Departments are Master data (D95).
      'Settings: Master Control [Reporting lines and notice, Staff details, Shifts and holidays, Leave types, Leave policies, Payroll settings (soon)], Master data [Job titles & checklists, Departments]',
      'My employment [My profile, My attendance, My leave, My payslips (soon), Complete my profile, My circulars, My assets, Resignation]',
      'Help',
    ]);
  });

  it('with every module On (and before the switches are read) the menu is as it always was', () => {
    expect(visibleMenu(hr, 'corp', ALL_ON)).toEqual(visibleMenu(hr, 'corp'));
    expect(visibleNav(claims({}, true), 'corp').map((i) => i.label)).toContain(ct.navModules);
  });

  it('knows the page a link opens, a tab or filter after it included', () => {
    const off = stateOf({ deliveries: 'OFF' });
    expect(pageOn(`${paths.opsDeliveries}?tab=RETURNING`, off)).toBe(false);
    expect(pageOn(paths.adminMembers, off)).toBe(true);
    expect(pageOn(paths.setup, off)).toBe(true);
    // The counts beside the menu items: a switched-off page's count is not shown, nor added to the total.
    expect(onlyOn({ [paths.opsDeliveries]: 3, [paths.adminDesk]: 2 }, off)).toEqual({ [paths.adminDesk]: 2 });
  });
});

describe('the switches, as the server combines them', () => {
  const cfg: ModuleConfig = { states: { deliveries: 'OFF', payroll: 'COMING_SOON' }, branches: { nth: { deliveries: 'ON' }, cen: { payroll: 'OFF' } } };

  it('a branch’s own state, else the organization’s, else On', () => {
    expect(moduleStateAt(cfg, 'deliveries', 'nth')).toBe('ON');
    expect(moduleStateAt(cfg, 'deliveries', 'cen')).toBe('OFF');
    expect(moduleStateAt(cfg, 'deliveries', null)).toBe('OFF');
    expect(moduleStateAt(cfg, 'payroll', 'cen')).toBe('OFF');
    expect(moduleStateAt(cfg, 'payroll', 'nth')).toBe('COMING_SOON');
    expect(moduleStateAt(cfg, 'desk', 'nth')).toBe('ON');
  });

  it('the Website is head office’s: its one switch, whatever the organization or branch says', () => {
    const cfg: ModuleConfig = { states: { website: 'OFF' }, branches: { cen: { website: 'ON' } } };
    expect(workingState(cfg, {}, 'website', 'cen')).toBe('ON');
    expect(workingState(cfg, { website: 'OFF' }, 'website', 'cen')).toBe('OFF');
    expect(workingState(configOf(undefined), { website: 'COMING_SOON' }, 'website', null)).toBe('COMING_SOON');
    // Every other module as before.
    expect(workingState({ states: { desk: 'OFF' }, branches: { cen: { desk: 'ON' } } }, { website: 'OFF' }, 'desk', 'cen')).toBe('ON');
  });

  // 2026-12-20: policy circulars have one switch for the whole organization (docs/DECISIONS.md D68).
  it('policy circulars follow the organization’s switch at every branch', () => {
    const cfg: ModuleConfig = { states: { circulars: 'OFF' }, branches: { cen: { circulars: 'ON' } } };
    expect(moduleStateAt(cfg, 'circulars', 'cen')).toBe('OFF');
    expect(onSomewhere(cfg, 'circulars')).toBe(false);
    expect(onSomewhere({ states: { assets: 'OFF' }, branches: { cen: { assets: 'ON' } } }, 'assets')).toBe(true);
  });

  it('ignores what it doesn’t know (a newer build may have stored more)', () => {
    expect(configOf({ states: { desk: 'OFF', cashBook: 'OFF', leave: 'MAYBE' }, branches: { cen: { desk: 'ON', tasks: 'ON' }, bad: 'x' } })).toEqual({
      states: { desk: 'OFF' },
      branches: { cen: { desk: 'ON' }, bad: {} },
    });
    expect(configOf(undefined)).toEqual({ states: {}, branches: {} });
  });
});

describe('a page of a module that is not On', () => {
  it('says the module is switched off, or coming soon, in place of the page', () => {
    // 2026-12-22: as staff (a Super Admin opens an Upcoming module, D94, tested below).
    world.claims = hr;
    world.states = { deliveries: 'OFF', payroll: 'COMING_SOON' };
    render(
      <>
        <ModuleGate module="deliveries">
          <p>Deliveries page</p>
        </ModuleGate>
        <ModuleGate module="payroll">
          <p>Payroll page</p>
        </ModuleGate>
        <ModuleGate module="desk">
          <p>Desk page</p>
        </ModuleGate>
        <ModuleGate module={undefined}>
          <p>Members page</p>
        </ModuleGate>
      </>,
    );
    expect(screen.getByText(ct.moduleOffTitle('Home delivery'))).toBeTruthy();
    expect(screen.getByText(ct.moduleSoonTitle('Payroll'))).toBeTruthy();
    expect(screen.queryByText('Deliveries page')).toBeNull();
    expect(screen.queryByText('Payroll page')).toBeNull();
    expect(screen.getByText('Desk page')).toBeTruthy();
    expect(screen.getByText('Members page')).toBeTruthy();
  });

  it('a Super Admin opens an Upcoming module, with a note above it; Coming soon and Off stay closed (D94)', () => {
    world.states = { deliveries: 'OFF', payroll: 'UPCOMING', leave: 'COMING_SOON' };
    render(
      <>
        <ModuleGate module="deliveries">
          <p>Deliveries page</p>
        </ModuleGate>
        <ModuleGate module="payroll">
          <p>Payroll page</p>
        </ModuleGate>
        <ModuleGate module="leave">
          <p>Leave page</p>
        </ModuleGate>
      </>,
    );
    expect(screen.getByText(ct.upcomingTitle('Payroll'))).toBeTruthy();
    expect(screen.getByText('Payroll page')).toBeTruthy();
    expect(screen.getByText(ct.moduleOffTitle('Home delivery'))).toBeTruthy();
    expect(screen.queryByText('Deliveries page')).toBeNull();
    expect(screen.getByText(ct.moduleSoonTitle('Leave'))).toBeTruthy();
    expect(screen.queryByText('Leave page')).toBeNull();
  });

  it('staff meet an Upcoming module as Off: the switches as the console reads them, and the page (D94)', () => {
    const stored = configOf({ states: { payroll: 'UPCOMING' }, branches: { cen: { leave: 'UPCOMING' }, nth: { leave: 'ON' } } });
    const asStaff = seenConfig(stored, false);
    expect([moduleStateAt(asStaff, 'payroll'), moduleStateAt(asStaff, 'leave', 'cen'), moduleStateAt(asStaff, 'leave', 'nth')]).toEqual(['OFF', 'OFF', 'ON']);
    expect(seenConfig(stored, true)).toBe(stored);
    // In use somewhere: for the Super Admin, Upcoming counts; for staff, only On does.
    expect([onSomewhere(seenConfig(stored, true), 'payroll'), onSomewhere(asStaff, 'payroll'), onSomewhere(asStaff, 'leave')]).toEqual([true, false, true]);
    world.claims = hr;
    world.states = { payroll: 'UPCOMING' };
    render(
      <ModuleGate module="payroll">
        <p>Payroll page</p>
      </ModuleGate>,
    );
    expect(screen.getByText(ct.moduleOffTitle('Payroll'))).toBeTruthy();
    expect(screen.queryByText('Payroll page')).toBeNull();
  });
});

describe('Master Control → Modules', () => {
  it('a Super Admin switches a module for the organization; only what changed is sent', async () => {
    world.stored = { states: { payroll: 'COMING_SOON' }, branches: { nth: { deliveries: 'OFF' } } };
    render(<ModulesPage />);
    const delivery = await screen.findByRole('combobox', { name: ct.stateFor('Home delivery') });
    expect((delivery as HTMLSelectElement).value).toBe('ON');
    expect((screen.getByRole('combobox', { name: ct.stateFor('Payroll') }) as HTMLSelectElement).value).toBe('COMING_SOON');
    // The organization's list names the branches set differently.
    expect(within(delivery.closest('tr')!).getByText('North (Off)')).toBeTruthy();

    await userEvent.selectOptions(delivery, 'OFF');
    await userEvent.click(screen.getByRole('button', { name: ct.modulesSave }));
    expect(world.sent).toEqual([['corp', null, { deliveries: 'OFF' }]]);
    expect(await screen.findByText(ct.modulesSaved(1))).toBeTruthy();
    expect(world.reloadModules).toHaveBeenCalled();
  });

  it('a branch follows the organization unless set otherwise; setting it back to follow clears its own state', async () => {
    world.stored = { states: { deliveries: 'OFF' }, branches: { nth: { deliveries: 'ON' } } };
    render(<ModulesPage />);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: ct.modulesWhere }), 'nth');
    const delivery = screen.getByRole('combobox', { name: ct.stateFor('Home delivery') }) as HTMLSelectElement;
    expect(delivery.value).toBe('ON');
    const desk = screen.getByRole('combobox', { name: ct.stateFor('Desk and lending') }) as HTMLSelectElement;
    expect(desk.value).toBe('');
    expect(within(desk).getByRole('option', { name: ct.modulesFollow('On') })).toBeTruthy();
    await userEvent.selectOptions(delivery, '');
    await userEvent.selectOptions(desk, 'COMING_SOON');
    await userEvent.click(screen.getByRole('button', { name: ct.modulesSave }));
    expect(world.sent).toEqual([['corp', 'nth', { desk: 'COMING_SOON', deliveries: null }]]);
  });

  it('the Website is switched on head office’s list for the whole organization only', async () => {
    // The Print and brand kit came on 2026-12-20 (docs/PRINT_KIT.md): head office's too. 2026-12-24: named
    // "Print & brand kit", as on its page (D160).
    const HEAD_OFFICE = ['Website', 'Print & brand kit'];
    render(<ModulesPage />);
    expect(await screen.findByRole('combobox', { name: ct.stateFor('Website') })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: ct.stateFor('Print & brand kit') })).toBeTruthy();
    expect(screen.queryByText(ct.modulesHeadOffice(HEAD_OFFICE))).toBeNull();
    // A branch of head office: no Website row.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: ct.modulesWhere }), 'nth');
    expect(screen.queryByRole('combobox', { name: ct.stateFor('Website') })).toBeNull();
    expect(screen.queryByRole('combobox', { name: ct.stateFor('Print & brand kit') })).toBeNull();
    expect(screen.getByText(ct.modulesHeadOffice(HEAD_OFFICE))).toBeTruthy();
    // Nor policy circulars, nor TDS (2026-12-22: one TAN files the whole organisation's): one switch each, on the
    // organization's list.
    expect(screen.queryByRole('combobox', { name: ct.stateFor('Policy circulars') })).toBeNull();
    expect(screen.queryByRole('combobox', { name: ct.stateFor('TDS') })).toBeNull();
    expect(screen.getByText(ct.modulesWholeOrgOnly('TDS, Policy circulars'))).toBeTruthy();
    cleanup();

    // A franchise: no Website row either, and saving never sends it.
    world.orgType = 'FRANCHISE';
    render(<ModulesPage />);
    const desk = await screen.findByRole('combobox', { name: ct.stateFor('Desk and lending') });
    expect(screen.queryByRole('combobox', { name: ct.stateFor('Website') })).toBeNull();
    expect(screen.getByText(ct.modulesHeadOffice(HEAD_OFFICE))).toBeTruthy();
    await userEvent.selectOptions(desk, 'OFF');
    await userEvent.click(screen.getByRole('button', { name: ct.modulesSave }));
    expect(world.sent).toEqual([['corp', null, { desk: 'OFF' }]]);
  });

  it('an Owner sees the switches but cannot change them', async () => {
    world.claims = claims({ corp: { r: ['OWN'], b: ['*'] } });
    world.stored = { states: { deliveries: 'OFF' }, branches: {} };
    render(<ModulesPage />);
    expect(await screen.findByText(ct.modulesReadOnly)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: ct.stateFor('Home delivery') })).toBeNull();
    expect(screen.queryByRole('button', { name: ct.modulesSave })).toBeNull();
    expect(within(screen.getByText('Home delivery').closest('tr')!).getByText('Off')).toBeTruthy();
  });
});
