import { can, isStaff, type StoriesClaims } from '../auth/claims';
import type { ModuleKey, ModuleState } from '../generated/modules';
import type { Permission } from '../generated/rbac';
import { paths } from '../paths';
import { t } from '../strings';
import { ct } from '../strings/control';
import { ht } from '../strings/hr';
import { dv } from '../strings/devices';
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
import { sc } from '../strings/staffCash';
import { fi } from '../strings/finance';
import { pu } from '../strings/purchasing';
import { iv } from '../strings/invoices';
import { tx as tdsText } from '../strings/tds';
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
import type { IconName } from '../shared/ui';
import { SETTINGS_PAGES, SETTINGS_REQUIRES } from './control/settingsIndex';

/** Permission needed in the current organization (any of a list); `superAdmin` for platform pages; null for everyone. */
export type Requirement = Permission | Permission[] | 'superAdmin' | null;

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Who sees the menu item. */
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
   * Shown only while one of these pages is allowed and in use where the person works (All settings: its areas). A
   * part of one page (a tab) names its own module.
   */
  anyOf?: { to: string; requires: Requirement; module?: ModuleKey }[];
  /**
   * Shown only to those who have (or had) an interview to take in the organization: booking one marks it on their
   * profile (users/{uid}.interviewsIn, docs/HIRING.md §3), which the console already watches. The page itself stays
   * open to everyone on staff (a notice links to it).
   */
  interviewers?: true;
}

/** What the menu needs of the person besides their token: the organizations they have interviews to take in. */
export interface MenuPerson {
  interviewsIn?: string[] | null;
}
const NOBODY: MenuPerson = {};

export interface NavGroup {
  /** Stable id for remembering whether the group is open. */
  id: string;
  label: string;
  icon: IconName;
  /** The module of every item in the group that names none. */
  module?: ModuleKey;
  items: NavItem[];
}

export type NavEntry = NavItem | NavGroup;
export const isGroup = (e: NavEntry): e is NavGroup => 'items' in e;

/**
 * The staff console's one menu (as in LITMUS): the Dashboard, then groups by who the work is for, in the order it
 * happens: the branch's daily work (circulation, the collection, members), the website, staff and HR, the
 * organization and its settings, each person's own job ("My employment"), and last Help and the Training hub.
 * Everyone sees only what their roles allow; a group with nothing left for someone isn't shown. Members never see
 * this: they use the member area on the website. Security is not decided here: the rules and functions check every
 * read and write.
 */
