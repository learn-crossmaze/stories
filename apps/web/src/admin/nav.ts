import { can, isStaff, type StoriesClaims } from '../auth/claims';
import type { ModuleKey, ModuleState } from '../generated/modules';
import type { Permission } from '../generated/rbac';
import { paths } from '../paths';
import { inUse } from '../shared/moduleUse';
import { t } from '../strings';
import { ct } from '../strings/control';
import { ht } from '../strings/hr';
import { atx } from '../strings/attendance';
import { lr } from '../strings/leaveRules';
import { lt } from '../strings/library';
import { et } from '../strings/email';
import { wt } from '../strings/messaging';
import { dt } from '../strings/delivery';
import { rt } from '../strings/insights';
import { st } from '../strings/site';
import { hp } from '../strings/help';
import { fb } from '../strings/feedback';
import { rv } from '../strings/reviews';
import { rc } from '../strings/records';
import { eq } from '../strings/enquiries';
import { hg } from '../strings/hiring';
import { rz } from '../strings/resignations';
import { cb } from '../strings/cash';
import { ex } from '../strings/expenses';
import { pu } from '../strings/purchasing';
import { iv } from '../strings/invoices';
import { uk } from '../strings/upkeep';
import { ck } from '../strings/checklists';
import { cc } from '../strings/circulars';
import { ar } from '../strings/assets';
import { im } from '../strings/imports';
import { mp } from '../strings/maps';
import { ml } from '../strings/memberLetters';
import { pt } from '../strings/partners';
import { al } from '../strings/albums';
import { sh } from '../strings/shop';
import { sk } from '../strings/stock';
import { inc } from '../strings/incidents';
import { vt } from '../strings/vault';
import { pk } from '../strings/printkit';
import { mn } from '../strings/menu';
import type { IconName } from '../shared/ui';
import { SETTINGS_PAGES, SETTINGS_REQUIRES } from './control/settingsIndex';

/** Permission needed in the current organisation (any of a list); `superAdmin` for platform pages; null for everyone. */
export type Requirement = Permission | Permission[] | 'superAdmin' | null;

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Who sees the menu item (a module's: whoever sees one of its tabs). */
  requires: Requirement;
  /** Who may open the page (defaults to `requires`); wider than the menu for reference pages. */
  page?: Requirement;
  /** The Dashboard: matches its address only, not the pages under it. */
  home?: boolean;
  /** The module the page belongs to (Master control → Modules; its group's if not set). None: always there. */
  module?: ModuleKey;
  /** Set by `visibleMenu`: the module is Coming soon, so the item shows greyed out with a badge and opens nothing. */
  soon?: boolean;
  /**
   * Set by `visibleMenu` for a Super Admin: the module is Upcoming, Off for staff (who don't see it), and they may open
   * it to try it live ("Upcoming" under its name, a callout on the page; the server lets their calls through, D94).
   */
  upcoming?: boolean;
  /** Shown only while one of these pages is allowed and in use where the person works (All settings: its areas). */
  anyOf?: { to: string; requires: Requirement }[];
  /**
   * Shown only to those who have (or had) an interview to take in the organisation: booking one marks it on their
   * profile (users/{uid}.interviewsIn, docs/HIRING.md §3), which the console already watches. The page itself stays
   * open to everyone on staff (a notice links to it).
   */
  interviewers?: true;
  /**
   * A module's views (as in LITMUS, D93): one menu entry whose page shows them as tabs, each a page with its own
   * address. The entry opens the first tab the person may see; a tab they may not open is left out.
   */
  tabs?: NavItem[];
  /** A module entry's stable id (its page's tabs and the tests find it by this). */
  id?: string;
}

/** What the menu needs of the person besides their token: the organisations they have interviews to take in. */
export interface MenuPerson {
  interviewsIn?: string[] | null;
}
const NOBODY: MenuPerson = {};

export interface NavGroup {
  /** Stable id of the group. */
  id: string;
  label: string;
  icon: IconName;
  /** The module of every item in the group that names none. */
  module?: ModuleKey;
  items: NavItem[];
}

export type NavEntry = NavItem | NavGroup;
export const isGroup = (e: NavEntry): e is NavGroup => 'items' in e;

/** A module's menu entry: its views are the tabs of one page (D93). Who sees it, and where it opens, follow its tabs. */
const moduleEntry = (id: string, label: string, icon: IconName, tabs: NavItem[], module?: ModuleKey): NavItem => ({
  id,
  label,
  icon,
  to: tabs[0].to,
  requires: null,
  tabs,
  ...(module ? { module } : {}),
});

