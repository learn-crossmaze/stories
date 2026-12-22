// The staff console's menu, as LITMUS's: its groups, and the modules whose views are tabs inside one page (D93).
// The pages' own names (the tabs) stay with their areas' strings.

export const mn = {
  // ---- groups, in LITMUS's order
  groupMembers: 'Members & enquiries',
  groupStaff: 'Staff',
  groupCirculation: 'Circulation',
  groupCollection: 'Collection',
  groupOperations: 'Operations',
  groupFinance: 'Finance',
  groupAnalytics: 'Analytics',
  groupOrganisation: 'Organisation',
  groupSettings: 'Settings',

  // ---- modules with tabs (each tab is a page of its own)
  enquiries: 'Enquiries',
  members: 'Members',
  feedback: 'Feedback',
  website: 'Website',
  employees: 'Employees',
  attendance: 'Attendance',
  hiring: 'Hiring',
  catalogue: 'Catalogue',
  inventory: 'Inventory',
  facility: 'Facility',
  assets: 'Assets',
  membershipPayments: 'Membership payments',
  purchases: 'Purchases & payments',
  cash: 'Cash at branch',
  discounts: 'Member discounts',
  overviews: 'Overviews',
  branches: 'Branches',
  masterControl: 'Master control',
  staffSettings: 'Staff settings',
  memberSettings: 'Member settings',
  financeSettings: 'Finance settings',
  notifications: 'Notifications',
  platform: 'Platform',
  myEmployment: 'My employment',

  // ---- the tabs of a module's page
  /** What the row of tabs chooses between, for screen readers: "Purchases & payments: views". */
  tabsLabel: (module: string) => `${module}: views`,
  /** The browser tab's name on a module's page: the tab shown, then the module ("Vendor bills · Purchases & payments"). */
  pageTitle: (tab: string, module: string) => `${tab} · ${module}`,
};