export const MENU: NavEntry[] = [
  { to: paths.admin, label: t.navDashboard, icon: 'dashboard', requires: null, home: true },
  {
    id: 'circulation',
    label: t.groupCirculation,
    icon: 'scan',
    items: [
      { to: paths.adminDesk, label: t.navDesk, icon: 'scan', requires: 'loans.issue', module: 'desk' },
      { to: paths.adminReservations, label: t.navReservations, icon: 'bookmark', requires: 'reservations.manage', module: 'reservations' },
      { to: paths.adminTransfers, label: t.navTransfers, icon: 'truck', requires: 'books.transfer', module: 'transfers' },
      // The phone-friendly Scan screen of a paired scanner phone: what is done is the Desk's, with one's own rights (D141).
      { to: paths.adminScan, label: dv.scanNav, icon: 'phone', requires: ['loans.issue', 'loans.return', 'copies.manage', 'books.transfer'], module: 'scanners' },
      { to: paths.opsDeliveries, label: dt.nav, icon: 'parcel', requires: 'delivery.manage', module: 'deliveries' },
      { to: paths.adminLendingOverview, label: rt.navLending, icon: 'insights', requires: 'members.view', module: 'insights' },
    ],
  },
  {
    id: 'collection',
    label: t.groupCollection,
    icon: 'book',
    items: [
      { to: paths.adminBooks, label: t.navCatalogue, icon: 'book', requires: 'books.view' },
      { to: paths.adminBooksBulk, label: lt.bulkNav, icon: 'plus', requires: ['copies.manage', 'books.create'] },
      { to: paths.adminInventory, label: t.navInventory, icon: 'shelves', requires: 'books.view' },
      { to: paths.adminShelve, label: lt.shelveNav, icon: 'shelves', requires: 'copies.manage' },
      // Bookmarks, bags, stationery and branch supplies: stock, moves, transfers and counts (docs/STOCK.md).
      { to: paths.adminStock, label: sk.nav, icon: 'parcel', requires: 'stock.view', module: 'stock' },
      { to: paths.adminCatalogueOverview, label: rt.navCatalogue, icon: 'insights', requires: 'books.view', module: 'insights' },
    ],
  },
  {
    id: 'members',
    label: t.groupMembers,
    icon: 'person',
    items: [
      { to: paths.adminMembers, label: t.navMembers, icon: 'person', requires: 'members.view' },
      { to: paths.adminPlans, label: t.navPlans, icon: 'card', requires: 'plans.manage' },
      { to: paths.adminPayments, label: lt.navPayments, icon: 'payments', requires: 'payments.view' },
      { to: paths.adminDeposits, label: t.navDepositApprovals, icon: 'wallet', requires: 'deposits.approve' },
      // Member discounts staff give when selling a plan, the ones above the limit waiting for a second person, and the
      // figures (docs/INVOICES.md §6).
      { to: paths.adminDiscounts, label: iv.navDiscounts, icon: 'payments', requires: ['discounts.manage', 'discounts.approve'], module: 'discounts' },
      { to: paths.adminDiscountApprovals, label: iv.navApprovals, icon: 'payments', requires: 'discounts.approve', module: 'discounts' },
      { to: paths.adminMembersOverview, label: rt.navMembers, icon: 'insights', requires: 'members.view', module: 'insights' },
      // Members' and staff's: for those who may see either at the branch.
      { to: paths.adminBirthdays, label: rc.birthdaysNav, icon: 'calendar', requires: ['members.view', 'employees.view'], module: 'birthdays' },
      { to: paths.adminMissingDetails, label: rc.missingNav, icon: 'alert', requires: ['members.view', 'employees.view'], module: 'missingDetails' },
      { to: paths.adminFeedback, label: fb.nav, icon: 'chat', requires: 'feedback.manage', module: 'feedback' },
      { to: paths.adminPosters, label: fb.navPosters, icon: 'print', requires: 'feedback.manage', module: 'feedback' },
      // Schools, companies and housing societies with a tie-up, their terms, members and figures (docs/PARTNERS.md).
      { to: paths.adminPartners, label: pt.nav, icon: 'store', requires: 'partners.view', module: 'partners' },
      // The numbered register of letters and certificates issued to members (docs/MEMBER_LETTERS.md).
      { to: paths.adminMemberLetters, label: ml.nav, icon: 'folder', requires: 'memberLetters.issue', module: 'memberLetters' },
      // Photo albums of the branch's events, published to its members (docs/ALBUMS.md).
      { to: paths.adminAlbums, label: al.nav, icon: 'camera', requires: 'albums.view', module: 'albums' },
      // What members order in their account and sales at the counter (docs/SHOP.md).
      { to: paths.adminShop, label: sh.nav, icon: 'store', requires: ['shop.sell', 'shop.cancel'], module: 'shop' },
    ],
  },
  // The website, in the order of the crossmaze.in admin panel.
  {
    id: 'website',
    label: st.groupWebsite,
    icon: 'explore',
    module: 'website',
    items: [
      { to: paths.adminWebsite, label: st.navWebsiteHome, icon: 'dashboard', requires: ['website.manage', 'website.branch', 'blog.write'] },
      { to: paths.adminWebsiteSettings, label: st.navSettings, icon: 'tune', requires: 'website.manage' },
      { to: paths.adminWebsiteSections, label: st.navSections, icon: 'folder', requires: 'website.manage' },
      { to: paths.adminWebsiteBranches, label: st.navBranchPages, icon: 'store', requires: ['website.manage', 'website.branch'] },
      { to: paths.adminWebsitePromotions, label: st.navPromotions, icon: 'bell', requires: 'website.manage' },
      { to: paths.adminWebsiteJobs, label: st.navJobs, icon: 'badge', requires: 'website.manage' },
      { to: paths.adminWebsiteBlog, label: st.navBlog, icon: 'book', requires: ['website.manage', 'website.branch', 'blog.write'] },
      { to: paths.adminWebsiteCards, label: st.navCards, icon: 'palette', requires: 'website.manage' },
      { to: paths.adminWebsiteTestimonials, label: st.navTestimonials, icon: 'chat', requires: 'website.manage' },
    ],
  },
  {
    id: 'enquiries',
    label: st.groupEnquiries,
    icon: 'chat',
    module: 'website',
    items: [
      // People who may join, from wherever they came, followed up until they join (docs/ENQUIRIES.md).
      { to: paths.adminEnquiries, label: eq.nav, icon: 'chat', requires: 'enquiries.view', module: 'enquiries' },
      { to: paths.adminEnquiriesOverview, label: eq.navOverview, icon: 'insights', requires: 'enquiries.view', module: 'enquiries' },
      { to: paths.adminWebsiteSubmissions, label: st.navSubmissions, icon: 'folder', requires: ['website.manage', 'website.branch'] },
      { to: paths.adminWebsiteCalls, label: st.navCalls, icon: 'insights', requires: 'website.manage' },
    ],
  },
  // Finance: a branch's cash, buying and paying (one page, Purchases & payments, D111), the reports and tax invoices
  // (docs/CASHBOOK.md, docs/EXPENSES.md, docs/PURCHASING.md).
  {
    id: 'money',
    label: fi.group,
    icon: 'wallet',
    items: [
      { to: paths.adminCash, label: cb.nav, icon: 'wallet', requires: 'cash.view', module: 'cashbook' },
      { to: paths.adminCashReports, label: cb.navReports, icon: 'insights', requires: 'cash.view', module: 'cashbook' },
      // Cash held by a person who works across branches (docs/STAFF_CASH.md, D131): theirs, or everyone's to manage.
      { to: paths.adminStaffCash, label: sc.nav, icon: 'card', requires: ['staffcash.hold', 'staffcash.view', 'staffcash.manage'], module: 'staffCash' },
      // Everyone who raises orders, adds, approves or pays bills, or sees purchasing; each sees the tabs that are theirs
      // (the server decides). In both modules (bills without an order, purchasing): shown while either is on for them.
      {
        to: paths.adminFinance,
        label: fi.nav,
        icon: 'payments',
        requires: ['purchasing.view', 'purchasing.raise', 'expenses.submit', 'expenses.approve', 'expenses.pay'],
        anyOf: [
          { to: paths.adminExpenseReports, requires: ['expenses.submit', 'expenses.approve', 'expenses.pay'] },
          { to: paths.adminPurchasingReports, requires: ['purchasing.view', 'purchasing.raise'] },
        ],
      },
      { to: paths.adminExpenseReports, label: ex.navReports, icon: 'sheet', requires: ['expenses.approve', 'expenses.pay'], module: 'expenses' },
      { to: paths.adminPurchasingReports, label: pu.navReports, icon: 'sheet', requires: 'purchasing.view', module: 'purchasing' },
      // GST tax invoices and credit notes of members' payments, and the monthly GST summary (docs/INVOICES.md).
      { to: paths.adminInvoices, label: iv.navInvoices, icon: 'sheet', requires: 'invoices.view', module: 'invoices' },
      // TDS deducted on payments and salaries, its challans and quarterly returns, the workbook for the CA (docs/TDS.md).
      { to: paths.adminTds, label: tdsText.nav, icon: 'sheet', requires: ['tds.view', 'tds.manage'], module: 'tds' },
    ],
  },
  // Looking after a branch (docs/BRANCH_OPS.md; D67): problems reported and fixed, the opening, closing and safety
  // checklists, and the branch's equipment.
  {
    id: 'branchOps',
    label: uk.group,
    icon: 'wrench',
    items: [
      { to: paths.opsUpkeep, label: uk.nav, icon: 'wrench', requires: ['upkeep.report', 'upkeep.manage'], module: 'upkeep' },
      { to: paths.opsChecklists, label: ck.nav, icon: 'checklist', requires: ['checklists.fill', 'checklists.manage'], module: 'checklists' },
      { to: paths.opsAssets, label: ar.nav, icon: 'laptop', requires: 'assets.view', module: 'assets' },
      { to: paths.opsAssetReport, label: ar.navReport, icon: 'sheet', requires: 'assets.view', module: 'assets' },
    ],
  },
  {
    id: 'staff',
    label: t.groupStaff,
    icon: 'badge',
    items: [
      { to: paths.adminPeopleOverview, label: ht.navOverview, icon: 'insights', requires: 'employees.view', module: 'people' },
      { to: paths.adminPeople, label: ht.navEmployees, icon: 'badge', requires: 'employees.view', module: 'people' },
      // Who reports to whom, by branch and department, printable (docs/HRMS.md §15; D64).
      { to: paths.adminOrgChart, label: rz.navOrgChart, icon: 'tree', requires: 'employees.view', module: 'people' },
      // Resignations handed in by staff: HR accepts them; a manager opens their own people's from the notice (D65).
      { to: paths.adminResignations, label: rz.navResignations, icon: 'badge', requires: ['employees.view', 'employees.lifecycle'], module: 'people' },
      // Policy circulars staff must read and acknowledge (docs/BRANCH_OPS.md §3).
      { to: paths.adminCirculars, label: cc.nav, icon: 'megaphone', requires: 'circulars.publish', module: 'circulars' },
      { to: paths.adminDocuments, label: ht.navDocuments, icon: 'folder', requires: 'documents.verify', module: 'hrDocuments' },
      { to: paths.adminOffers, label: ht.navOffers, icon: 'folder', requires: ['offers.release', 'letters.issue'], module: 'hrDocuments' },
      // Branch managers mark attendance and approve leave; HR also finalizes and adjusts. Anyone who views attendance may open the pages.
      {
        to: paths.adminAttendance,
        label: ht.navAttendance,
        icon: 'clock',
        requires: ['attendance.manage', 'attendance.finalize', 'hr.config'],
        page: 'attendance.view',
        module: 'attendance',
      },
      // A branch's year: its holidays and its own changes, asked for by the branch and approved by HR (D61).
      {
        to: paths.adminHolidayCalendar,
        label: lr.navCalendar,
        icon: 'calendar',
        requires: ['attendance.manage', 'hr.config'],
        page: 'attendance.view',
        module: 'attendance',
      },
      { to: paths.adminLeave, label: ht.navLeave, icon: 'calendar', requires: ['leave.approve', 'leave.adjust'], page: 'attendance.view', module: 'leave' },
      // Those who prepare or approve payroll see the menu item; salary viewers may open the page.
      { to: paths.adminPayroll, label: ht.navPayrollRuns, icon: 'payments', requires: ['payroll.run', 'payroll.approve'], page: 'salary.view', module: 'payroll' },
    ],
  },
  // Job openings at the branches, their candidates and interviews, offers and joining (docs/HIRING.md; D66).
  {
    id: 'hiring',
    label: hg.group,
    icon: 'people',
    module: 'hiring',
    items: [
      { to: paths.adminHiring, label: hg.navOpenings, icon: 'badge', requires: 'hiring.view' },
      { to: paths.adminHiringWebsite, label: hg.navWebsite, icon: 'mail', requires: 'hiring.manage' },
    ],
  },
  {
    id: 'organization',
    label: t.groupOrganization,
    icon: 'building',
    items: [
      { to: paths.adminOrgs, label: t.navOrganizations, icon: 'building', requires: 'superAdmin' },
      // Everyone may look a branch or department up; the menu shows them to those who run them.
      { to: paths.adminBranches, label: t.navBranches, icon: 'store', requires: ['branches.manage', 'staff.view'], page: 'branches.view' },
      { to: paths.adminDepartments, label: t.navDepartments, icon: 'tree', requires: ['departments.manage', 'staff.view'], page: 'branches.view' },
      { to: paths.adminStaff, label: t.navStaff, icon: 'key', requires: 'staff.view' },
      // The devices staff check in with: the branch's kiosks, set up from any computer (docs/HRMS.md §8; D140); and its
      // scanner phones and USB scanners (docs/DEVICES.md; D141). Each tab is in its own module.
      {
        to: paths.adminDevices,
        label: dv.nav,
        icon: 'laptop',
        requires: ['kiosks.manage', 'devices.manage'],
        anyOf: [
          { to: paths.adminDevices, requires: 'kiosks.manage', module: 'kiosk' },
          { to: paths.adminDevices, requires: 'devices.manage', module: 'scanners' },
        ],
      },
      // Bringing records in from an old system: owners with every branch (docs/IMPORT.md).
      { to: paths.adminImport, label: im.nav, icon: 'upload', requires: 'records.import', module: 'imports' },
      { to: paths.adminWebsiteAdmins, label: st.navWebsiteAdmins, icon: 'people', requires: 'website.manage', module: 'website' },
      // One branch's month beside the month before, printable (docs/INSIGHTS.md).
      { to: paths.adminBranchReport, label: rt.navReport, icon: 'print', requires: 'reports.view', module: 'insights' },
      // A branch's week: its figures, the meeting's agenda and minutes, and action points until done (docs/REVIEWS.md).
      { to: paths.adminReviews, label: rv.nav, icon: 'calendar', requires: 'reviews.manage', module: 'reviews' },
      // Incidents at the branches: those who record or handle them; anyone given one to handle opens it from its notice
      // (the page is open to all staff, AdminApp.tsx; docs/INCIDENTS.md).
      { to: paths.adminIncidents, label: inc.nav, icon: 'alert', requires: ['incidents.record', 'incidents.view', 'incidents.manage', 'incidents.restricted'], module: 'incidents' },
      // The branch's passwords: everyone on staff, who sees only those shared with them (docs/VAULT.md).
      { to: paths.adminVault, label: vt.nav, icon: 'key', requires: null, module: 'vault' },
      // Head office's print-ready files for the branches (docs/PRINT_KIT.md).
      { to: paths.adminPrintKit, label: pk.nav, icon: 'print', requires: ['printkit.use', 'printkit.manage'], module: 'printkit' },
      { to: paths.adminAudit, label: t.navAudit, icon: 'history', requires: 'audit.view' },
    ],
  },
  // Master control (as in LITMUS): what each role allows, the organization's rules, every other setting, and (Super
  // Admins) the email sender, the versions, the speed figures and leftover files.
  {
    id: 'settings',
    label: ct.group,
    icon: 'tune',
    items: [
      // Every settings area, searchable (control/settingsIndex.ts): for anyone who may change one of them.
      { to: paths.adminSettings, label: ct.navHub, icon: 'search', requires: SETTINGS_REQUIRES, anyOf: SETTINGS_PAGES },
      { to: paths.adminBranding, label: ct.navBranding, icon: 'palette', requires: 'config.manage' },
      { to: paths.adminRoles, label: ct.navRoles, icon: 'key', requires: 'roles.manage' },
      { to: paths.adminLibraryRules, label: ct.navRules, icon: 'book', requires: 'config.manage' },
      // Owners see the switches; only a Super Admin changes them (the page and functions/src/organization/modules.ts).
      { to: paths.adminModules, label: ct.navModules, icon: 'tune', requires: 'config.manage' },
      // Every notification and the channels it goes out on (in the app, WhatsApp, email), per organization and branch.
      { to: paths.adminNotifications, label: et.navNotifications, icon: 'bell', requires: 'config.manage' },
      { to: paths.adminTargets, label: rt.navTargets, icon: 'insights', requires: 'targets.manage', module: 'insights' },
      { to: paths.adminHrSettings, label: ht.navJobSettings, icon: 'badge', requires: 'hr.config', module: 'people' },
      { to: paths.adminSettingsSchedule, label: ht.navScheduleSettings, icon: 'clock', requires: 'hr.config', module: 'attendance' },
      { to: paths.adminSettingsLeave, label: ht.navLeaveTypes, icon: 'calendar', requires: 'hr.config', module: 'leave' },
      { to: paths.adminSettingsLeavePolicies, label: lr.navPolicies, icon: 'calendar', requires: 'hr.config', module: 'leave' },
      { to: paths.adminSettingsLines, label: rz.navLineSettings, icon: 'tree', requires: 'hr.config', module: 'people' },
      { to: paths.adminSettingsDocuments, label: ht.navDocumentTypes, icon: 'folder', requires: 'hr.config', module: 'hrDocuments' },
      { to: paths.adminSettingsLetters, label: ht.navLetterTemplates, icon: 'folder', requires: 'hr.config', module: 'hrDocuments' },
      { to: paths.adminSettingsPayroll, label: ht.navPayrollSettings, icon: 'payments', requires: 'salary.edit', module: 'payroll' },
      { to: paths.adminSettingsWhatsApp, label: wt.nav, icon: 'chat', requires: 'messaging.manage', module: 'whatsapp' },
      { to: paths.adminSettingsDelivery, label: dt.navSettings, icon: 'parcel', requires: 'delivery.configure', module: 'deliveries' },
      { to: paths.adminSettingsMemberLetters, label: ml.navTemplates, icon: 'folder', requires: 'memberLetters.manage', module: 'memberLetters' },
      { to: paths.adminSettingsEnquiries, label: eq.navSettings, icon: 'chat', requires: 'config.manage', module: 'enquiries' },
      { to: paths.adminSettingsExpenses, label: ex.navSettings, icon: 'payments', requires: 'config.manage', module: 'expenses' },
      { to: paths.adminSettingsCash, label: cb.navSettings, icon: 'wallet', requires: 'config.manage', module: 'cashbook' },
      { to: paths.adminSettingsPurchasing, label: pu.navSettings, icon: 'parcel', requires: 'config.manage', module: 'purchasing' },
      { to: paths.adminSettingsInvoices, label: iv.navSettings, icon: 'payments', requires: 'invoices.configure', module: 'invoices' },
      { to: paths.adminWebsiteConnections, label: st.navConnections, icon: 'tune', requires: 'website.manage', module: 'website' },
      // Which build runs here and what changed in each release (admin/changelog.ts).
      // The one sender of every organization's email and its ZeptoMail key (docs/EMAIL.md).
      { to: paths.adminEmail, label: et.navEmail, icon: 'mail', requires: 'superAdmin' },
      // The Facebook page whose lead ads come in as enquiries, and its sealed keys (docs/ENQUIRIES.md §7).
      // The platform's one Google Maps key for address search, fees by distance and route order (docs/DELIVERY.md §8).
      { to: paths.adminMaps, label: mp.nav, icon: 'parcel', requires: 'superAdmin' },
      { to: paths.adminFacebookLeads, label: eq.navFacebook, icon: 'chat', requires: 'superAdmin', module: 'enquiries' },
      { to: paths.adminVersions, label: ct.navVersions, icon: 'versions', requires: 'superAdmin' },
      // How long each action takes on the live site and how much it reads (core/perf.ts).
      { to: paths.adminSpeed, label: ct.navSpeed, icon: 'speed', requires: 'superAdmin' },
      // Stored files no record owns any more (functions/src/platform/leftovers.ts).
      { to: paths.adminLeftoverFiles, label: ct.navLeftovers, icon: 'folder', requires: 'superAdmin' },
    ],
  },
  // Every staff member's own job: their profile, attendance, leave, payslips and documents.
  {
    id: 'me',
    label: t.groupMyEmployment,
    icon: 'home',
    items: [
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
    ],
  },
  // How each part of the console works, for everyone on staff: the guides, and their slide decks with each person's
  // progress (docs/HELP.md).
  {
    id: 'help',
    label: hp.group,
    icon: 'help',
    items: [
      { to: paths.adminHelp, label: hp.navHelp, icon: 'help', requires: null },
      { to: paths.adminTraining, label: hp.navTraining, icon: 'training', requires: null, module: 'training' },
    ],
  },
];

