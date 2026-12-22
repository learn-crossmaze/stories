import { describe, expect, it } from 'vitest';

import { canManageMember, grantableRoles } from '../admin/grants';
import { isGroup, visibleMenu, visibleNav } from '../admin/nav';
import { can, isStaff, parseClaims, staffHome, type StoriesClaims } from '../auth/claims';
import type { StaffMembership } from '../data/org';
import { type Permission, PERMISSION_CODES } from '../generated/rbac';

const claims = (o: StoriesClaims['o'], sa = false): StoriesClaims => ({ v: 1, sa, o });
const member = (uid: string, roles: StaffMembership['roles'], branchIds: string[]): StaffMembership => ({
  uid,
  orgId: 'corp',
  email: `${uid}@x.in`,
  displayName: uid,
  roles,
  branchIds,
  status: 'ACTIVE',
});

describe('claims', () => {
  it('parses tolerant of missing fields', () => {
    expect(parseClaims({})).toEqual({ v: 0, sa: false, o: {} });
    expect(isStaff(parseClaims({ o: { corp: { r: ['LIB'], b: ['cen'] } } }))).toBe(true);
    expect(isStaff(parseClaims({ v: 2 }))).toBe(false);
  });

  it('checks permission, org and branch scope', () => {
    const lib = claims({ corp: { r: ['LIB'], b: ['cen'] } });
    expect(can(lib, 'loans.issue', 'corp')).toBe(true);
    expect(can(lib, 'loans.issue', 'corp', 'cen')).toBe(true);
    expect(can(lib, 'loans.issue', 'corp', 'nth')).toBe(false);
    expect(can(lib, 'loans.issue', 'fran')).toBe(false);
    expect(can(lib, 'branches.manage', 'corp')).toBe(false);
    expect(can(claims({}, true), 'branches.manage', 'anything')).toBe(true);
  });

  it('keeps reference pages open to everyone who could see them before', async () => {
    const { NAV, allowed } = await import('../admin/nav');
    const branches = NAV.find((i) => i.label === 'Branches')!;
    expect(allowed(claims({ corp: { r: ['LIB'], b: ['cen'] } }), 'corp', branches.page ?? branches.requires)).toBe(true);
  });
});

