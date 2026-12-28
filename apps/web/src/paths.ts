export const paths = {
  signIn: '/sign-in',
  setup: '/setup',
  home: '/',
  explore: '/explore',
  myBooks: '/my-books',
  membership: '/membership',
  profile: '/profile',
  // The member area's event photos and shop (docs/ALBUMS.md, docs/SHOP.md).
  photos: '/photos',
  photoAlbum: (id: string) => `/photos/${id}`,
  shop: '/shop',
  // Staff console views: Admin (setup, back office), Operations (daily running), Staff (self-service).
  admin: '/admin',
  ops: '/ops',
  staff: '/me',
  opsAttendance: '/ops/attendance',
  opsLeave: '/ops/leave',
  opsOffers: '/ops/offer-letters',
  adminOrgs: '/admin/organizations',
  adminBranches: '/admin/branches',
  adminDepartments: '/admin/departments',
  // 2026-12-22: "Staff access" is Users (LITMUS's name); the old address opens it (`MOVED` below).
  adminStaff: '/admin/users',
  // Bringing members, plans, deposits and loans in from an old system (docs/IMPORT.md).
  adminImport: '/admin/import',
  // Accepting an invitation by email (docs/RBAC.md §4.3): opened before the person has any role, so outside the console.
  invite: '/invite',
  adminAudit: '/admin/audit',
  adminDesk: '/ops/desk',
  /** The desk with a member already chosen (their home branch must be the one the desk is working at). */
  adminDeskFor: (memberId: string) => `/ops/desk?member=${encodeURIComponent(memberId)}`,
  adminBooks: '/ops/books',
  adminBooksBulk: '/ops/books/bulk',
  adminBook: (id: string) => `/ops/books/${id}`,
  adminInventory: '/ops/inventory',
  adminCopy: (id: string) => `/ops/inventory/${id}`,
  adminLabels: '/ops/labels',
  adminShelve: '/ops/inventory/shelve',
  adminReservations: '/ops/reservations',
  adminTransfers: '/ops/transfers',
  opsDeliveries: '/ops/deliveries',
  adminMembers: '/ops/members',
  // Overviews and the monthly report (docs/INSIGHTS.md).
  adminMembersOverview: '/ops/members-overview',
  adminLendingOverview: '/ops/lending-overview',
  adminCatalogueOverview: '/ops/catalogue-overview',
  adminBranchReport: '/admin/branch-report',
  adminTargets: '/admin/settings/targets',
  adminMember: (id: string) => `/ops/members/${id}`,
  // Birthdays and records missing details, members' and staff's (docs/LIBRARY.md §Members).
  adminBirthdays: '/ops/birthdays',
  adminMissingDetails: '/ops/missing-details',
  adminPlans: '/ops/plans',
  adminDeposits: '/ops/deposits',
  adminPayments: '/ops/payments',
  // Feedback forms, their results and the printable QR posters (docs/FEEDBACK.md).
  adminFeedback: '/ops/feedback',
  adminFeedbackForm: (id: string) => `/ops/feedback/${id}`,
  adminPosters: '/ops/posters',
  // Event photo albums (docs/ALBUMS.md), branch stock (docs/STOCK.md; notices link here with `?branch=`) and the
  // members' shop orders (docs/SHOP.md).
  adminAlbums: '/ops/albums',
  adminAlbum: (id: string) => `/ops/albums/${id}`,
  adminStock: '/ops/stock',
  adminShop: '/ops/shop',
  // Enquiries from people who may join, and how they turn out (docs/ENQUIRIES.md); `?view=DUE` opens the follow-ups due.
  adminEnquiries: '/ops/enquiries',
  adminEnquiry: (id: string) => `/ops/enquiries/${id}`,
  adminEnquiriesOverview: '/ops/enquiries-overview',
  // Cash at branch and the cash reports (docs/CASHBOOK.md): `?tab=handovers`, `?day=YYYY-MM-DD` and `?branch=` open a
  // tab, a day or a branch (functions/src/core/notify.ts LINKS.cash). The addresses from when it was called the cash
  // book still open them, with what they asked (AdminApp.tsx).
  adminCash: '/ops/cash-at-branch',
  adminCashReports: '/ops/cash-at-branch/reports',
  adminCashOld: '/ops/cash',
  adminCashReportsOld: '/ops/cash-reports',
  // Staff petty cash (docs/STAFF_CASH.md): cash held by a person who works across branches; `?tab=` opens a tab and
  // `?branch=` a branch (functions/src/core/notify.ts LINKS.staffCash).
  adminStaffCash: '/ops/staff-cash',
  // Finance → Purchases & payments (docs/EXPENSES.md §4): one page with tabs (`?tab=orders|bills|payments|vendors|
  // settings`), a vendor (`?vendor=`), a bills view (`?show=DUE`) and a branch (`?branch=`, the bills-due reminder).
  adminFinance: '/ops/finance',
  // Finance → TDS (docs/TDS.md): tabs (`?tab=deducted|challans|returns|limits|settings`); the deposit reminder opens
  // the deducted tab (functions/src/core/notify.ts LINKS.tds).
  adminTds: '/ops/tds',
  // A bill without a purchase order has its own page (notices link to it). The list addresses before Purchases &
  // payments (expenses, bills due, purchase orders, vendors, vendor bills) open its tabs (AdminApp.tsx).
  adminExpenses: '/ops/expenses',
  adminExpense: (id: string) => `/ops/expenses/${id}`,
  adminBillsDue: '/ops/bills-due',
  adminExpenseReports: '/ops/expense-reports',
  // Purchasing (docs/PURCHASING.md); notices link to an order (functions/src/core/notify.ts LINKS.purchaseOrders).
  adminPurchaseOrders: '/ops/purchase-orders',
  adminPurchaseOrder: (id: string) => `/ops/purchase-orders/${id}`,
  adminVendors: '/ops/vendors',
  // Partner tie-ups (docs/PARTNERS.md) and the register of member letters and certificates (docs/MEMBER_LETTERS.md).
  adminPartners: '/ops/partners',
  adminPartner: (id: string) => `/ops/partners/${id}`,
  adminMemberLetters: '/ops/member-letters',
  adminVendorBills: '/ops/vendor-bills',
  adminPurchasingReports: '/ops/purchasing-reports',
  // Branch upkeep (docs/BRANCH_OPS.md; D67): problems to fix, scheduled checklists and the asset register;
  // functions/src/core/notify.ts LINKS link here (an upkeep task, the checklists, an asset).
  // 2026-12-24: Facility is one page of tabs (docs/FACILITY.md, D162); the old addresses open its tabs (`MOVED` below,
  // and `/ops/upkeep/:id` and `?tab=` of the checklists in admin/upkeep/moved.tsx).
  opsFacility: '/ops/facility',
  opsUpkeepTask: (id: string) => `/ops/facility/tasks/${id}`,
  opsFacilityReports: '/ops/facility/reports',
  opsChecklists: '/ops/facility/checklists',
  opsFacilityCompliance: '/ops/facility/compliance',
  opsChecklistSetup: '/ops/facility/checklist-setup',
  opsHandymen: '/ops/facility/handymen',
  opsReportProblem: '/ops/report-problem',
  opsUpkeepOld: '/ops/upkeep',
  opsUpkeepTaskOld: (id: string) => `/ops/upkeep/${id}`,
  opsChecklistsOld: '/ops/checklists',
  opsChecklistRun: (id: string) => `/ops/checklists/runs/${id}`,
  opsAssets: '/ops/assets',
  opsAsset: (id: string) => `/ops/assets/${id}`,
  opsAssetReport: '/ops/asset-report',
  // GST tax invoices and credit notes, and member discounts (docs/INVOICES.md); notices link to the approvals
  // (functions/src/core/notify.ts LINKS.discountApprovals).
  adminInvoices: '/ops/invoices',
  adminDiscounts: '/ops/discounts',
  adminDiscountApprovals: '/ops/discount-approvals',
  // The incident register (docs/INCIDENTS.md; notices link to an incident, functions/src/core/notify.ts LINKS.incidents),
  // Passwords (docs/VAULT.md) and head office's print and brand kit (docs/PRINT_KIT.md; LINKS.printKit).
  adminIncidents: '/ops/incidents',
  adminIncident: (id: string) => `/ops/incidents/${id}`,
  // 2026-12-24: the password vault is "Passwords" (D161); the old address opens it (`MOVED` below).
  adminVault: '/ops/passwords',
  // 2026-12-24: "Print & brand kit" (a gallery, D160); the old address opens it (`MOVED` below).
  adminPrintKit: '/ops/brand-kit',
  // Weekly branch reviews (docs/REVIEWS.md); functions/src/reviews/model.ts links notices here.
  adminReviews: '/admin/reviews',
  adminAppearance: '/me/appearance',
  adminPeople: '/admin/people',
  adminIdCards: '/admin/id-cards',
  adminPeopleOverview: '/admin/people-overview',
  adminPeopleReview: '/admin/people-review',
  adminMe: '/me',
  adminMyOnboarding: '/me/complete-profile',
  adminEmployee: (id: string) => `/admin/people/${id}`,
  adminHrSettings: '/admin/settings/jobs',
  adminSettingsSchedule: '/admin/settings/schedule',
  adminSettingsLeave: '/admin/settings/leave',
  // Leave policies per job title (docs/HRMS.md §9; D60).
  adminSettingsLeavePolicies: '/admin/settings/leave-policies',
  adminSettingsDocuments: '/admin/settings/documents',
  adminSettingsLetters: '/admin/settings/letters',
  adminSettingsPayroll: '/admin/settings/payroll',
  adminSettingsWhatsApp: '/admin/settings/whatsapp',
  adminSettingsDelivery: '/admin/settings/delivery',
  adminSettingsEnquiries: '/admin/settings/enquiries',
  adminSettingsExpenses: '/admin/settings/expenses',
  adminSettingsCash: '/admin/settings/cash',
  adminSettingsBankAccounts: '/admin/settings/bank-accounts',
  adminSettingsTds: '/admin/settings/tds',
  adminSettingsPurchasing: '/admin/settings/purchasing',
  adminSettingsInvoices: '/admin/settings/gst-invoices',
  adminFacebookLeads: '/admin/settings/facebook-leads',
  adminSettings: '/admin/settings',
  adminBranding: '/admin/settings/branding',
  // 2026-12-22: Roles is in the Organisation menu, beside Users (D96); the old address opens it (`MOVED` below).
  adminRoles: '/admin/roles',
  adminLibraryRules: '/admin/settings/library',
  adminModules: '/admin/settings/modules',
  adminNotifications: '/admin/settings/notifications',
  adminEmail: '/admin/settings/email',
  adminMaps: '/admin/settings/maps',
  adminSettingsMemberLetters: '/admin/settings/member-letters',
  adminVersions: '/admin/settings/versions',
  adminSpeed: '/admin/settings/speed',
  adminLeftoverFiles: '/admin/settings/leftover-files',
  // Master Control's own sections (D95).
  adminSettingsOrganisation: '/admin/settings/organisation',
  adminSettingsSecurity: '/admin/settings/signing-in',
  adminSettingsApps: '/admin/settings/external-apps',
  adminSettingsIncidents: '/admin/settings/incidents',
  adminSettingsEnquiryLists: '/admin/settings/enquiry-lists',
  adminSettingsPrintKit: '/admin/settings/print-kit',
  adminSettingsGstRates: '/admin/settings/gst-rates',
  adminSettingsStaff: '/admin/settings/staff',
  adminSettingsFacility: '/admin/settings/facility',
  // Master data: the lists other pages pick from (D95).
  adminShelves: '/ops/shelves',
  adminCatalogueLists: '/ops/catalogue-lists',
  adminDocuments: '/admin/documents',
  adminOffers: '/admin/offer-letters',
  adminAttendance: '/admin/attendance',
  // A branch's year: holidays, extra working days and half days (docs/HRMS.md §8; D61).
  adminHolidayCalendar: '/admin/holiday-calendar',
  // Organisation → Devices: a branch's check-in kiosks (docs/HRMS.md §8; D140), and the kiosk page itself, which has
  // no one signed in. `/admin/kiosks`, where the kiosks were until 2026-12-22, opens Devices.
  adminDevices: '/admin/devices',
  /** The Scan screen of a paired scanner phone (docs/DEVICES.md §4). */
  adminScan: '/admin/scan',
  adminKiosks: '/admin/kiosks',
  kiosk: '/kiosk',
  /** A scanner phone's pairing link: kept on the phone until someone signs in, then on to the Scan screen. */
  scanPair: '/scan-pair',
  adminMyAttendance: '/me/attendance',
  // Reporting lines and resignations (docs/HRMS.md §15–16; D64, D65); functions/src/core/notify.ts LINKS link here.
  adminOrgChart: '/admin/org-chart',
  adminResignations: '/admin/resignations',
  adminMyResignation: '/me/resignation',
  adminSettingsLines: '/admin/settings/reporting-lines',
  // Hiring (docs/HIRING.md; D66).
  adminHiring: '/admin/hiring',
  adminOpening: (id: string) => `/admin/hiring/openings/${id}`,
  adminApplication: (id: string) => `/admin/hiring/applications/${id}`,
  adminHiringWebsite: '/admin/hiring/website',
  adminMyInterviews: '/me/interviews',
  // Policy circulars (docs/BRANCH_OPS.md §3); notices link to the person's own (LINKS.myCirculars).
  adminCirculars: '/admin/circulars',
  adminCircular: (id: string) => `/admin/circulars/${id}`,
  adminMyCirculars: '/me/circulars',
  adminMyAssets: '/me/assets',
  adminLeave: '/admin/leave',
  adminMyLeave: '/me/leave',
  adminPayroll: '/admin/payroll',
  adminMyPayslips: '/me/payslips',
  adminMyDeliveries: '/me/deliveries',
  // Help guides and the Training hub's slide decks (docs/HELP.md).
  adminHelp: '/admin/help',
  adminHelpGuide: (key: string) => `/admin/help?guide=${encodeURIComponent(key)}`,
  adminTraining: '/admin/training',
  adminTrainingDeck: (key: string) => `/admin/training?deck=${encodeURIComponent(key)}`,
  // The Website view (/website, like crossmaze.in/admin): what storymaze.in shows.
  web: '/website',
  adminWebsite: '/website',
  adminWebsiteSettings: '/website/site',
  adminWebsiteSections: '/website/sections',
  adminWebsiteBranches: '/website/branches',
  adminWebsiteBranch: (orgId: string, branchId: string) => `/website/branches/${orgId}/${branchId}`,
  adminWebsitePromotions: '/website/offers',
  adminWebsitePromotion: (id: string) => `/website/offers/${id}`,
  adminWebsiteJobs: '/website/jobs',
  adminWebsiteJob: (id: string) => `/website/jobs/${id}`,
  adminWebsiteBlog: '/website/blog',
  adminWebsitePost: (id: string) => `/website/blog/${id}`,
  adminWebsiteCards: '/website/greetings',
  adminWebsiteTestimonials: '/website/testimonials',
  adminWebsiteTestimonial: (id: string) => `/website/testimonials/${id}`,
  adminWebsiteSubmissions: '/website/submissions',
  adminWebsiteSubmission: (id: string) => `/website/submissions/${id}`,
  adminWebsiteCalls: '/website/calls',
  adminWebsiteConnections: '/website/connections',
  adminWebsiteAdmins: '/website/admins',
} as const;