/** The items of a menu, each with its module (its group's, if it names none). */
const itemsOf = (entries: NavEntry[]) => entries.flatMap((e) => (isGroup(e) ? e.items.map((i) => (e.module && !i.module ? { ...i, module: e.module } : i)) : [e]));

/** Every page in the menu, for guards and titles. */
export const NAV: NavItem[] = itemsOf(MENU);

/** A module's state where the person works (Workspace `moduleState`). */
export type ModuleStateOf = (key: ModuleKey) => ModuleState;
/** Before the switches are known, and wherever none apply: everything On (the server still refuses what is off). */
export const ALL_ON: ModuleStateOf = () => 'ON';

export const allowed = (claims: StoriesClaims, orgId: string | null, requires: Requirement) =>
  requires === null ? true : requires === 'superAdmin' ? claims.sa : (Array.isArray(requires) ? requires : [requires]).some((p) => can(claims, p, orgId));

/**
 * The menu for the current user: items they may use, groups with none left removed (UI convenience only). A page
 * whose module is Off where they work is left out; one that is Coming soon stays, marked `soon`, so people see it
 * is on its way.
 */
export function visibleMenu(claims: StoriesClaims, orgId: string | null, stateOf: ModuleStateOf = ALL_ON, person: MenuPerson = NOBODY): NavEntry[] {
  if (!isStaff(claims)) return [];
  const shown = (i: NavItem, group?: NavGroup): NavItem[] => {
    if (!allowed(claims, orgId, i.requires)) return [];
    if (i.interviewers && !(orgId && person.interviewsIn?.includes(orgId))) return [];
    if (i.anyOf && !i.anyOf.some((p) => allowed(claims, orgId, p.requires) && (p.module ? stateOf(p.module) === 'ON' : pageOn(p.to, stateOf)))) return [];
    const module = i.module ?? group?.module;
    const state = module ? stateOf(module) : 'ON';
    return state === 'OFF' ? [] : state === 'COMING_SOON' ? [{ ...i, module, soon: true }] : [i];
  };
  return MENU.flatMap((e): NavEntry[] => {
    if (!isGroup(e)) return shown(e);
    const items = e.items.flatMap((i) => shown(i, e));
    return items.length ? [{ ...e, items }] : [];
  });
}

/** The pages a user can open from the menu, flattened (not those Coming soon): Quick find and the Dashboard. */
export const visibleNav = (claims: StoriesClaims, orgId: string | null, stateOf: ModuleStateOf = ALL_ON, person: MenuPerson = NOBODY) =>
  itemsOf(visibleMenu(claims, orgId, stateOf, person)).filter((i) => !i.soon);

/** The menu item a location belongs to (longest matching path), for guards and titles. */
export function navItemFor(pathname: string): NavItem | undefined {
  return NAV.filter((i) => pathname === i.to || (!i.home && pathname.startsWith(`${i.to}/`))).sort((a, b) => b.to.length - a.to.length)[0];
}

/** Whether the page a link opens is usable where the person works: its module (if any) is On. */
export function pageOn(to: string, stateOf: ModuleStateOf): boolean {
  // A link may carry a query (a tab, a filter): the page is the part before it.
  const module = navItemFor(to.split(/[?#]/)[0])?.module;
  return !module || stateOf(module) === 'ON';
}

/** The group holding a location, so it can start open. */
export const groupFor = (entries: NavEntry[], pathname: string) => entries.find((e) => isGroup(e) && e.items.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`))) as NavGroup | undefined;