/**
 * The staff console's one menu, as LITMUS's (D93): the Dashboard, then groups in LITMUS's order with library work in
 * the place of a school's (Circulation and Collection where LITMUS has Academics), and Help last. Each module is one
 * entry; its views (lists, overviews, reports) are tabs inside its page, each with its own address, so every older
 * link still opens it. Everyone sees only what their roles allow; a module or group with nothing left for someone isn't
 * shown. Members never see this: they use the member area on the website. Security is not decided here: the rules
 * and functions check every read and write.
 */
export const MENU: NavEntry[] = [
  { to: paths.admin, label: t.navDashboard, icon: 'dashboard', requires: null, home: true },
  {
    id: 'members',
    label: mn.groupMembers,
    icon: 'person',
    items: [
      // People who may join, from wherever they came, followed up until they join (docs/ENQUIRIES.md), with the
      // website's forms and call clicks they come from.
      moduleEntry('enquiries', mn.enquiries, 'chat', [
        { to: paths.adminEnquiries, label: eq.nav, icon: 'chat', requires: 'enquiries.view', module: 'enquiries' },
        { to: paths.adminEnquiriesOverview, label: eq.navOverview, icon: 'insights', requires: 'enquiries.view', module: 'enquiries' },
        { to: paths.adminWebsiteSubmissions, label: st.navSubmissions, icon: 'folder', requires: ['website.manage', 'website.branch'], module: 'website' },
        { to: paths.adminWebsiteCalls, label: st.navCalls, icon: 'insights', requires: 'website.manage', module: 'website' },
      ]),
      moduleEntry('members', mn.members, 'person', [
        { to: paths.adminMembers, label: t.navMembers, icon: 'person', requires: 'members.view' },
        // Members' and staff's: for those who may see either at the branch.
        { to: paths.adminBirthdays, label: rc.birthdaysNav, icon: 'calendar', requires: ['members.view', 'employees.view'], module: 'birthdays' },
        { to: paths.adminMissingDetails, label: rc.missingNav, icon: 'alert', requires: ['members.view', 'employees.view'], module: 'missingDetails' },
      ]),
      // The numbered register of letters and certificates issued to members (docs/MEMBER_LETTERS.md).
      { to: paths.adminMemberLetters, label: ml.nav, icon: 'folder', requires: 'memberLetters.issue', module: 'memberLetters' },
      // What members order in their account and sales at the counter (docs/SHOP.md).
      { to: paths.adminShop, label: sh.nav, icon: 'store', requires: ['shop.sell', 'shop.cancel'], module: 'shop' },
      moduleEntry(
        'feedback',
        mn.feedback,
        'chat',
        [
          { to: paths.adminFeedback, label: fb.nav, icon: 'chat', requires: 'feedback.manage' },
          { to: paths.adminPosters, label: fb.navPosters, icon: 'print', requires: 'feedback.manage' },
        ],
        'feedback',
      ),
      // The website, in the order of the crossmaze.in admin panel.
      moduleEntry(
        'website',
        mn.website,
        'explore',
        [
          { to: paths.adminWebsite, label: st.navWebsiteHome, icon: 'dashboard', requires: ['website.manage', 'website.branch', 'blog.write'] },
          { to: paths.adminWebsiteSettings, label: st.navSettings, icon: 'tune', requires: 'website.manage' },
          { to: paths.adminWebsiteSections, label: st.navSections, icon: 'folder', requires: 'website.manage' },
          { to: paths.adminWebsiteBranches, label: st.navBranchPages, icon: 'store', requires: ['website.manage', 'website.branch'] },
          { to: paths.adminWebsitePromotions, label: st.navPromotions, icon: 'bell', requires: 'website.manage' },
          { to: paths.adminWebsiteJobs, label: st.navJobs, icon: 'badge', requires: 'website.manage' },
          { to: paths.adminWebsiteBlog, label: st.navBlog, icon: 'book', requires: ['website.manage', 'website.branch', 'blog.write'] },
          { to: paths.adminWebsiteCards, label: st.navCards, icon: 'palette', requires: 'website.manage' },
          { to: paths.adminWebsiteTestimonials, label: st.navTestimonials, icon: 'chat', requires: 'website.manage' },
          { to: paths.adminWebsiteAdmins, label: st.navWebsiteAdmins, icon: 'people', requires: 'website.manage' },
        ],
        'website',
      ),
    ],
  },
  {
    id: 'staff',
    label: mn.groupStaff,
    icon: 'badge',
    items: [
      moduleEntry(
        'employees',
        mn.employees,
        'badge',
        [
          { to: paths.adminPeople, label: ht.navEmployees, icon: 'badge', requires: 'employees.view' },
          { to: paths.adminPeopleOverview, label: ht.navOverview, icon: 'insights', requires: 'employees.view' },
          // Who reports to whom, by branch and department, printable (docs/HRMS.md §15; D64).
          { to: paths.adminOrgChart, label: rz.navOrgChart, icon: 'tree', requires: 'employees.view' },
          // Resignations handed in by staff: HR accepts them; a manager opens their own people's from the notice (D65).
          { to: paths.adminResignations, label: rz.navResignations, icon: 'badge', requires: ['employees.view', 'employees.lifecycle'] },
          { to: paths.adminDocuments, label: ht.navDocuments, icon: 'folder', requires: 'documents.verify', module: 'hrDocuments' },
          { to: paths.adminOffers, label: ht.navOffers, icon: 'folder', requires: ['offers.release', 'letters.issue'], module: 'hrDocuments' },
        ],
        'people',
      ),
      // Branch managers mark attendance and approve leave; HR also finalizes and adjusts. Anyone who views attendance
      // may open the pages.
      moduleEntry(
        'attendance',
        mn.attendance,
        'clock',
        [
          { to: paths.adminAttendance, label: ht.navAttendance, icon: 'clock', requires: ['attendance.manage', 'attendance.finalize', 'hr.config'], page: 'attendance.view' },
          // A branch's year: its holidays and its own changes, asked for by the branch and approved by HR (D61).
          { to: paths.adminHolidayCalendar, label: lr.navCalendar, icon: 'calendar', requires: ['attendance.manage', 'hr.config'], page: 'attendance.view' },
        ],
        'attendance',
      ),
      { to: paths.adminLeave, label: ht.navLeave, icon: 'calendar', requires: ['leave.approve', 'leave.adjust'], page: 'attendance.view', module: 'leave' },
      // Those who prepare or approve payroll see the menu item; salary viewers may open the page.
      { to: paths.adminPayroll, label: ht.navPayrollRuns, icon: 'payments', requires: ['payroll.run', 'payroll.approve'], page: 'salary.view', module: 'payroll' },
      // Job openings at the branches, their candidates and interviews, offers and joining (docs/HIRING.md; D66).
      moduleEntry(
        'hiring',
        mn.hiring,
        'people',
        [
          { to: paths.adminHiring, label: hg.navOpenings, icon: 'badge', requires: 'hiring.view' },
          { to: paths.adminHiringWebsite, label: hg.navWebsite, icon: 'mail', requires: 'hiring.manage' },
        ],
        'hiring',
      ),
      // Policy circulars staff must read and acknowledge (docs/BRANCH_OPS.md §3).
      { to: paths.adminCirculars, label: cc.nav, icon: 'megaphone', requires: 'circulars.publish', module: 'circulars' },
      // The Help guides' slide decks, with each person's progress (docs/HELP.md): LITMUS keeps it with the staff's work.
      { to: paths.adminTraining, label: hp.navTraining, icon: 'training', requires: null, module: 'training' },
    ],
  },
  // A library's own work, in the place of LITMUS's Academics.
  {
    id: 'circulation',
    label: mn.groupCirculation,
    icon: 'scan',
    items: [
      { to: paths.adminDesk, label: t.navDesk, icon: 'scan', requires: 'loans.issue', module: 'desk' },
      { to: paths.adminReservations, label: t.navReservations, icon: 'bookmark', requires: 'reservations.manage', module: 'reservations' },
      { to: paths.adminTransfers, label: t.navTransfers, icon: 'truck', requires: 'books.transfer', module: 'transfers' },
      { to: paths.opsDeliveries, label: dt.nav, icon: 'parcel', requires: 'delivery.manage', module: 'deliveries' },
    ],
  },
  {
    id: 'collection',
    label: mn.groupCollection,
    icon: 'book',
    items: [
      moduleEntry('catalogue', mn.catalogue, 'book', [
        { to: paths.adminBooks, label: t.navCatalogue, icon: 'book', requires: 'books.view' },
        { to: paths.adminBooksBulk, label: lt.bulkNav, icon: 'plus', requires: ['copies.manage', 'books.create'] },
      ]),
      moduleEntry('inventory', mn.inventory, 'shelves', [
        { to: paths.adminInventory, label: t.navInventory, icon: 'shelves', requires: 'books.view' },
        { to: paths.adminShelve, label: lt.shelveNav, icon: 'shelves', requires: 'copies.manage' },
      ]),
    ],
  },
  // Looking after a branch (docs/BRANCH_OPS.md; D67), its passwords, print files, things and photos.
  {
    id: 'operations',
    label: mn.groupOperations,
    icon: 'wrench',
    items: [
      // Incidents at the branches: those who record or handle them; anyone given one to handle opens it from its notice
      // (the page is open to all staff, AdminApp.tsx; docs/INCIDENTS.md).
      { to: paths.adminIncidents, label: inc.nav, icon: 'alert', requires: ['incidents.record', 'incidents.view', 'incidents.manage', 'incidents.restricted'], module: 'incidents' },
      // Problems reported and fixed, and the opening, closing and safety checklists.
      moduleEntry('facility', mn.facility, 'wrench', [
        { to: paths.opsUpkeep, label: uk.nav, icon: 'wrench', requires: ['upkeep.report', 'upkeep.manage'], module: 'upkeep' },
        { to: paths.opsChecklists, label: ck.nav, icon: 'checklist', requires: ['checklists.fill', 'checklists.manage'], module: 'checklists' },
      ]),
      // The branch's passwords: everyone on staff, who sees only those shared with them (docs/VAULT.md).
      { to: paths.adminVault, label: vt.nav, icon: 'key', requires: null, module: 'vault' },
      // Head office's print-ready files for the branches (docs/PRINT_KIT.md).
      { to: paths.adminPrintKit, label: pk.nav, icon: 'print', requires: ['printkit.use', 'printkit.manage'], module: 'printkit' },
      moduleEntry(
        'assets',
        mn.assets,
        'laptop',
        [
          { to: paths.opsAssets, label: ar.nav, icon: 'laptop', requires: 'assets.view' },
          { to: paths.opsAssetReport, label: ar.navReport, icon: 'sheet', requires: 'assets.view' },
        ],
        'assets',
      ),
      // Bookmarks, bags, stationery and branch supplies: stock, moves, transfers and counts (docs/STOCK.md).
      { to: paths.adminStock, label: sk.nav, icon: 'parcel', requires: 'stock.view', module: 'stock' },
      // Photo albums of the branch's events, published to its members (docs/ALBUMS.md).
      { to: paths.adminAlbums, label: al.nav, icon: 'camera', requires: 'albums.view', module: 'albums' },
      // Schools, companies and housing societies with a tie-up, their terms, members and figures (docs/PARTNERS.md).
      { to: paths.adminPartners, label: pt.nav, icon: 'store', requires: 'partners.view', module: 'partners' },
    ],
  },
  // Members' payments and the organisation's spending (docs/CASHBOOK.md, docs/EXPENSES.md, docs/PURCHASING.md).
  {
    id: 'finance',
    label: mn.groupFinance,
    icon: 'wallet',
    items: [
      moduleEntry('payments', mn.membershipPayments, 'payments', [
        { to: paths.adminPayments, label: lt.navPayments, icon: 'payments', requires: 'payments.view' },
        { to: paths.adminPlans, label: t.navPlans, icon: 'card', requires: 'plans.manage' },
        { to: paths.adminDeposits, label: t.navDepositApprovals, icon: 'wallet', requires: 'deposits.approve' },
      ]),
      // Buying for the branches (vendors, purchase orders, their deliveries and bills) and the other expenses.
      // Everyone who raises, approves or pays expenses sees the Expenses tab; each sees what is theirs to (the server decides).
      moduleEntry('purchases', mn.purchases, 'parcel', [
        { to: paths.adminPurchaseOrders, label: pu.navOrders, icon: 'parcel', requires: 'purchasing.view', module: 'purchasing' },
        { to: paths.adminVendorBills, label: pu.navBills, icon: 'payments', requires: 'purchasing.view', module: 'purchasing' },
        { to: paths.adminExpenses, label: ex.nav, icon: 'payments', requires: ['expenses.submit', 'expenses.approve', 'expenses.pay'], module: 'expenses' },
        { to: paths.adminBillsDue, label: ex.navDue, icon: 'calendar', requires: ['expenses.pay', 'expenses.approve'], module: 'expenses' },
        { to: paths.adminVendors, label: pu.navVendors, icon: 'store', requires: 'purchasing.view', module: 'purchasing' },
        { to: paths.adminPurchasingReports, label: pu.navReports, icon: 'sheet', requires: 'purchasing.view', module: 'purchasing' },
        { to: paths.adminExpenseReports, label: ex.navReports, icon: 'sheet', requires: ['expenses.approve', 'expenses.pay'], module: 'expenses' },
      ]),
      moduleEntry(
        'cash',
        mn.cash,
        'wallet',
        [
          { to: paths.adminCash, label: cb.nav, icon: 'wallet', requires: 'cash.view' },
          { to: paths.adminCashReports, label: cb.navReports, icon: 'insights', requires: 'cash.view' },
        ],
        'cashbook',
      ),
      // GST tax invoices and credit notes of members' payments, and the monthly GST summary (docs/INVOICES.md).
      { to: paths.adminInvoices, label: iv.navInvoices, icon: 'sheet', requires: 'invoices.view', module: 'invoices' },
      // Member discounts staff give when selling a plan, the ones above the limit waiting for a second person, and the
      // figures (docs/INVOICES.md §6).
      moduleEntry(
        'discounts',
        mn.discounts,
        'payments',
        [
          { to: paths.adminDiscounts, label: iv.navDiscounts, icon: 'payments', requires: ['discounts.manage', 'discounts.approve'] },
          { to: paths.adminDiscountApprovals, label: iv.navApprovals, icon: 'payments', requires: 'discounts.approve' },
        ],
        'discounts',
      ),
    ],
  },
  {
    id: 'analytics',
    label: mn.groupAnalytics,
    icon: 'insights',
    items: [
      // Bringing records in from an old system: owners with every branch (docs/IMPORT.md).
      { to: paths.adminImport, label: im.nav, icon: 'upload', requires: 'records.import', module: 'imports' },
      // A branch's week: its figures, the meeting's agenda and minutes, and action points until done (docs/REVIEWS.md).
      { to: paths.adminReviews, label: rv.nav, icon: 'calendar', requires: 'reviews.manage', module: 'reviews' },
      // One branch's month beside the month before, printable (docs/INSIGHTS.md).
      { to: paths.adminBranchReport, label: rt.navReport, icon: 'print', requires: 'reports.view', module: 'insights' },
      moduleEntry(
        'overviews',
        mn.overviews,
        'insights',
        [
          { to: paths.adminMembersOverview, label: rt.navMembers, icon: 'insights', requires: 'members.view' },
          { to: paths.adminLendingOverview, label: rt.navLending, icon: 'insights', requires: 'members.view' },
          { to: paths.adminCatalogueOverview, label: rt.navCatalogue, icon: 'insights', requires: 'books.view' },
        ],
        'insights',
      ),
    ],
  },
  {
    id: 'organisation',
    label: mn.groupOrganisation,
    icon: 'building',
    items: [
      // Everyone may look a branch or department up; the menu shows them to those who run them.
      moduleEntry('branches', mn.branches, 'store', [
        { to: paths.adminBranches, label: t.navBranches, icon: 'store', requires: ['branches.manage', 'staff.view'], page: 'branches.view' },
        { to: paths.adminDepartments, label: t.navDepartments, icon: 'tree', requires: ['departments.manage', 'staff.view'], page: 'branches.view' },
      ]),
      { to: paths.adminStaff, label: t.navStaff, icon: 'key', requires: 'staff.view' },
      // A tablet at the branch door where staff check in and out (docs/HRMS.md §8): LITMUS lists devices here.
      { to: paths.adminKiosks, label: atx.navKiosks, icon: 'clock', requires: 'kiosks.manage', module: 'kiosk' },
      { to: paths.adminAudit, label: t.navAudit, icon: 'history', requires: 'audit.view' },
      { to: paths.adminOrgs, label: t.navOrganizations, icon: 'building', requires: 'superAdmin' },
    ],
  },
  // Every setting, by area, until one Master control page holds them all: what each role allows, the organisation's
  // rules, each module's settings and (Super Admins) the platform's own.
  {
    id: 'settings',
    label: mn.groupSettings,
    icon: 'tune',
    items: [
      moduleEntry('control', mn.masterControl, 'tune', [
        // Every settings area, searchable (control/settingsIndex.ts): for anyone who may change one of them.
        { to: paths.adminSettings, label: ct.navHub, icon: 'search', requires: SETTINGS_REQUIRES, anyOf: SETTINGS_PAGES },
        { to: paths.adminBranding, label: ct.navBranding, icon: 'palette', requires: 'config.manage' },
        { to: paths.adminLibraryRules, label: ct.navRules, icon: 'book', requires: 'config.manage' },
        // Owners see the switches; only a Super Admin changes them (the page and functions/src/organization/modules.ts).
        { to: paths.adminModules, label: ct.navModules, icon: 'tune', requires: 'config.manage' },
        { to: paths.adminRoles, label: ct.navRoles, icon: 'key', requires: 'roles.manage' },
        { to: paths.adminTargets, label: rt.navTargets, icon: 'insights', requires: 'targets.manage', module: 'insights' },
      ]),
      moduleEntry('staffSettings', mn.staffSettings, 'badge', [
        { to: paths.adminHrSettings, label: ht.navJobSettings, icon: 'badge', requires: 'hr.config', module: 'people' },
        { to: paths.adminSettingsSchedule, label: ht.navScheduleSettings, icon: 'clock', requires: 'hr.config', module: 'attendance' },
        { to: paths.adminSettingsLeave, label: ht.navLeaveTypes, icon: 'calendar', requires: 'hr.config', module: 'leave' },
        { to: paths.adminSettingsLeavePolicies, label: lr.navPolicies, icon: 'calendar', requires: 'hr.config', module: 'leave' },
        { to: paths.adminSettingsLines, label: rz.navLineSettings, icon: 'tree', requires: 'hr.config', module: 'people' },
        { to: paths.adminSettingsDocuments, label: ht.navDocumentTypes, icon: 'folder', requires: 'hr.config', module: 'hrDocuments' },
        { to: paths.adminSettingsLetters, label: ht.navLetterTemplates, icon: 'folder', requires: 'hr.config', module: 'hrDocuments' },
        { to: paths.adminSettingsPayroll, label: ht.navPayrollSettings, icon: 'payments', requires: 'salary.edit', module: 'payroll' },
      ]),
      moduleEntry('memberSettings', mn.memberSettings, 'person', [
        { to: paths.adminSettingsDelivery, label: dt.navSettings, icon: 'parcel', requires: 'delivery.configure', module: 'deliveries' },
        { to: paths.adminSettingsMemberLetters, label: ml.navTemplates, icon: 'folder', requires: 'memberLetters.manage', module: 'memberLetters' },
        { to: paths.adminSettingsEnquiries, label: eq.navSettings, icon: 'chat', requires: 'config.manage', module: 'enquiries' },
      ]),
      moduleEntry('financeSettings', mn.financeSettings, 'payments', [
        { to: paths.adminSettingsExpenses, label: ex.navSettings, icon: 'payments', requires: 'config.manage', module: 'expenses' },
        { to: paths.adminSettingsPurchasing, label: pu.navSettings, icon: 'parcel', requires: 'config.manage', module: 'purchasing' },
        { to: paths.adminSettingsInvoices, label: iv.navSettings, icon: 'payments', requires: 'invoices.configure', module: 'invoices' },
      ]),
      // Every notification and the channels it goes out on (in the app, WhatsApp, email), per organisation and branch.
      moduleEntry('notifications', mn.notifications, 'bell', [
        { to: paths.adminNotifications, label: et.navNotifications, icon: 'bell', requires: 'config.manage' },
        { to: paths.adminSettingsWhatsApp, label: wt.nav, icon: 'chat', requires: 'messaging.manage', module: 'whatsapp' },
      ]),
      { to: paths.adminWebsiteConnections, label: st.navConnections, icon: 'tune', requires: 'website.manage', module: 'website' },
      // Super Admins: the platform's own settings and figures.
      moduleEntry('platform', mn.platform, 'speed', [
        // The one sender of every organisation's email and its ZeptoMail key (docs/EMAIL.md).
        { to: paths.adminEmail, label: et.navEmail, icon: 'mail', requires: 'superAdmin' },
        // The platform's one Google Maps key for address search, fees by distance and route order (docs/DELIVERY.md §8).
        { to: paths.adminMaps, label: mp.nav, icon: 'parcel', requires: 'superAdmin' },
        // The Facebook page whose lead ads come in as enquiries, and its sealed keys (docs/ENQUIRIES.md §7).
        { to: paths.adminFacebookLeads, label: eq.navFacebook, icon: 'chat', requires: 'superAdmin', module: 'enquiries' },
        // Which build runs here and what changed in each release (admin/changelog.ts).
        { to: paths.adminVersions, label: ct.navVersions, icon: 'versions', requires: 'superAdmin' },
        // How long each action takes on the live site and how much it reads (core/perf.ts).
        { to: paths.adminSpeed, label: ct.navSpeed, icon: 'speed', requires: 'superAdmin' },
        // Stored files no record owns any more (functions/src/platform/leftovers.ts).
        { to: paths.adminLeftoverFiles, label: ct.navLeftovers, icon: 'folder', requires: 'superAdmin' },
      ]),
    ],
  },
  // Every staff member's own job: their profile, attendance, leave, payslips and documents (LITMUS keeps these on a
  // site of their own; here they are one page of tabs).
  moduleEntry('me', mn.myEmployment, 'home', [
    { to: paths.staff, label: ht.navMyProfile, icon: 'person', requires: null },
    { to: paths.adminMyAttendance, label: ht.navMyAttendance, icon: 'clock', requires: null, module: 'attendance' },
    { to: paths.adminMyLeave, label: ht.navMyLeave, icon: 'calendar', requires: null, module: 'leave' },
    { to: paths.adminMyPayslips, label: ht.navMyPayslips, icon: 'payments', requires: null, module: 'payroll' },
    { to: paths.adminMyDeliveries, label: dt.navMine, icon: 'parcel', requires: ['delivery.execute', 'delivery.manage'], module: 'deliveries' },
    { to: paths.adminMyOnboarding, label: ht.obNav, icon: 'badge', requires: null, module: 'people' },
    { to: paths.adminMyInterviews, label: hg.navMyInterviews, icon: 'people', requires: null, module: 'hiring', interviewers: true },
    { to: paths.adminMyCirculars, label: cc.navMine, icon: 'megaphone', requires: null, module: 'circulars' },
    { to: paths.adminMyAssets, label: ar.navMine, icon: 'laptop', requires: null, module: 'assets' },
    { to: paths.adminMyResignation, label: rz.navMyResignation, icon: 'logout', requires: null, module: 'people' },
  ]),
  // How each part of the console works, for everyone on staff (docs/HELP.md).
  { to: paths.adminHelp, label: hp.navHelp, icon: 'help', requires: null },
];

