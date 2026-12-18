import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'master-control',
  title: 'Master control and the organization',
  summary:
    'Every setting in one place: the parts of Stories in use (modules), branding, roles, library rules and the settings that may differ by branch. Also the organization\'s branches, departments and who has access.',
  where: 'Master control; Organization → Branches, Departments, Staff access, Organizations',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER'],
  routes: [
    paths.adminSettings,
    paths.adminBranding,
    paths.adminRoles,
    paths.adminLibraryRules,
    paths.adminModules,
    paths.adminVersions,
    paths.adminBranches,
    paths.adminDepartments,
    paths.adminStaff,
    paths.adminOrgs,
  ],
  tasks: [
    {
      title: 'Find any setting',
      steps: [
        'Open Master control → All settings. It lists every settings area you may change.',
        'Type what you want to change in "Search settings" (for example: logo, reserved book, professional tax, opening hours).',
        'Press "Open" on the result to go to its page.',
      ],
    },
    {
      title: 'Switch modules on or off',
      steps: [
        'Open Master control → Modules. Each part of Stories is On, Coming soon (shown greyed out) or Off (hidden).',
        'Under "Switches for", choose the whole organization or one branch. A branch follows the organization unless set differently.',
        'Change the states and press "Save switches". Everyone sees the change within a minute; nothing recorded is lost.',
        'Only a Super Admin changes the switches; Branch Owners see them here.',
        'The Website belongs to head office: it is switched on or off once, on head office\'s list, for everyone.',
      ],
    },
    {
      title: 'Set the branding',
      steps: [
        'Open Master control → Branding (Branch Owners with all branches).',
        'Upload the logo (PNG or JPEG, at most 500 KB), choose the brand colour and a short name.',
        'Save. They show in the console\'s menu and buttons, the member area, library ID cards, and payslips and letters.',
      ],
    },
    {
      title: 'Settings that differ by branch',
      steps: [
        'Some settings can be kept per branch: the reservation hold and deposit approvals (Library rules), shift timings, leave types and professional tax.',
        'Open the setting and go to "Branch by branch" (or a shift\'s "At branches"). Each value says where it comes from: the organisation or this branch.',
        'Set the branch\'s own value, or press "Use organisation setting" to follow the organization again.',
      ],
    },
    {
      title: 'Roles and access',
      steps: [
        'Ready-made roles (Branch Owner, Librarian, HR Admin and the others) are given on an employee\'s Access tab.',
        'Master control → Roles: press "New role" to make one of your own from the permissions you hold, for your branches.',
        'Organization → Staff access lists everyone who can sign in, with their roles and branches: "Manage" opens their Access tab, "Revoke" removes it.',
      ],
    },
    {
      title: 'Branches and departments',
      steps: [
        'Organization → Branches: name, code (fixed once made), state, address, contact, opening hours and weekly offs. The state decides the professional tax its staff pay.',
        'Each branch also sets its numbering (copies, members, shelves) and its online payments.',
        'Organization → Departments lists the departments people are placed in.',
      ],
    },
  ],
  flows: [
    flow(
      'Which value a branch uses',
      start('A setting is needed at a branch', WHO.stories),
      ask('Does the branch keep its own value?', { label: 'No', text: 'The organization\'s value is used ("Comes from: organisation"), or the standard one if none is set' }),
      step('The branch\'s own value is used ("Comes from: this branch")', WHO.stories),
      end('"Use organisation setting" makes it follow the organization again'),
    ),
  ],
  tips: [
    'Every save is checked on the server and written to the audit log; it takes effect at once.',
    'Keys for payments, WhatsApp and couriers are never shown again once saved: a page only says one is set.',
    'Head-office staff (no branch) always use the organization\'s values.',
    'Versions (Super Admins) shows which version runs and what changed in each release.',
    'Notifications and Email, Speed and Leftover files have guides of their own.',
  ],
};