describe('navigation', () => {
  // One menu for everyone (as in LITMUS): what each role sees, group by group.
  const menu = (c: StoriesClaims) => visibleMenu(c, 'corp').map((e) => (isGroup(e) ? `${e.label}: ${e.items.map((i) => i.label).join(', ')}` : e.label));
  const labels = (c: StoriesClaims) => visibleNav(c, 'corp').map((i) => i.label);
  const hr = claims({ corp: { r: ['HR'], b: ['*'] } });
  const lib = claims({ corp: { r: ['LIB'], b: ['cen'] } });
  const fin = claims({ corp: { r: ['FIN'], b: ['*'] } });
  const bm = claims({ corp: { r: ['SLIB'], b: ['cen'] } });
  const emp = claims({ corp: { r: ['EMP'], b: ['cen'] } });
  const del = claims({ corp: { r: ['DEL'], b: ['cen'] } });
  const web = claims({ corp: { r: ['WEB'], b: ['*'] } });
  // 2026-12-18: their own resignation (docs/HRMS.md §16), and their circulars and the assets they hold
  // (docs/BRANCH_OPS.md §3–4; D67). 2026-12-20: My interviews only for those who have been booked to interview
  // (docs/HIRING.md §1), which nobody here has; tested on its own below.
  const MY = 'My employment: My profile, My attendance, My leave, My payslips, Complete my profile, My circulars, My assets, Resignation';
  // 2026-12-18: everyone at a branch reports problems there; who fills its checklists and sees its assets varies (D67).
  const UPKEEP = 'Branch upkeep: Upkeep tasks, Branch checklists, Assets, Asset report';
  // Everyone on staff has Help and the Training hub, last in the menu (docs/HELP.md).
  const HELP = 'Help and training: Help, Training hub';
  const VAULT = 'Organization: Password vault';

  // 2026-12-20: My interviews is for those who have been booked to interview in this organization (their profile's
  // interviewsIn, set by hiring-bookInterview), not for everyone (docs/HIRING.md §1).
  it('shows My interviews only to those booked to interview in the organization', () => {
    const mine = (person: { interviewsIn?: string[] }) =>
      visibleMenu(emp, 'corp', undefined, person)
        .filter(isGroup)
        .flatMap((g) => g.items.map((i) => i.label));
    expect(mine({})).not.toContain('My interviews');
    expect(mine({ interviewsIn: ['elsewhere'] })).not.toContain('My interviews');
    expect(mine({ interviewsIn: ['corp'] })).toContain('My interviews');
  });

  it('starts people who only use their own pages on My profile, everyone else on the Dashboard', () => {
    expect(staffHome(claims({}, true))).toBe('/admin');
    expect([hr, fin, lib, bm, del, web].map(staffHome)).toEqual(['/admin', '/admin', '/admin', '/admin', '/admin', '/admin']);
    expect(staffHome(emp)).toBe('/me');
  });

  it('shows each role only what it may use, in one menu', () => {
    // 58: Master control's Modules (module switches), All settings and Branding (organization branding) came on 2026-12-18;
    // 60: Notifications and Email (docs/EMAIL.md) the same day; 61: Speed (Super Admins) the same day too; 62: Leftover
    // files (Super Admins) the same day;
    // 67: so did the members, lending and catalogue overviews, the monthly report and branch targets (docs/INSIGHTS.md);
    // 69: and Help and the Training hub (docs/HELP.md);
    // 72: and Feedback, QR posters (docs/FEEDBACK.md) and Weekly reviews (docs/REVIEWS.md);
    // 74: Birthdays and Missing details came on 2026-12-18 (docs/LIBRARY.md, docs/HRMS.md), for whoever sees members or staff.
    // 75: Kiosks (the check-in kiosks, docs/HRMS.md §8) came on 2026-12-19, for those who manage a branch's kiosks.
    // 79: and Enquiries, Enquiries overview, Enquiry settings and Facebook leads (docs/ENQUIRIES.md), 2026-12-18;
    // 85: and Cash book, Cash reports (docs/CASHBOOK.md), Expenses, Bills due, Expense reports and Expense settings
    // (docs/EXPENSES.md), 2026-12-18;
    // 90: and Purchase orders, Vendors, Vendor bills, Purchasing reports and Purchasing settings (docs/PURCHASING.md),
    // 2026-12-19; 94: and Tax invoices, GST invoices, Member discounts and Discount approvals (docs/INVOICES.md), 2026-12-19
    // (both lanes met on 2026-12-19); 96: and Holiday calendar and Leave policies (docs/HRMS.md §8, §9), 2026-12-19;
    // 103: and Org chart, Resignations, Reporting lines and notice, Resignation (docs/HRMS.md §15–16), Job openings,
    // Website applications and My interviews (docs/HIRING.md), 2026-12-18; 110: and Upkeep tasks, Branch checklists,
    // Assets, Asset report, Circulars, My circulars and My assets (docs/BRANCH_OPS.md; D67), 2026-12-18.
    // The other lane, the same days: 95: and Import from old system (docs/IMPORT.md), 2026-12-18.
    // 99: and Partners (docs/PARTNERS.md), Letters and certificates and Letter templates (docs/MEMBER_LETTERS.md) and
    // Maps (docs/DELIVERY.md §8, Super Admins), 2026-12-19. 102: and Stock (docs/STOCK.md), Event photos (docs/ALBUMS.md)
    // and Shop orders (docs/SHOP.md), 2026-12-19. 105: and Incidents (docs/INCIDENTS.md), Password vault (docs/VAULT.md)
    // and Print kit (docs/PRINT_KIT.md), 2026-12-20.
    // 121: both lanes met again on 2026-12-20 (110 + the other lane's 11 since 94).
    // 120: My interviews shows only to those booked to interview (docs/HIRING.md §1), 2026-12-20; with it, 121 (below).
    // 116: Expenses, Bills due, Purchase orders, Vendors and Vendor bills became one page, Purchases & payments (D111),
    // 2026-12-22; with My interviews, 117.
    // 118: and Staff petty cash (docs/STAFF_CASH.md, D131) and Master control → Cash at branch (docs/CASHBOOK.md §5,
    // D130), 2026-12-22; with My interviews, 119. 119: and TDS (docs/TDS.md, D132), 2026-12-22; with My interviews, 120.
    // 120: and Scan, the Scan screen of scanner phones (docs/DEVICES.md §4, D141), 2026-12-22; with My interviews, 121.
    expect(labels(claims({}, true))).toHaveLength(120);
    expect(visibleNav(claims({}, true), 'corp', undefined, { interviewsIn: ['corp'] })).toHaveLength(121);
    // Employees report problems at their branch and fill in its checklists, and still start on My profile (2026-12-18).
    // The password vault is in every menu: anyone at a branch can be named on an entry (docs/VAULT.md, 2026-12-20).
    expect(menu(emp)).toEqual(['Dashboard', 'Branch upkeep: Upkeep tasks, Branch checklists', VAULT, MY, HELP]);
    expect(menu(lib)).toEqual([
      'Dashboard',
      // Scan (a scanner phone's Scan screen) joined Circulation on 2026-12-22 (docs/DEVICES.md §4).
      'Circulation: Circulation desk, Reservations, Transfers, Scan, Deliveries, Lending overview',
      'Collection: Catalogue, Receive books, Inventory, Shelve books, Stock, Catalogue overview',
      // The counter sees the branch's partners and issues letters and certificates to members (2026-12-19).
      // It keeps the branch's stock, its event photos and its shop orders (2026-12-19).
      'Members: Members, Payments & refunds, Members overview, Birthdays, Missing details, Partners, Letters and certificates, Event photos, Shop orders',
      'Website: Website overview, Blog',
      // The counter staff follow up enquiries too (docs/ENQUIRIES.md, 2026-12-18).
      'Enquiries: Enquiries, Enquiries overview',
      // The counter keeps the branch's cash book and raises expenses; approving and paying are for others (2026-12-18).
      // It finds the branch's tax invoices for members (docs/INVOICES.md, 2026-12-19).
      // The counter sees the branch's purchase orders and receives books against them (2026-12-19).
      // 2026-12-22: Cash and bills became Finance, and Expenses, Bills due and the Purchasing group's Purchase orders,
      // Vendors and Vendor bills became one page, Purchases & payments (D111); Purchasing reports joined Finance.
      // 2026-12-22: the cash book is called Cash at branch (D130).
      'Finance: Cash at branch, Cash reports, Purchases & payments, Purchasing reports, Tax invoices',
      UPKEEP,
      // The counter records the branch's incidents (docs/INCIDENTS.md, 2026-12-20).
      'Organization: Incidents, Password vault',
      'My employment: My profile, My attendance, My leave, My payslips, My deliveries, Complete my profile, My circulars, My assets, Resignation',
      HELP,
    ]);
    expect(menu(web)).toEqual([
      'Dashboard',
      'Collection: Catalogue, Inventory, Catalogue overview',
      'Website: Website overview, Site settings, Page sections, Branch pages, Offers, Jobs, Blog, Festival greetings, Testimonials',
      'Enquiries: Submissions, Calls',
      // Website editors keep head office's print and brand kit (docs/PRINT_KIT.md, 2026-12-20).
      'Organization: Website admins, Password vault, Print kit',
      'Master control: All settings, Connections',
      MY,
      HELP,
    ]);
    expect(menu(hr)).toEqual([
      'Dashboard',
      // Birthdays and Missing details cover staff too, so HR finds them under Members (2026-12-18).
      'Members: Birthdays, Missing details',
      // HR raises and approves expenses for all branches; the cash book isn't theirs (2026-12-18).
      // 2026-12-22: in Finance → Purchases & payments (D111). The same day: HR may hold staff petty cash, working
      // across branches (docs/STAFF_CASH.md, D131).
      'Finance: Staff petty cash, Purchases & payments, Expense reports',
      // HR decides the branches' calendar requests and keeps the leave policies (2026-12-19).
      // HR reports problems and sees the assets of every branch (2026-12-18, D67).
      'Branch upkeep: Upkeep tasks, Assets, Asset report',
      // 2026-12-18: the org chart, resignations, hiring and the reporting lines' settings (docs/HRMS.md §15–16, docs/HIRING.md),
      // and the circulars HR publishes (docs/BRANCH_OPS.md §3).
      // 2026-12-22: Kiosks became Organisation → Devices (docs/HRMS.md §8, D140).
      'Staff: Overview, Employees, Org chart, Resignations, Circulars, Documents, Letters, Attendance, Holiday calendar, Leave, Payroll',
      'Hiring: Job openings, Website applications',
      // HR handles incidents, sensitive ones too (docs/INCIDENTS.md, 2026-12-20).
      'Organization: Branches, Departments, Staff access, Devices, Monthly report, Incidents, Password vault, Audit log',
      'Master control: All settings, Job titles & checklists, Shifts & holidays, Leave types, Leave policies, Reporting lines and notice, Document types, Letter templates, Payroll settings',
      MY,
      HELP,
    ]);
    // Finance sees lending at a glance, not the desk.
    expect(menu(fin)).toEqual([
      'Dashboard',
      'Circulation: Lending overview',
      // Finance sees the branches' stock and keeps the list of items (docs/STOCK.md, 2026-12-19).
      'Collection: Catalogue, Inventory, Stock, Catalogue overview',
      // Finance approves member discounts above the limit and sees the list and its reports (docs/INVOICES.md, 2026-12-19).
      // and the partner tie-ups with their figures and statements (docs/PARTNERS.md, 2026-12-19), and the shop orders,
      // to cancel paid ones and see them refunded (docs/SHOP.md, 2026-12-19).
      'Members: Members, Payments & refunds, Deposit approvals, Member discounts, Discount approvals, Members overview, Birthdays, Missing details, Partners, Shop orders',
      // Finance receives the branches' cash and approves and pays expenses (2026-12-18), and finds the tax invoices (2026-12-19).
      // Finance approves purchase orders for all branches and keeps the vendors (2026-12-19).
      // 2026-12-22: Cash and bills became Finance, and Expenses, Bills due and the Purchasing group's Purchase orders,
      // Vendors and Vendor bills became one page, Purchases & payments (D111); Purchasing reports joined Finance.
      // 2026-12-22: Cash at branch (D130), and Finance gives, takes back and reports staff petty cash (D131).
      // 2026-12-22: and TDS deducted, deposited and filed (docs/TDS.md, D132).
      'Finance: Cash at branch, Cash reports, Staff petty cash, Purchases & payments, Expense reports, Purchasing reports, Tax invoices, TDS',
      // Finance reports problems and keeps the asset register with the branches (2026-12-18, D67).
      'Branch upkeep: Upkeep tasks, Assets, Asset report',
      'Staff: Payroll',
      'Organization: Monthly report, Password vault, Audit log',
      // Finance keeps the GST registration members' invoices are issued under (2026-12-19).
      'Master control: All settings, GST invoices',
      MY,
      HELP,
    ]);
    // Branch managers run their branch: its circulation, members, website page and enquiries, team and settings.
    expect(menu(bm)).toEqual(
      expect.arrayContaining([
        'Website: Website overview, Branch pages, Blog',
        'Enquiries: Enquiries, Enquiries overview, Submissions',
        // and finds its tax invoices (docs/INVOICES.md, 2026-12-19).
        // 2026-12-22: Finance, with Purchases & payments (D111).
        // 2026-12-22: Cash at branch (D130), and the owner gives and takes back staff petty cash (D131); TDS is for the
        // finance roles and the Owner, not a branch manager (D132).
        'Finance: Cash at branch, Cash reports, Staff petty cash, Purchases & payments, Expense reports, Purchasing reports, Tax invoices',
        // A branch manager asks for changes to the branch's calendar (2026-12-19); sees the branch's org chart and
        // resignations, and hires for it (2026-12-18, docs/HRMS.md §15–16, docs/HIRING.md).
        // 2026-12-22: Kiosks became Organisation → Devices (D140).
        'Staff: Overview, Employees, Org chart, Resignations, Letters, Attendance, Holiday calendar, Leave',
        'Hiring: Job openings, Website applications',
        // and looks after it: its upkeep, checklists and assets (2026-12-18, D67).
        UPKEEP,
        'Master control: All settings, WhatsApp, Delivery',
      ]),
    );
    expect(labels(bm)).not.toContain('Job titles & checklists');
    // They look after their branch's check-in kiosks under Organisation → Devices (D140, 2026-12-22); the counter doesn't.
    expect(labels(bm)).toContain('Devices');
    expect(labels(lib)).not.toContain('Devices');
    // Branch managers run their branch's feedback, posters and weekly reviews; the counter staff don't.
    expect(labels(bm)).toEqual(expect.arrayContaining(['Feedback', 'QR posters', 'Weekly reviews']));
    // Riders see their deliveries among their own pages.
    expect(labels(del)).toContain('My deliveries');
    // Roles in another organization don't show here (the menu follows the chosen organization).
    expect(menu(claims({ fran: { r: ['OWN'], b: ['*'] } }))).toEqual(['Dashboard', VAULT, MY, HELP]);
    // Members (no staff role) get no console menu at all: they use the member area.
    expect(visibleMenu(claims({}), 'corp')).toEqual([]);
  });

  it('gives a Branch Owner their branch, Master control → Roles, and the organization’s settings only with all branches', () => {
    const owner = claims({ corp: { r: ['OWN'], b: ['cen'] } });
    const allOwner = claims({ corp: { r: ['OWN'], b: ['*'] } });
    expect(menu(owner)).toEqual(expect.arrayContaining(['Master control: All settings, Roles, WhatsApp, Delivery']));
    expect(labels(owner)).not.toContain('Payroll');
    expect(labels(owner)).not.toContain('Library rules');
    expect(labels(owner)).not.toContain('Branding');
    expect(labels(allOwner)).toEqual(expect.arrayContaining(['Payroll', 'Branding', 'All settings', 'Library rules', 'Roles', 'Job titles & checklists', 'Deposit approvals']));
    // The organization's enquiry settings (and its referral reward) are for an Owner of every branch; the Facebook
    // connection, which holds keys, is for Super Admins (docs/ENQUIRIES.md, 2026-12-18).
    expect(labels(owner)).not.toContain('Enquiry settings');
    expect(labels(allOwner)).toContain('Enquiry settings');
    expect(labels(allOwner)).not.toContain('Facebook leads');
    // Expense categories and the approval limits are the organization's, for an Owner of every branch (2026-12-18).
    expect(labels(owner)).not.toContain('Expense settings');
    expect(labels(allOwner)).toContain('Expense settings');
    // So are the purchasing approval amounts (2026-12-19).
    expect(labels(owner)).not.toContain('Purchasing settings');
    expect(labels(allOwner)).toContain('Purchasing settings');
    expect(labels(claims({}, true))).toContain('Facebook leads');
  });

  it('follows a role of the organization’s own exactly (permissions in the token, no ready-made role)', () => {
    const p = (perms: Permission[]) => perms.map((x) => PERMISSION_CODES[x]).join('');
    const shelver = claims({ corp: { r: [], b: ['cen'], p: p(['books.view', 'copies.manage']) } });
    // 2026-12-22: shelving is also done from a scanner phone's Scan screen (docs/DEVICES.md §4).
    expect(menu(shelver)).toEqual(['Dashboard', 'Circulation: Scan', 'Collection: Catalogue, Receive books, Inventory, Shelve books, Catalogue overview', VAULT, MY, HELP]);
    expect(staffHome(shelver)).toBe('/admin');
    expect(can(shelver, 'copies.manage', 'corp', 'cen')).toBe(true);
    expect(can(shelver, 'loans.issue', 'corp')).toBe(false);
    expect(staffHome(claims({ corp: { r: [], b: ['cen'], p: p(['tasks.execute']) } }))).toBe('/me');
  });

  it('drops a group when nothing in it is visible', () => {
    // 'enquiries' since the counter staff follow up enquiries, 'money' since they keep the cash book (both 2026-12-18);
    // 'purchasing' since they see the branch's purchase orders (2026-12-19); 'branchOps' since they report problems, fill
    // in checklists and see the branch's assets (2026-12-18, D67); 'organization' since they record incidents and anyone
    // may be shown a password (2026-12-20). Staff and Master control stay dropped. 2026-12-22: 'purchasing' went, its
    // pages a tab of Finance → Purchases & payments or in Finance (D111).
    expect(
      visibleMenu(lib, 'corp')
        .filter(isGroup)
        .map((g) => g.id),
    ).toEqual(['circulation', 'collection', 'members', 'website', 'enquiries', 'money', 'branchOps', 'organization', 'me', 'help']);
  });
});