/** An item with its module: its own, else its module entry's, else its group's. */
const withModule = (i: NavItem, module: ModuleKey | undefined): NavItem => (module && !i.module ? { ...i, module } : i);

/** The pages of a menu entry: a module's tabs (each with its module), or the item itself. */
const pagesOf = (i: NavItem, module?: ModuleKey): NavItem[] => (i.tabs ? i.tabs.map((tab) => withModule(tab, i.module ?? module)) : [withModule(i, module)]);

/** The pages of a menu, each with its module (its module entry's or group's, if it names none). */
const itemsOf = (entries: NavEntry[]) => entries.flatMap((e) => (isGroup(e) ? e.items.flatMap((i) => pagesOf(i, e.module)) : pagesOf(e)));

/** Every page in the menu (a module's tabs one by one), for guards and titles. */
export const NAV: NavItem[] = itemsOf(MENU);

/** A module's state where the person works (Workspace `moduleState`). */
export type ModuleStateOf = (key: ModuleKey) => ModuleState;
/** Before the switches are known, and wherever none apply: everything On (the server still refuses what is off). */
export const ALL_ON: ModuleStateOf = () => 'ON';

export const allowed = (claims: StoriesClaims, orgId: string | null, requires: Requirement) =>
  requires === null ? true : requires === 'superAdmin' ? claims.sa : (Array.isArray(requires) ? requires : [requires]).some((p) => can(claims, p, orgId));