/**
 * Pages that moved: their old address opens the new one (admin/AdminApp.tsx), so bookmarks and links in old emails
 * still work.
 */
export const MOVED: Record<string, string> = {
  '/admin/staff': paths.adminStaff,
  '/admin/settings/roles': paths.adminRoles,
  '/ops/print-kit': paths.adminPrintKit,
  '/ops/vault': paths.adminVault,
};

/**
 * Pure redirect rule, kept separate so it can be unit tested. `staffHome` is
 * where a staff member lands after signing in (null for members).
 */
export function authRedirect(signedIn: boolean, location: string, staffHome: string | null = null): string | null {
  const onSignIn = location === paths.signIn;
  if (!signedIn) return onSignIn ? null : paths.signIn;
  if (onSignIn) return staffHome ?? paths.home;
  return null;
}

/** A `next` value is followed only when it is a path on this site (not "//elsewhere" or a full URL). */
const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') && next !== paths.signIn ? next : null);

/**
 * The member area's rule: like {@link authRedirect}, but a signed-out visitor keeps where they were going
 * (`/sign-in?next=/membership`), and lands there after signing in. Sign-up links from the website pass through
 * `create=1`.
 */
export function memberRedirect(signedIn: boolean, pathname: string, search = ''): string | null {
  const params = new URLSearchParams(search);
  if (pathname === paths.signIn) return signedIn ? (safeNext(params.get('next')) ?? paths.home) : null;
  if (signedIn) return null;
  const target = `${pathname}${search}`;
  return pathname === paths.home && !search ? paths.signIn : `${paths.signIn}?next=${encodeURIComponent(target)}`;
}