describe('grants (UI mirror of server rules)', () => {
  const bm = claims({ corp: { r: ['SLIB', 'EMP'], b: ['cen'] } });

  it('offers only grantable roles that fit the org type', () => {
    expect(grantableRoles(bm, 'corp', 'CORPORATE')).toEqual(['LIBRARIAN', 'DELIVERY_PERSON', 'EMPLOYEE']);
    expect(grantableRoles(claims({}, true), 'fran', 'FRANCHISE')).not.toContain('WEBSITE_EDITOR');
    expect(grantableRoles(claims({}, true), 'corp', 'CORPORATE')).toContain('BRANCH_OWNER');
  });

  it('hides actions on self, senior staff and other branches', () => {
    expect(canManageMember(bm, 'me', 'corp', 'CORPORATE', member('me', ['SENIOR_LIBRARIAN'], ['cen']))).toBe(false);
    expect(canManageMember(bm, 'me', 'corp', 'CORPORATE', member('ho', ['BRANCH_OWNER'], ['*']))).toBe(false);
    expect(canManageMember(bm, 'me', 'corp', 'CORPORATE', member('l2', ['LIBRARIAN'], ['nth']))).toBe(false);
    expect(canManageMember(bm, 'me', 'corp', 'CORPORATE', member('l1', ['LIBRARIAN'], ['cen']))).toBe(true);
  });
});