/**
 * The menu for the current user: items they may use, modules with the tabs they may use, groups with none left
 * removed (UI convenience only). A page whose module is Off where they work is left out; one that is Coming soon stays,
 * marked `soon`, so people see it is on its way. An Upcoming one is listed only for a Super Admin (only they meet the
 * state, Workspace `seenState`), marked `upcoming`: they may open it to try it (D94). A module entry opens its first
 * tab in use (else its first upcoming one), and is itself Coming soon or Upcoming only when all its tabs are.
 */
export function visibleMenu(claims: StoriesClaims, orgId: string | null, stateOf: ModuleStateOf = ALL_ON, person: MenuPerson = NOBODY): NavEntry[] {
  if (!isStaff(claims)) return [];
  const shown = (i: NavItem, inherited?: ModuleKey): NavItem[] => {
    if (i.tabs) {
      const tabs = i.tabs.flatMap((tab) => shown(tab, i.module ?? inherited));
      if (!tabs.length) return [];
      const open = tabs.find((tab) => !tab.soon && !tab.upcoming) ?? tabs.find((tab) => !tab.soon);
      const flag = !open ? { soon: true as const } : open.upcoming ? { upcoming: true as const } : {};
      return [{ ...i, tabs, to: (open ?? tabs[0]).to, ...flag }];
    }
    if (!allowed(claims, orgId, i.requires)) return [];
    if (i.interviewers && !(orgId && person.interviewsIn?.includes(orgId))) return [];
    if (i.anyOf && !i.anyOf.some((p) => allowed(claims, orgId, p.requires) && pageOn(p.to, stateOf))) return [];
    const module = i.module ?? inherited;
    const state = module ? stateOf(module) : 'ON';
    if (state === 'OFF') return [];
    if (state === 'COMING_SOON') return [{ ...i, module, soon: true }];
    // Upcoming (D94): a Super Admin tries it before it is switched on; staff never meet it (`seenState`), but the
    // menu doesn't lean on that alone.
    if (state === 'UPCOMING') return claims.sa ? [{ ...i, module, upcoming: true }] : [];
    return [i];
  };
  return MENU.flatMap((e): NavEntry[] => {
    if (!isGroup(e)) return shown(e);
    const items = e.items.flatMap((i) => shown(i, e.module));
    return items.length ? [{ ...e, items }] : [];
  });
}

