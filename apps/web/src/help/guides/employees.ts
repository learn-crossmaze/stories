import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'employees',
  title: 'Employees',
  summary:
    'Everyone who works for the organisation, from the day they are added to the day they leave: their records, onboarding and exit checklists, their staff ID cards, and the access they have to StoryMaze.',
  where: 'Staff → Employees (People, ID cards, Overview, Review data); Settings → Master Control → Staff details; Settings → Master data → Job titles & checklists',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminPeople, paths.adminIdCards, paths.adminPeopleOverview, paths.adminPeopleReview, paths.adminSettingsStaff, paths.adminHrSettings],
  module: 'people',
  tasks: [
    {
      title: 'Find someone in the list',
      steps: [
        '"Show" picks who is listed: Joining, Working (the usual), Leaving, Left or Everyone, each with how many there are.',
        'Narrow it by job title, type and department, and by branch if you see more than one. The address of the page keeps your choice, so you can bookmark it or send it.',
        'Search finds anyone by name, employee ID or email, whatever the filters say, including people who have left.',
        'The list shows 50 people at a time; press "Load more" for the next. "Export" saves the list as filtered, as a CSV or Excel file.',
        '"Next step" on each row opens the profile, or goes straight to the next step for that person: start onboarding, mark as joined, start offboarding, or their ID card.',
      ],
    },
    {
      title: 'Add an employee',
      steps: [
        'Open Employees and press "Add employee". This is the only way people are added.',
        'Role: branch, job title, department, manager, type of employment and joining date. For contract staff (security, housekeeping, delivery) also the agency they come from. A remark here shows on the list.',
        'Personal details: name, email and phone; HR also gives gender, date of birth and current address here. Anyone else adds the person, and HR fills those in on the profile.',
        "Timings: their shift and weekly days off. If you leave them, the branch's own timings apply.",
        'If their email belongs to a StoryMaze account, the last step "Give StoryMaze access" picks their roles and branches. "Skip for now" leaves it for the Access tab.',
        'Adding several people? "Add and add another" keeps the placement for the next one.',
      ],
    },
    {
      title: 'Send a new joiner a joining link',
      steps: [
        'Open the person\'s profile, tab "Identity, bank & pay", and press "Send joining link". Choose email, WhatsApp, both, or neither to copy the link and send it yourself.',
        'The joiner opens it on the website without signing in, fills in their personal details, emergency contact, ID and bank details, and uploads their photo and documents. Master Control → Staff details says which are asked for and which are needed.',
        'The link works for seven days (a setting), to the end of its last day, and only until the form is sent. "Copy link" copies it again; "Stop link" stops it at once; sending a new link stops the one before.',
        'Joining links are for HR, who see personal details and change staff records. What the joiner uploaded is deleted once the link closes, also when it runs out.',
        'Photos taken on a phone are made smaller on the joining page before they are sent.',
        "The People list shows each link's state: Link sent, Link opened, Details to check, Details accepted, Link expired.",
      ],
    },
    {
      title: 'Check what a joiner sent',
      steps: [
        "You are told when a form comes back. On the profile's joining link card you see their details, their ID numbers by the last four characters, and each file to open.",
        '"Accept onto the record" puts the details on their record (a field they left empty keeps what the record has), makes the photo their profile picture, and files each document waiting for verification on the Documents tab.',
        '"Send back" with a note when something is wrong: nothing goes onto the record and what they sent is deleted. Send a new link for them to fill in again.',
        'Accepting bank details needs the right to see bank details too.',
        'For someone who is leaving or has left, the form can only be sent back: their record stays as it is.',
      ],
    },
    {
      title: 'Onboard someone',
      steps: [
        'Open the person\'s profile, tab "Onboarding & exit", and press "Start onboarding". Their onboarding checklist opens.',
        'Tick each item as it is done. New staff fill in their own details under "Complete my profile".',
        'When every required item is ticked and the joining date is set, press "Mark as joined".',
      ],
    },
    {
      title: 'Someone leaves',
      steps: [
        '"Record resignation" with the last working day and the reason. "Withdraw resignation" undoes it.',
        '"Start offboarding" opens the exit checklist (use it for terminations too).',
        'Tick every required item, then "Complete offboarding". All their roles in the organisation are removed at once.',
        '"Rehire" starts onboarding again later; the history is kept.',
      ],
    },
    {
      title: 'Take a deduction from final pay',
      steps: [
        'For someone serving notice or leaving: open their profile, tab "Onboarding & exit", card "Deduction at exit".',
        'Choose what it is for (notice not served, a salary advance, an asset not returned, or a kind your organisation added in Master Control → Staff details), the amount in whole rupees and the reason shown with it.',
        'It is taken in the payroll of the month they leave, as one more deduction with its name, once. A payroll of that month not yet submitted needs preparing again.',
        'If their last day moves to another month, the deduction moves with it (both months need preparing again). It can’t move into a payroll already waiting for approval or approved.',
        'Only people who see and edit pay see and change it. "Remove deduction" takes it away.',
      ],
    },
    {
      title: 'Correct shared or made-up emails and mobiles',
      steps: [
        "Open Employees → Review data (HR with every branch). Every branch's staff are in one table.",
        'Rows are marked where the same email or mobile is on two people, or where it looks made up (test@…, none@…, 9999999999).',
        '"Edit" on a row changes the work email and mobile in place; it is saved as Edit details would save it, in their history and the audit log.',
        'The email someone signs in with is changed in Users, not here.',
      ],
    },
    {
      title: 'Give or change access',
      steps: [
        'Open the person\'s profile, tab "Access". "Give access" sets their roles and branches and links their StoryMaze account in one step.',
        "Every change to someone's access asks for a reason, kept in the audit log.",
        'Organisation → Users reviews everyone who can sign in: "Edit access" changes their roles; under More, "Deactivate" and "Reactivate".',
        "Roles of your organisation's own are made in Organisation → Roles.",
      ],
    },
    {
      title: "See someone's profile",
      steps: [
        'The top of the profile shows their photo, status, job title, age, time with us, branch and joining date.',
        '"Profile" has About, Employment and Home, their own and emergency contact (tap a number to call), the assets they hold and their work timings.',
        '"Documents & photos" has their documents and profile picture.',
        '"Identity, bank & pay": PAN, Aadhaar, UAN and ESI number are hidden until you press "Show the values". Each time is recorded in the audit log.',
      ],
    },
    {
      title: 'Issue staff ID cards',
      steps: [
        "Open Employees → ID cards and choose the branch. The tiles say how many people work there, how many have a card, how many don't, and how many have no photo.",
        'Press "Issue cards to N without one", or "Issue card" on one person. Each card gets its own number, and its QR code works at the kiosk at once.',
        'To print: filter or search ID cards down to the people you want, then press "Print on A4 sheets" (ten a page, with lines to cut along) or "Print on a card printer" (one card a page, the size of the card). Everyone shown is printed; anyone without a card is given one first.',
        'For a few people picked by hand on A4: on People tick them, then "Bulk actions" → "ID cards (PDF)".',
        'For one person you can also open their profile → "More" → "Staff ID card".',
      ],
    },
    {
      title: 'Replace or cancel a card',
      steps: [
        'Lost, damaged or the details changed? On ID cards open the person\'s menu and press "Replace card" with the reason. They get a new number; the old card stops working at once, at the kiosk and on scanner phones.',
        'Not wanted any more? "Cancel card" with the reason. It stops working at once.',
        'People who have left but still hold a working card are listed at the top of ID cards: press "Cancel card" on each.',
        '"Card history" lists every card the person has had, why, and who issued or ended it.',
      ],
    },
    {
      title: 'Delete an employee added by mistake (Super Admins)',
      steps: [
        'Only for someone added by mistake: no payslip published, nobody reports to them and they have no roles here. Anyone else is kept; offboard them instead.',
        'On the person\'s profile open "More" and press "Delete". StoryMaze first lists what would be deleted, or why the record is kept.',
        'Type the employee number shown to confirm, then "Delete for good". It cannot be undone; the audit log keeps a note of it.',
      ],
    },
  ],
  flows: [
    flow(
      "An employee's life in StoryMaze",
      start('Add employee', WHO.hr),
      step('Start onboarding: the checklist opens', WHO.hr),
      step('Tick the items; the new person completes their profile', WHO.employee),
      ask('Every required item ticked and a joining date set?', { label: 'No', text: 'Finish the checklist first', to: 'n3' }),
      step('Mark as joined', WHO.hr),
      step('Give access: roles and branches', WHO.managers),
      ask('Leaving?', { label: 'No', text: 'They keep working; changes go into History' }, { yes: 'Yes' }),
      step('Record resignation or Start offboarding', WHO.hr),
      step('Complete offboarding: all roles removed', WHO.hr),
      end('Offboarded (Rehire is possible later)'),
    ),
  ],
  tips: [
    'Nobody can change their own status.',
    'The bank account number and identity numbers are masked; showing them is recorded in the audit log.',
    'When editing personal details, leave an identity number blank to keep the one on file.',
    'Master Control → Staff details decides which of Aadhaar, PAN, bank account, UAN and ESI are asked for and needed, on every form and on Complete my profile.',
    'ID cards are issued by HR, the branch owner and the senior librarian.',
    'Branch managers add and look after people at their own branches; HR and head office everywhere.',
    'Job titles and the onboarding and offboarding checklists are set in Settings → Master data → Job titles & checklists.',
    'The Overview shows head counts, where people are (each stage opens the list), headcount by job title, joiners and leavers of the last 12 months, joining links, and what is waiting for HR. "Count past months" counts the months before StoryMaze kept them, once.',
    "The org chart shows each person's photo, or their initials.",
  ],
};
