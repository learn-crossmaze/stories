import { describe, expect, it } from 'vitest';

import { canManageMember, grantableRoles } from '../admin/grants';
import { isGroup, type NavItem, visibleMenu, visibleNav } from '../admin/nav';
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
  // One menu for everyone (as in LITMUS): what each role sees, group by group. 2026-12-22: one entry per module, its
  // views as tabs inside its page (D93), written here as "Module [Tab, Tab]"; the tabs are the pages the menu listed
  // before, at the same addresses.
  const item = (i: NavItem) => (i.tabs ? `${i.label} [${i.tabs.map((x) => x.label).join(', ')}]` : i.label);
  const menu = (c: StoriesClaims) => visibleMenu(c, 'corp').map((e) => (isGroup(e) ? `${e.label}: ${e.items.map(item).join(', ')}` : item(e)));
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
  // (docs/HIRING.md §1), which nobody here has; tested on its own below. 2026-12-22: one entry with its pages as tabs.
  const MY = 'My employment [My profile, My attendance, My leave, My payslips, Complete my profile, My circulars, My assets, Resignation]';
  const MY_RIDER = 'My employment [My profile, My attendance, My leave, My payslips, My deliveries, Complete my profile, My circulars, My assets, Resignation]';
  // Everyone on staff has Help, last in the menu (docs/HELP.md); 2026-12-22: the Training hub is under Staff (D93).
  const HELP = 'Help';
  const TRAINING = 'Staff: Training hub';
  // 2026-12-18: everyone at a branch reports problems there; who fills its checklists and sees its assets varies (D67).
  // 2026-12-20: the password vault is in every menu: anyone at a branch can be named on an entry (docs/VAULT.md).
  // 2026-12-22: both under Operations (D93).
  // 2026-12-24: Facility's tabs Tasks and Checklists, and Report a problem as an entry of its own (docs/FACILITY.md, D162).
  const UPKEEP = 'Facility [Tasks, Checklists], Report a problem';
  const ASSETS = 'Assets [Assets, Asset report]';

  // 2026-12-20: My interviews is for those who have been booked to interview in this organisation (their profile's
  // interviewsIn, set by hiring-bookInterview), not for everyone (docs/HIRING.md §1). 2026-12-22: a tab of My employment.
  it('shows My interviews only to those booked to interview in the organisation', () => {
    const mine = (person: { interviewsIn?: string[] }) => visibleNav(emp, 'corp', undefined, person).map((i) => i.label);
    expect(mine({})).not.toContain('My interviews');
    expect(mine({ interviewsIn: ['elsewhere'] })).not.toContain('My interviews');
    expect(mine({ interviewsIn: ['corp'] })).toContain('My interviews');
    const entry = visibleMenu(emp, 'corp', undefined, { interviewsIn: ['corp'] }).find((e) => e.label === 'My employment');
    expect(entry && !isGroup(entry) ? entry.tabs?.map((x) => x.label) : []).toContain('My interviews');
  });

  it('starts people who only use their own pages on My profile, everyone else on the Dashboard', () => {
    expect(staffHome(claims({}, true))).toBe('/admin');
    expect([hr, fin, lib, bm, del, web].map(staffHome)).toEqual(['/admin', '/admin', '/admin', '/admin', '/admin', '/admin']);
    expect(staffHome(emp)).toBe('/me');
  });

  it('shows each role only what it may use, in one menu', () => {
    // 58: Master Control's Modules (module switches), All settings and Branding (organisation branding) came on 2026-12-18;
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
    // 2026-12-22: the same 120 pages, now the tabs of 51 menu entries (one per module, D93; there were 120 entries).
    // 127 the same day (D95): Master Control's own sections Organisation, Signing in, External apps, Incident types,
    // Enquiry lists and GST rates, and Master data's Shelves and Catalogue lists, less All settings (Master Control
    // itself now); in 47 entries (Staff, Member and Finance settings, Notifications and Website connections are sections
    // of Master Control, and Master data is one more). 48 the same day (D96): Roles left Master Control for a menu
    // entry of its own under Organisation, beside Users (the same 127 pages).
    // 129 the same day, when the two lanes met: the other lane made Expenses, Bills due, Purchase orders, Vendors and
    // Vendor bills one page, Purchases & payments (D111: 4 fewer, its tab "Orders, bills and payments"), and added Staff
    // petty cash (D131), TDS (D132) and Scan (D141), with Master Control's Cash at branch, Company bank accounts and
    // TDS (6 more); Kiosks became Devices (D140). In 51 entries (Staff petty cash, TDS and Scan are entries of their own).
    // 130 on 2026-12-24: Employees' ID cards tab (moved off Devices, D142). 132 the same day: Employees' Review data
    // tab and Master Control's Staff details (D144, D147).
    // 133 the same day (D160): Master Control's Print & brand kit categories (the same 51 entries).
    // 139 the same day (D162): Facility's tabs Reported problems, Compliance, Checklist setup and Handymen, Report a
    // problem (an entry of its own: 52) and Master Control's Facility (both sides merged).
    const sa = claims({}, true);
    expect(labels(sa)).toHaveLength(139);
    expect(visibleNav(sa, 'corp', undefined, { interviewsIn: ['corp'] })).toHaveLength(140);
    expect(visibleMenu(sa, 'corp').flatMap((e) => (isGroup(e) ? e.items : [e]))).toHaveLength(52);
    // The groups in LITMUS's order, for a library (2026-12-22, D93).
    expect(menu(sa).map((line) => line.split(/[:[]/)[0].trim())).toEqual([
      'Dashboard',
      'Members & enquiries',
      'Staff',
      'Circulation',
      'Collection',
      'Operations',
      'Finance',
      'Analytics',
      'Organisation',
      'Settings',
      'My employment',
      'Help',
    ]);
    // Employees report problems at their branch and fill in its checklists, and still start on My profile (2026-12-18).
    expect(menu(emp)).toEqual(['Dashboard', TRAINING, `Operations: ${UPKEEP}, Passwords`, MY, HELP]);
    expect(menu(lib)).toEqual([
      'Dashboard',
      // The counter follows up enquiries (docs/ENQUIRIES.md, 2026-12-18), issues letters and certificates to members and
      // keeps the branch's shop orders (2026-12-19).
      'Members & enquiries: Enquiries [Enquiries, Enquiries overview], Members [Members, Birthdays, Missing details], Letters and certificates, Shop orders, Website [Website overview, Blog]',
      TRAINING,
      // Scan (a scanner phone's Scan screen) joined Circulation on 2026-12-22 (docs/DEVICES.md §4).
      'Circulation: Circulation desk, Reservations, Transfers, Scan, Deliveries',
      'Collection: Catalogue [Catalogue, Receive books], Inventory [Inventory, Shelve books]',
      // The counter records the branch's incidents (docs/INCIDENTS.md, 2026-12-20), sees its partners, stock and event
      // photos (2026-12-19), and its upkeep and assets (2026-12-18, D67).
      `Operations: Incidents, ${UPKEEP}, Passwords, ${ASSETS}, Stock, Event photos, Partners`,
      // The counter keeps the branch's cash book and raises expenses; approving and paying are for others (2026-12-18).
      // It sees the branch's purchase orders and receives books against them, and finds its tax invoices (2026-12-19).
      // 2026-12-22: orders, bills, payments and vendors are one page, Purchases & payments (D111); the cash book is
      // called Cash at branch (D130).
      'Finance: Membership payments [Payments & refunds], Purchases & payments [Orders, bills and payments, Purchasing reports], Cash at branch [Cash at branch, Cash reports], Tax invoices',
      'Analytics: Overviews [Members overview, Lending overview, Catalogue overview]',
      MY_RIDER,
      HELP,
    ]);
    expect(menu(web)).toEqual([
      'Dashboard',
      'Members & enquiries: Enquiries [Submissions, Calls], Website [Website overview, Site settings, Page sections, Branch pages, Offers, Jobs, Blog, Festival greetings, Testimonials, Website admins]',
      TRAINING,
      'Collection: Catalogue [Catalogue], Inventory [Inventory]',
      // Website editors keep head office's print and brand kit (docs/PRINT_KIT.md, 2026-12-20), and report problems
      // at the branches like everyone on staff (docs/FACILITY.md, 2026-12-24).
      'Operations: Facility [Tasks], Report a problem, Passwords, Print & brand kit',
      'Analytics: Overviews [Catalogue overview]',
      // 2026-12-22: Website connections is a section of Master Control (D95).
      'Settings: Master Control [Website connections]',
      MY,
      HELP,
    ]);
    expect(menu(hr)).toEqual([
      'Dashboard',
      // Birthdays and Missing details cover staff too, so HR finds them with the members (2026-12-18).
      'Members & enquiries: Members [Birthdays, Missing details]',
      // 2026-12-18: the org chart, resignations, hiring and the circulars HR publishes (docs/HRMS.md §15–16,
      // docs/HIRING.md, docs/BRANCH_OPS.md §3).
      'Staff: Employees [People, ID cards, Overview, Org chart, Review data, Resignations, Documents, Letters], Attendance [Attendance, Holiday calendar], Leave, Payroll, Hiring [Job openings, Website applications], Circulars, Training hub',
      // HR handles incidents, sensitive ones too (docs/INCIDENTS.md, 2026-12-20); reports problems and sees the assets of
      // every branch (2026-12-18, D67).
      `Operations: Incidents, Facility [Tasks], Report a problem, Passwords, ${ASSETS}`,
      // HR raises and approves expenses for all branches; the cash book isn't theirs (2026-12-18).
      // 2026-12-22: on Purchases & payments' one page (D111); HR may hold staff petty cash, working across branches
      // (docs/STAFF_CASH.md, D131).
      'Finance: Purchases & payments [Orders, bills and payments, Expense reports], Staff petty cash',
      'Analytics: Monthly report',
      // 2026-12-22: Departments are Master data (D95). The same day "Staff access" became Users (D96), and Kiosks became
      // Devices (D140).
      'Organisation: Branches, Users, Devices, Audit log',
      // HR keeps the leave policies (2026-12-19) and the reporting lines' settings (2026-12-18). 2026-12-22: as sections
      // of Master Control, in its order, with Job titles & checklists and Departments under Master data (D95).
      'Settings: Master Control [Reporting lines and notice, Document types, Staff letter templates, Staff details, Shifts and holidays, Leave types, Leave policies, Payroll settings], Master data [Job titles & checklists, Departments]',
      MY,
      HELP,
    ]);
    // Finance sees lending at a glance, not the desk.
    expect(menu(fin)).toEqual([
      'Dashboard',
      // Finance cancels paid shop orders and sees them refunded (docs/SHOP.md, 2026-12-19).
      'Members & enquiries: Members [Members, Birthdays, Missing details], Shop orders',
      'Staff: Payroll, Training hub',
      'Collection: Catalogue [Catalogue], Inventory [Inventory]',
      // Finance keeps the list of stock items (docs/STOCK.md), the partner tie-ups (docs/PARTNERS.md), 2026-12-19, and the
      // asset register with the branches (2026-12-18, D67).
      `Operations: Facility [Tasks], Report a problem, Passwords, ${ASSETS}, Stock, Partners`,
      // Finance receives the branches' cash and approves and pays expenses (2026-12-18), approves purchase orders and
      // member discounts above the limit and finds the tax invoices (2026-12-19).
      // 2026-12-22: the list of member discounts is Master data (D95); the approvals stay here.
      // 2026-12-22: Purchases & payments is one page (D111); Finance gives, takes back and reports staff petty cash (D131),
      // and keeps the TDS deducted, deposited and filed (docs/TDS.md, D132), with its settings in Master Control.
      'Finance: Membership payments [Payments & refunds, Deposit approvals], Purchases & payments [Orders, bills and payments, Purchasing reports, Expense reports], Cash at branch [Cash at branch, Cash reports], Staff petty cash, TDS, Tax invoices, Discount approvals',
      'Analytics: Monthly report, Overviews [Members overview, Lending overview, Catalogue overview]',
      'Organisation: Audit log',
      // Finance keeps the GST registration members' invoices are issued under (2026-12-19); 2026-12-22: a section of
      // Master Control (D95).
      'Settings: Master Control [TDS, GST invoices], Master data [Member discounts]',
      MY,
      HELP,
    ]);
    // Branch managers run their branch: its circulation, members, website page and enquiries, team and settings.
    expect(menu(bm)).toEqual(
      expect.arrayContaining([
        'Members & enquiries: Enquiries [Enquiries, Enquiries overview, Submissions], Members [Members, Birthdays, Missing details], Letters and certificates, Shop orders, Feedback [Feedback, QR posters], Website [Website overview, Branch pages, Blog]',
        // A branch manager asks for changes to the branch's calendar (2026-12-19); sees the branch's org chart and
        // resignations, and hires for it (2026-12-18, docs/HRMS.md §15–16, docs/HIRING.md).
        'Staff: Employees [People, ID cards, Overview, Org chart, Resignations, Letters], Attendance [Attendance, Holiday calendar], Leave, Hiring [Job openings, Website applications], Training hub',
        // and looks after it: its upkeep, checklists and assets (2026-12-18, D67); 2026-12-24: every Facility tab, its
        // reported problems, compliance, checklist setup and handymen (docs/FACILITY.md, D162).
        'Operations: Incidents, Facility [Tasks, Reported problems, Checklists, Compliance, Checklist setup, Handymen], Report a problem, Passwords, Print & brand kit, Assets [Assets, Asset report], Stock, Event photos, Partners',
        // and finds its tax invoices (docs/INVOICES.md, 2026-12-19).
        // 2026-12-22: the list of member discounts is Master data, and the branch's settings are sections of Master
        // Control (D95).
        // 2026-12-22: Purchases & payments is one page (D111), and the branch manager gives and takes back staff petty
        // cash (D131); TDS is for the finance roles and the Owner (D132).
        'Finance: Membership payments [Payments & refunds], Purchases & payments [Orders, bills and payments, Purchasing reports, Expense reports], Cash at branch [Cash at branch, Cash reports], Staff petty cash, Tax invoices, Discount approvals',
        'Settings: Master Control [Delivery, WhatsApp], Master data [Departments, Member discounts]',
      ]),
    );
    expect(labels(bm)).not.toContain('Job titles & checklists');
    // They look after their branch's check-in kiosks under Organisation → Devices (D140, 2026-12-22); the counter doesn't.
    expect(labels(bm)).toContain('Devices');
    expect(labels(lib)).not.toContain('Devices');
    // Branch managers run their branch's feedback, posters and weekly reviews; the counter staff don't.
    expect(labels(bm)).toEqual(expect.arrayContaining(['Feedback', 'QR posters', 'Weekly reviews']));
    expect(labels(lib)).not.toContain('Weekly reviews');
    // Riders see their deliveries among their own pages.
    expect(labels(del)).toContain('My deliveries');
    // Roles in another organisation don't show here (the menu follows the chosen organisation).
    expect(menu(claims({ fran: { r: ['OWN'], b: ['*'] } }))).toEqual(['Dashboard', TRAINING, 'Operations: Passwords', MY, HELP]);
    // Members (no staff role) get no console menu at all: they use the member area.
    expect(visibleMenu(claims({}), 'corp')).toEqual([]);
  });

  // 2026-12-22: a module's entry opens its first tab the person may open, and a module with no tab left is not listed (D93).
  it('opens a module on the first tab the person may open', () => {
    const entry = (c: StoriesClaims, label: string) =>
      visibleMenu(c, 'corp')
        .flatMap((e) => (isGroup(e) ? e.items : [e]))
        .find((i) => i.label === label);
    expect(entry(hr, 'Members')?.to).toBe(entry(hr, 'Members')?.tabs?.[0].to);
    expect(entry(hr, 'Members')?.tabs?.map((x) => x.label)).toEqual(['Birthdays', 'Missing details']);
    expect(entry(hr, 'Members')?.to).not.toBe(entry(lib, 'Members')?.to);
    expect(entry(emp, 'Assets')).toBeUndefined();
  });

  it('gives a Branch Owner their branch, Organisation → Roles, and the organisation’s settings only with all branches', () => {
    const owner = claims({ corp: { r: ['OWN'], b: ['cen'] } });
    const allOwner = claims({ corp: { r: ['OWN'], b: ['*'] } });
    // 2026-12-22: Master Control is a module of the Settings group, its pages its tabs (D93).
    // 2026-12-22: the settings a branch owner may change are sections of Master Control, and Departments and Member
    // discounts are Master data (D95).
    // 2026-12-22 (D96): Roles is under Organisation, beside Users, no longer a section of Master Control. The same day
    // Kiosks became Devices (D140), and the Owner sees the TDS settings (D132), changed only by one for every branch.
    expect(menu(owner)).toEqual(
      expect.arrayContaining(['Organisation: Branches, Users, Roles, Devices, Audit log', 'Settings: Master Control [Delivery, TDS, WhatsApp], Master data [Departments, Member discounts]']),
    );
    expect(labels(owner)).not.toContain('Payroll');
    expect(labels(owner)).not.toContain('Library rules');
    expect(labels(owner)).not.toContain('Branding');
    // 2026-12-22: Master Control's own sections in place of All settings (D95).
    expect(labels(allOwner)).toEqual(
      expect.arrayContaining(['Payroll', 'Branding', 'Organisation', 'Signing in', 'GST rates', 'Library rules', 'Roles', 'Job titles & checklists', 'Deposit approvals']),
    );
    expect(labels(owner)).not.toContain('Organisation');
    // The organisation's enquiry settings (and its referral reward) are for an Owner of every branch; the Facebook
    // connection, which holds keys, is for Super Admins (docs/ENQUIRIES.md, 2026-12-18).
    expect(labels(owner)).not.toContain('Enquiry settings');
    expect(labels(allOwner)).toContain('Enquiry settings');
    expect(labels(allOwner)).not.toContain('Facebook leads');
    // Expense categories and the approval limits are the organisation's, for an Owner of every branch (2026-12-18).
    expect(labels(owner)).not.toContain('Expense settings');
    expect(labels(allOwner)).toContain('Expense settings');
    // So are the purchasing approval amounts (2026-12-19).
    expect(labels(owner)).not.toContain('Purchasing settings');
    expect(labels(allOwner)).toContain('Purchasing settings');
    // And the company's bank accounts bills are paid from (2026-12-22, D111), in Master Control.
    expect(labels(owner)).not.toContain('Company bank accounts');
    expect(labels(allOwner)).toContain('Company bank accounts');
    expect(labels(claims({}, true))).toContain('Facebook leads');
  });

  it('follows a role of the organisation’s own exactly (permissions in the token, no ready-made role)', () => {
    const p = (perms: Permission[]) => perms.map((x) => PERMISSION_CODES[x]).join('');
    const shelver = claims({ corp: { r: [], b: ['cen'], p: p(['books.view', 'copies.manage']) } });
    // 2026-12-22: in the menu's new groups (D93); the same pages as before.
    expect(menu(shelver)).toEqual([
      'Dashboard',
      TRAINING,
      // 2026-12-22: shelving is also done from a scanner phone's Scan screen (docs/DEVICES.md §4).
      'Circulation: Scan',
      'Collection: Catalogue [Catalogue, Receive books], Inventory [Inventory, Shelve books]',
      'Operations: Passwords',
      'Analytics: Overviews [Catalogue overview]',
      MY,
      HELP,
    ]);
    expect(staffHome(shelver)).toBe('/admin');
    expect(can(shelver, 'copies.manage', 'corp', 'cen')).toBe(true);
    expect(can(shelver, 'loans.issue', 'corp')).toBe(false);
    expect(staffHome(claims({ corp: { r: [], b: ['cen'], p: p(['tasks.execute']) } }))).toBe('/me');
    // 2026-12-24 (D160): keeping the branch's own print & brand kit items alone opens the kit's page.
    expect(labels(claims({ corp: { r: [], b: ['cen'], p: p(['printkit.own']) } }))).toContain('Print & brand kit');
  });

  it('drops a group when nothing in it is visible', () => {
    // 'enquiries' since the counter staff follow up enquiries, 'money' since they keep the cash book (both 2026-12-18);
    // 'purchasing' since they see the branch's purchase orders (2026-12-19); 'branchOps' since they report problems, fill
    // in checklists and see the branch's assets (2026-12-18, D67); 'organization' since they record incidents and anyone
    // may be shown a password (2026-12-20). 2026-12-22: the groups are LITMUS's (D93): Organisation and Settings stay
    // dropped for the counter, and My employment and Help are entries of their own, not groups.
    expect(
      visibleMenu(lib, 'corp')
        .filter(isGroup)
        .map((g) => g.id),
    ).toEqual(['members', 'staff', 'circulation', 'collection', 'operations', 'finance', 'analytics']);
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