/** The pages a user can open from the menu, flattened (a module's tabs one by one, not those Coming soon): Quick find and the Dashboard. */
export const visibleNav = (claims: StoriesClaims, orgId: string | null, stateOf: ModuleStateOf = ALL_ON, person: MenuPerson = NOBODY) =>
  itemsOf(visibleMenu(claims, orgId, stateOf, person)).filter((i) => !i.soon);

/** The menu item a location belongs to (longest matching path), for guards and titles: a module's tab, not the module. */
export function navItemFor(pathname: string): NavItem | undefined {
  return NAV.filter((i) => pathname === i.to || (!i.home && pathname.startsWith(`${i.to}/`))).sort((a, b) => b.to.length - a.to.length)[0];
}

/** Whether the page a link opens is usable where the person works: its module (if any) is On, or Upcoming for a Super Admin. */
export function pageOn(to: string, stateOf: ModuleStateOf): boolean {
  // A link may carry a query (a tab, a filter): the page is the part before it.
  const module = navItemFor(to.split(/[?#]/)[0])?.module;
  return !module || inUse(stateOf(module));
}

/** Whether a menu entry (a page, or a module through its tabs) holds the page at `to`. */
const holds = (i: NavItem, to: string) => i.to === to || !!i.tabs?.some((tab) => tab.to === to);

/** The menu entry a location belongs to (the module whose tab it is, or the page itself), so the menu can mark it. */
export function entryFor(entries: NavEntry[], pathname: string): NavItem | undefined {
  const to = navItemFor(pathname)?.to;
  if (!to) return undefined;
  return entries.flatMap((e) => (isGroup(e) ? e.items : [e])).find((i) => holds(i, to));
}

/** The group holding a location, so it is the one open. */
export function groupFor(entries: NavEntry[], pathname: string): NavGroup | undefined {
  const to = navItemFor(pathname)?.to;
  return to ? (entries.find((e) => isGroup(e) && e.items.some((i) => holds(i, to))) as NavGroup | undefined) : undefined;
}

/** Every module entry (one with tabs) in a menu, wherever it sits. */
export const moduleEntries = (entries: NavEntry[]): NavItem[] => entries.flatMap((e) => (isGroup(e) ? e.items : [e])).filter((i) => !!i.tabs);

/** The module (menu entry with tabs) whose tab is exactly the page at `to`, in the full menu: its page frames the tab. */
export const moduleOfTab = (to: string): NavItem | undefined => moduleEntries(MENU).find((m) => m.tabs!.some((tab) => tab.to === to));
