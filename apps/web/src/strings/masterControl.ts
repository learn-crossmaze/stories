// Master Control (as LITMUS's): one page for every setting, its sections in groups down the left, a box to find a
// setting, the scope chosen at the top (the whole organisation or one branch), where each value comes from, and one
// Save bar per section (admin/control/MasterControl.tsx; docs/CONFIGURATION.md, "Master Control"; D95). Also Master
// data, the lists the other pages pick from, and the menu's links to other tools.
/** A rate in basis points as people write it (1800 → 18%). */
const percent = (bp: number) => `${bp / 100}%`;

export const mcx = {
  title: 'Master Control',
  lede: 'Every setting in one place. Choose a section on the left, or find a setting by its name.',
  pageTitle: (section: string) => `${section} · Master Control`,
  /** The left-hand list of sections, for screen readers. */
  sectionsLabel: 'Master Control sections',
  find: 'Find a setting',
  findHint: 'For example: GST, signed in, incident, logo, leave.',
  noMatch: (q: string) => `No setting matches “${q}”.`,
  ownPage: 'own page',
  ownPageHint: 'These settings have their own page: this opens it.',
  settingsFor: 'Settings for',
  wholeOrg: 'Whole organisation',
  branchOnlyNote: 'With a branch chosen, only the settings a branch can keep of its own are listed.',
  nothing: 'You have no settings to change in this organisation.',
  /** Above a panel while a branch is chosen at the top. */
  panelAtBranch: (branch: string) => `Showing the settings for ${branch}, and only its own.`,
  panelOrgOnly: (section: string, branch: string) => `${section} is the same at every branch: what you change here is for the whole organisation, not only ${branch}.`,
  toWholeOrg: 'Show the whole organisation’s settings',

  // ---- groups of sections (LITMUS's, for a library)
  groups: {
    general: 'General',
    members: 'Members',
    library: 'Library',
    staff: 'Staff',
    staffTime: 'Staff time and pay',
    operations: 'Operations',
    finance: 'Finance',
    messages: 'Emails and messages',
    apis: 'APIs and integrations',
    access: 'Access and security',
    platform: 'Platform',
  },

  // ---- a section's cards and rows
  orgCard: 'Whole organisation',
  branchCard: (branch: string) => `For ${branch}`,
  orgNote: 'Set for the whole organisation',
  fromOrg: 'Organisation',
  fromBranch: 'This branch',
  fromStandard: 'Standard',
  /** The source badge's meaning, for screen readers. */
  fromLabel: (source: string) => `Comes from: ${source}`,
  useStandard: 'Use standard setting',
  useOrg: 'Use organisation value',
  changedMark: 'Changed, not saved yet',
  unsaved: (n: number) => (n === 1 ? '1 unsaved change' : `${n} unsaved changes`),
  discard: 'Discard changes',
  save: (n: number) => (n === 1 ? 'Save 1 change' : `Save ${n} changes`),
  saving: 'Saving…',
  saved: 'Saved. Everyone sees the new settings the next time a page opens.',
  changedMeanwhile: 'Someone else saved this section while you were changing it. Your changes are still here: look at theirs, then save again.',
  reload: 'Show their changes',
  noBranchValues: 'None of this section’s settings can differ by branch.',
  onOff: { on: 'On', off: 'Off' },

  // ---- lists of choices
  choiceOn: (name: string) => `Offer “${name}”`,
  choiceStandard: 'Standard',
  choiceAdded: 'Added',
  choiceName: (n: number) => `Name of choice ${n}`,
  choiceRemove: (name: string) => `Take out “${name}”`,
  choiceAdd: 'Add a choice',
  choiceNew: 'New choice',
  choiceRules: 'Switch off a choice to stop offering it: records that have it keep it. Choices you add can be taken out until they are saved.',

  // ---- menu links
  appName: (n: number) => `Name of link ${n}`,
  appUrl: (n: number) => `Address of link ${n}`,
  appRemove: (name: string) => `Remove ${name || 'this link'}`,
  appAdd: 'Add a link',
  appUrlHint: 'The full address, starting with https://',
  appsMenu: 'Other tools',
  appOpens: '(opens in a new tab)',

  // ---- GST rates
  rate: (n: number) => `Rate ${n}`,
  rateRemove: (n: number, rate: string) => (rate.trim() ? `Remove ${rate.trim()}%` : `Remove rate ${n}`),
  percent,
  rateAdd: 'Add a rate',
  rateHint: 'In per cent, up to two decimals (for example 18 or 0.25).',

  // ---- Days of the week (Sunday first, as stored: 0 is Sunday)
  weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as readonly string[],

  // ---- each section of Master Control's own settings: its name, what it is for, and each field (label, help)
  sections: {
    organisation: {
      title: 'Organisation',
      summary: 'The organisation’s registered name, head office address and contact, PAN and TAN, for letters, invoices and returns.',
      fields: {
        legalName: ['Registered name', 'As on the PAN card and the GST registration.'],
        addressLine1: ['Head office address', 'Building and street.'],
        addressLine2: ['Address, second line', 'Area or landmark.'],
        city: ['City', ''],
        state: ['State', ''],
        pincode: ['PIN code', 'Six digits.'],
        phone: ['Head office phone', ''],
        email: ['Head office email', ''],
        pan: ['PAN', 'Ten characters, like AAAPL1234C.'],
        tan: ['TAN', 'For deducting tax at source: ten characters, like BLRS12345C.'],
      },
    },
    security: {
      title: 'Signing in',
      summary: 'How long staff stay signed in to the console.',
      fields: {
        keepSignedInDays: ['“Keep me signed in” lasts (days)', 'Up to 30. 0: every session ends as one not kept. Ticked at sign-in on staff’s own devices.'],
        notKeptHours: ['A session not kept lasts at most (hours)', 'Up to 12. For shared counter computers; it also ends when the browser closes.'],
      },
    },
    externalApps: {
      title: 'External apps',
      summary: 'Links to the other tools staff use (mail, drive, accounts), shown under Other tools in the menu. A branch can have its own.',
      fields: {
        links: ['Links in the menu', 'Up to 12. They open in a new tab.'],
      },
    },
    incidents: {
      title: 'Incident types',
      summary: 'The types staff choose from when they record an incident.',
      fields: {
        kinds: ['Incident types', ''],
      },
    },
    enquiryLists: {
      title: 'Enquiry lists',
      summary: 'Where people heard of the library, and why an enquiry was lost.',
      fields: {
        sources: ['Heard of us from', ''],
        lostReasons: ['Reasons an enquiry is lost', ''],
      },
    },
    staff: {
      title: 'Staff details',
      summary:
        'Which ID, bank and pay details are collected from staff, the documents a joiner uploads, how long a joining link works and the kinds of deduction at exit. A branch can ask for its own documents.',
      fields: {
        idDetails: [
          'ID, bank and pay details',
          'Needed: a joining link can’t be sent back without it, Complete my profile and the forms mark it as needed, and the profile shows it as missing. Optional: asked for, not needed. Not asked: left off forms and the profile, unless one is on file already. These decide alone for these details (the self-onboarding list no longer does).',
        ],
        joiningDocuments: ['Joining documents', 'What a joining link asks the joiner to upload. The photo becomes their profile picture.'],
        joiningLinkDays: ['A joining link works for (days)', 'From 1 to 30. It also stops once the form is sent.'],
        exitDeductionKinds: ['Kinds of deduction at exit', 'Taken from the final pay, with a reason, on the record of someone leaving.'],
      },
    },
    printKit: {
      title: 'Print & brand kit categories',
      summary: 'What the print & brand kit’s items are filed under (bookmarks, shelf signs, posters…). Head office’s list files its own kit.',
      fields: {
        categories: ['Categories', 'Items filed under one switched off keep it.'],
      },
    },
    gstRates: {
      title: 'GST rates',
      summary: 'The GST rates offered on purchase order lines and stock items.',
      fields: {
        rates: ['GST rates', 'Lines and items that already have a rate taken off the list keep it.'],
      },
    },
    facility: {
      title: 'Facility',
      summary:
        'Facility tasks: their categories, when a new one is due by its priority, the days a branch is open, when a late task goes to head office, and how long the person who raised a task has to attest it. A branch can have its own days.',
      fields: {
        categories: ['Categories', 'What a task is about. Tasks filed under one switched off keep it.'],
        dueDaysUrgent: ['An urgent task is due in (days)', 'Open days from the day it is made a task, when no due date is given. 0: the same day.'],
        dueDaysHigh: ['A high priority task is due in (days)', ''],
        dueDaysMedium: ['A normal priority task is due in (days)', ''],
        dueDaysLow: ['A low priority task is due in (days)', ''],
        openDays: ['Days the branch is open', 'Due dates count only these days.'],
        escalateAfterDays: ['Tell head office when a task is this many days late', 'Those who run facility work for every branch are told once. 0: never.'],
        attestDays: [
          'Days to attest a done task',
          'After this, the task is closed as not attested and counted against its branch. 0: never closed for it. A change counts for tasks marked done after it.',
        ],
      },
    },
  },

  // ---- the Staff section's words (2026-12-24)
  levelWords: { REQUIRED: 'Needed', OPTIONAL: 'Optional', OFF: 'Not asked' } as Record<'REQUIRED' | 'OPTIONAL' | 'OFF', string>,
  idDetailWords: { aadhaar: 'Aadhaar number', pan: 'PAN', bank: 'Bank account for salary', uan: 'UAN (provident fund)', esiNumber: 'ESI number' } as Record<string, string>,
  joiningDocumentWords: {
    photo: 'Photo',
    aadhaar: 'Aadhaar card',
    'pan-card': 'PAN card',
    'address-proof': 'Address proof',
    'bank-proof': 'Bank proof (cancelled cheque or passbook)',
    education: 'Education certificate',
  } as Record<string, string>,
  exitDeductionWords: {
    NOTICE_SHORTFALL: 'Notice not served',
    SALARY_ADVANCE: 'Salary advance not repaid',
    ASSET_NOT_RETURNED: 'Asset not returned',
    OTHER: 'Other',
  } as Record<string, string>,
  notYours: 'You can’t change this section. Ask someone who manages these settings.',

  // ---- Master data: the lists other pages choose from (a page of tabs)
  shelvesTitle: 'Shelves',
  shelvesIntro: 'Where copies are kept at this branch: shelves, displays, desks and back rooms. Print a label for each to scan on Shelve books.',
  shelfArchive: (code: string) => `Retire ${code}`,
  shelfArchiveAsk: (code: string) => `Retire shelf ${code}? Copies on it stay there until they are shelved again; it can’t be chosen for new ones.`,
  shelfKind: 'Kind',
  shelfLabel: 'Label',
  shelfCode: 'Code',
  shelfStatus: 'Status',
  shelfActions: 'Actions',
  inventoryShelvesMoved: 'Shelves are kept under Master data.',
  listsTitle: 'Catalogue lists',
  listsIntro: 'The authors, publishers and categories books are filed under, shared by every branch.',
  listKinds: { authors: 'Authors', publishers: 'Publishers', categories: 'Categories' },
  listAdd: (kind: string) => `Add to ${kind.toLowerCase()}`,
  listRename: (name: string) => `Rename ${name}`,
  listArchive: (name: string) => `Retire ${name}`,
  listArchiveAsk: (name: string) => `Retire “${name}”? Books that have it keep it; it can’t be chosen for new ones.`,
  listNone: 'Nothing here yet.',
  listRetire: 'Retire',
};
