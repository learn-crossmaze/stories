import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'master-control',
  title: 'Master Control and the organisation',
  summary:
    "Every setting on one page, Master Control: the organisation's details, the parts of StoryMaze in use (modules), branding, roles, library rules, the lists staff choose from and the settings that may differ by branch. Master data holds the lists other pages pick from. Also the organisation's branches and who has access.",
  where: 'Settings → Master Control; Settings → Master data; Organisation → Branches, Users, Roles, Organisations',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER'],
  routes: [
    paths.adminSettings,
    paths.adminSettingsOrganisation,
    paths.adminSettingsSecurity,
    paths.adminSettingsApps,
    paths.adminSettingsGstRates,
    paths.adminShelves,
    paths.adminCatalogueLists,
    paths.adminBranding,
    paths.adminRoles,
    paths.adminLibraryRules,
    paths.adminModules,
    paths.adminVersions,
    paths.adminMaps,
    paths.adminBranches,
    paths.adminDepartments,
    paths.adminStaff,
    paths.adminOrgs,
  ],
  tasks: [
    {
      title: 'Find any setting',
      steps: [
        'Open Settings → Master Control. Its sections are listed down the left, in groups: General, Members, Library, Staff, Staff time and pay, Operations, Finance, Emails and messages, APIs and integrations, Access and security.',
        'Type what you want to change in "Find a setting" (for example: GST, signed in, incident, logo, leave): the list keeps the sections that hold it, and the settings found are marked in the section.',
        'A section marked with an arrow has its own page (Branches, Subscription plans, Shelves and the other lists of Master data): it opens that page.',
      ],
    },
    {
      title: 'Change a setting and save',
      steps: [
        "Choose the section on the left. Each setting shows where its value comes from: Standard (StoryMaze's own), Organisation, or This branch.",
        'Change what you need. A bar at the bottom counts the changes not saved yet: press "Save N changes", or "Discard changes".',
        '"Use standard setting" (or, for a branch, "Use organisation value") drops the value set there.',
        'If someone else saved the same section meanwhile, nothing is overwritten: your changes stay on screen; press "Show their changes", then save again.',
      ],
    },
    {
      title: 'Settings for one branch',
      steps: [
        'At the top, under "Settings for", choose a branch instead of the whole organisation. The list keeps the sections a branch can keep values of its own in.',
        'A value the branch sets is marked "This branch"; the others follow the organisation.',
        'Library rules, Delivery, Shifts and holidays, Notifications and Branch targets then show only that branch\'s own values; the organisation\'s are changed with "Whole organisation" chosen.',
        'A section that is the same at every branch says so at the top: what you change there is for the whole organisation.',
      ],
    },
    {
      title: "The organisation's details",
      steps: [
        'Master Control → Organisation: the registered name, head office address, phone and email, PAN and TAN.',
        'PAN and TAN are checked as you save: ten characters, like AAAPL1234C and BLRS12345C.',
      ],
    },
    {
      title: 'Lists staff choose from',
      steps: [
        'Master Control → Incident types, Enquiry lists (where people heard of the library, why an enquiry was lost) and GST rates.',
        'Untick a choice to stop offering it: records that already have it keep it. Add your own with "Add a choice".',
        'A standard choice, or one already saved, cannot be taken out, only switched off; at least one stays on.',
        'GST rates are written in per cent (18 or 0.25). An order line or stock item with a rate taken off the list keeps it.',
      ],
    },
    {
      title: 'How long staff stay signed in',
      steps: [
        'Master Control → Signing in: how many days "Keep me signed in" lasts (up to 30; 0 ends every session as one not kept), and the most hours a session not kept lasts (up to 12).',
        'The console uses them the next time it checks, within a few minutes.',
      ],
    },
    {
      title: 'Links to other tools in the menu',
      steps: [
        'Master Control → External apps: add a name and an address starting with https:// for each tool staff use (mail, drive, accounts), up to 12.',
        'They show under "Other tools" at the end of the menu and open in a new tab. Choose a branch under "Settings for" to give it its own list.',
      ],
    },
    {
      title: 'Master data',
      steps: [
        'Settings → Master data holds the lists other pages pick from, one tab each: Subscription plans, Job titles & checklists, Departments, Shelves, Catalogue lists and Member discounts.',
        'Shelves are the branch you are working at: add a shelf, retire one, or print a label for each to scan on Shelve books.',
        'Catalogue lists are the authors, publishers and categories books are filed under, shared by every branch: add, rename or retire one (head office).',
      ],
    },
    {
      title: 'Switch modules on or off',
      steps: [
        'Open Master Control → Modules. Each part of StoryMaze is On, Upcoming (only Super Admins see it), Coming soon (shown greyed out) or Off (hidden).',
        'Under "Switches for", choose the whole organisation or one branch. A branch follows the organisation unless set differently.',
        'Change the states and press "Save switches". Everyone sees the change within a minute; nothing recorded is lost.',
        'Only a Super Admin changes the switches; Branch Owners see them here.',
        "The Website belongs to head office: it is switched on or off once, on head office's list, for everyone.",
      ],
    },
    {
      title: 'Try a module before staff have it (Super Admin)',
      steps: [
        'Set the module to Upcoming. For staff it is still off: it is not in their menu.',
        'In your own menu it shows with "Upcoming" under its name. Open it: a note at the top says staff cannot open it yet.',
        'Use it as staff will. What you save is real and stays when the module is switched on.',
        'Its daily jobs and reminders do not run yet, what it does by itself in other parts (emails, the cash book) waits, and the member app does not show it.',
        'When it is ready, set it to On. Coming soon and Off stay closed to everyone, you included.',
      ],
    },
    {
      title: 'Set up Google Maps (Super Admin)',
      steps: [
        'In Google Cloud, enable Places API (New), Geocoding API and Routes API, and create an API key restricted to those three. Set a daily quota and a budget alert.',
        'Open Settings → Master Control → Google Maps, paste the key, tick "Use Google Maps" and save. The key is kept sealed: the page only shows that one is saved.',
        'Under "Try the key", type an address and press "Try it": it says whether the key works or which API is still to be enabled.',
        'Then switch on Delivery maps under Modules for the branches that should use it. Without Maps, deliveries carry on as before.',
      ],
    },
    {
      title: 'Set the branding',
      steps: [
        'Open Master Control → Branding (Branch Owners with all branches).',
        'Upload the logo (PNG or JPEG, at most 500 KB), choose the brand colour and a short name.',
        "Save. They show in the console's menu and buttons, the member area, library ID cards, and payslips and letters.",
        'Under Tax registration, enter the name registered for the PAN and TAN, the PAN and the TAN, and press "Save tax registration". Purchase orders show the PAN, and TDS files under the TAN.',
      ],
    },
    {
      title: 'Settings that differ by branch',
      steps: [
        'Some settings can be kept per branch: the reservation hold, deposit approvals and the refund limit (Library rules), shift timings, leave types, when leave approvals warn that many are away, and professional tax.',
        'Open the setting and go to "Branch by branch" (or a shift\'s "At branches"). Each value says where it comes from: the organisation or this branch.',
        'Set the branch\'s own value, or press "Use organisation setting" to follow the organisation again.',
      ],
    },
    {
      title: 'Roles',
      steps: [
        'Organisation → Roles lists the standard roles (Branch Owner, Librarian, HR Admin and the others) and your own roles, each with what it gives module by module: None, View, Full or Custom. Modules where it gives something sensitive (money leaving, pay, private staff details, access and settings) are marked "Sensitive".',
        'Press "New role" to make one of your own from the permissions you hold, for your branches, or "Copy" on a standard role to start from it.',
        'A role of your own that gives anything sensitive always asks its people for the sign-in code sent to their email, and you can tick "Ask for the sign-in code" for any other role of your own. Which standard roles ask for it is fixed: see the Sign-in code column.',
        'A role you no longer use can be switched off (More → Switch off, with a reason): the people who hold it keep it on their record but it gives them nothing, and nobody can be given it, until you switch it on again. A role nobody holds can be deleted.',
      ],
    },
    {
      title: 'Users and access',
      steps: [
        'Organisation → Users lists everyone who can sign in: their mobile, roles and branches, and the employee record their sign-in is linked to.',
        'Press "Edit access" to change their roles and branches, and say why: every change to someone\'s access asks for a reason, kept in the audit log.',
        'Under More: "Deactivate" stops them signing in here and keeps their roles, so "Reactivate" gives back the same roles and branches.',
        'Under More: "Link to an employee" joins a sign-in to its employee record. "Unlink employee" undoes a link made to the wrong person: deactivate their access first.',
      ],
    },
    {
      title: "Check everyone's access",
      steps: [
        'First set what each job title should give: Master data → Job titles & checklists, "Default access" on the job title (roles, and whether at their own branch or all branches). Nothing changes by itself.',
        'Organisation → Users → "Check access" lists people whose access differs from their job title\'s, people who have left but can still sign in, and sign-ins with no employee record.',
        'Press "Fix" on a line and give a reason: it deactivates a leaver, or sets or adds their job title\'s access, with the same checks as doing it by hand.',
      ],
    },
    {
      title: 'Invite someone by email',
      steps: [
        'Organisation → Users: press "Invite by email", enter their name and email address, and choose their roles and branches.',
        'They get an email with a link that works once, for 7 days. They open it, sign in with that address (Google, or a sign-in link StoryMaze emails them) and accept: their roles are given at once.',
        'Invitations are listed under the staff (yours to see for the branches you look after): "Send again" sends a new link (the old one stops working) and "Cancel" stops it.',
        'An invitation works only while whoever sent it can still give those roles at those branches. If their own roles were taken away or narrowed, the link says so: invite the person again.',
        'Invitations need email to be set up (a Super Admin, Settings → Master Control → Email) and the Email module on. Without them StoryMaze says so; you can still give roles to someone who has signed in once.',
        'A Super Admin invites a new franchise owner from Organisations → "Invite a franchise owner": their organisation is made when they accept, with them as its owner and their record in People.',
      ],
    },
    {
      title: 'Branches',
      steps: [
        'Organisation → Branches lists each branch with its address and a Map link. "Edit" changes its name, state, address, contact, opening hours, weekly offs and Google Maps link (copied from Google Maps: Share). The code is fixed once made, and the state decides the professional tax its staff pay.',
        'Under More, each branch also sets its numbering (copies, members, shelves) and its online payments.',
        'Settings → Master data → Departments lists the departments people are placed in.',
      ],
    },
    {
      title: 'Archive a branch',
      steps: [
        'Organisation → Branches: open "More" on the branch and press "Archive".',
        "If the branch still has open work (plans, books on loan, deposits, copies, deliveries, transfers, staff, unpaid payment links, cancelled links the gateway hasn't closed yet, refunds waiting for approval or refunds still on their way), StoryMaze lists each with its count. Each line opens the page where it is dealt with.",
        'Finish it or move it to another branch, then press "Check again". Only when nothing is left can you give a reason and archive the branch.',
        'An archived branch stays in history and reports but can no longer be edited or used. "Restore", with a reason, opens it again.',
      ],
    },
    {
      title: 'Start a new organisation from another',
      steps: [
        'Super Admins: Organisation → Organisations lists every organisation with when it was made.',
        'Press "New organisation", give its name and type, and under "Copy settings from" choose an organisation to start from.',
        'Its settings are copied: library rules, notifications, attendance and leave settings, modules and the like. Never its branches, people, members, books or money, nor its keys and connections, which are set again for the new one.',
      ],
    },
    {
      title: 'Refunds that need a second person',
      steps: [
        'Open Master Control → Library rules and find "Refunds that need a second person".',
        "Enter the amount in rupees above which a refund must be approved by someone else, or leave it empty for no limit. It counts all the refunds on one payment together, so a large refund can't be split into small ones.",
        "A branch may keep its own limit, or follow the organisation's.",
      ],
    },
  ],
  flows: [
    flow(
      'Which value a branch uses',
      start('A setting is needed at a branch', WHO.stories),
      ask('Does the branch keep its own value?', { label: 'No', text: 'The organisation\'s value is used ("Comes from: organisation"), or the standard one if none is set' }),
      step('The branch\'s own value is used ("Comes from: this branch")', WHO.stories),
      end('"Use organisation setting" makes it follow the organisation again'),
    ),
  ],
  tips: [
    'Every save is checked on the server and written to the audit log; it takes effect at once.',
    'Keys for payments, WhatsApp and couriers are never shown again once saved: a page only says one is set.',
    "Head-office staff (no branch) always use the organisation's values.",
    'Versions (Super Admins) shows which version runs and what changed in each release.',
    'Notifications and Email, Speed and Leftover files have guides of their own.',
  ],
};