describe('toApiError', () => {
  it('keeps server messages for domain errors, minus the SDK status suffix', async () => {
    const { FirebaseError } = await import('firebase/app');
    const { toApiError } = await import('../data/api');
    const e = Object.assign(new FirebaseError('functions/failed-precondition', 'Branch code NTH is already used. [400]'), {
      details: { reason: 'BRANCH_CODE_TAKEN' },
    });
    expect(toApiError(e)).toMatchObject({ message: 'Branch code NTH is already used.', reason: 'BRANCH_CODE_TAKEN' });
    expect(toApiError(new FirebaseError('functions/internal', 'stack trace here')).message).toMatch(/Something went wrong/);
    // An hourly limit used up says so, in the server's words.
    const limited = Object.assign(new FirebaseError('functions/resource-exhausted', 'Too many tries. Please wait a while and try again. [429]'), {
      details: { reason: 'RATE_LIMITED' },
    });
    expect(toApiError(limited)).toMatchObject({ message: 'Too many tries. Please wait a while and try again.', reason: 'RATE_LIMITED' });
    // The same code without the server's reason is the platform shedding load (a 429): its text is not for users, and
    // its reason is one of the closed list (src/generated/errors.ts), BUSY, as the server's own for an overload.
    const shed = new FirebaseError('functions/resource-exhausted', 'resource-exhausted [429]');
    expect(toApiError(shed)).toMatchObject({ message: 'Something went wrong on our side. Please try again.', reason: 'BUSY' });
  });

  it('explains a 404 from an outdated backend instead of showing "not found"', async () => {
    const { FirebaseError } = await import('firebase/app');
    const { toApiError } = await import('../data/api');
    for (const msg of ['Unknown action. [404]', 'NOT FOUND', 'not-found']) {
      expect(toApiError(new FirebaseError('functions/not-found', msg))).toMatchObject({ reason: 'SERVER_OUTDATED', message: expect.stringContaining('deploy:backend') });
    }
    // A domain "not found" keeps its own message.
    expect(toApiError(new FirebaseError('functions/not-found', 'Book not found. [404]')).message).toBe('Book not found.');
  });
});

describe('routerFor', () => {
  it('routes every action prefix to its deployed router', async () => {
    const { routerFor } = await import('../data/api');
    expect(routerFor('books-create')).toBe('catalogue');
    expect(routerFor('payments-recordOffline')).toBe('billing');
    expect(routerFor('circulation-exchange')).toBe('circulation');
    expect(routerFor('users-ensureProfile')).toBe('admin');
    expect(routerFor('employees-transition')).toBe('hr');
    expect(routerFor('designations-create')).toBe('hr');
    expect(routerFor('hr-setChecklists')).toBe('hr');
    expect(() => routerFor('nope-x')).toThrow();
  });
});
