import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'members',
  title: 'Members',
  summary: 'Register members, find them, and look after their membership: their plan, the books they hold, their deposit, their reservations and their status.',
  where: 'Members & enquiries → Members',
  roles: [...COUNTER, 'FINANCE_ADMIN'],
  routes: [paths.adminMembers],
  tasks: [
    {
      title: 'Register a new member',
      steps: [
        'Open Members and press "Register member".',
        'Enter the full name and date of birth. Adults need a mobile number; it must not belong to another member.',
        'For anyone under 18, search for and choose their parent or guardian under Guardian. Register the guardian first if they are not a member yet.',
        'Where Partner tie-ups is on, type the code of their school, company or society under "Partner code", or leave it empty.',
        "Save. The member's page opens with the plan chooser ready, so you can sell their first plan straight away.",
      ],
    },
    {
      title: 'Find a member',
      steps: [
        'Type a name, member code or mobile number in the search box. Every word you type narrows the list.',
        'Use the chips to see members with an active plan, a renewal due within 15 days, an ended plan, or never subscribed.',
        "Open a row to see the member's page: Overview, History and (with access to the audit log) Audit trail.",
      ],
    },
    {
      title: 'Look after a membership',
      steps: [
        'On the member\'s page, open "More": "Suspend" pauses a membership and "Reactivate" makes it active again.',
        '"Close membership" (also under More) needs every book returned and the deposit refunded first.',
        'Under Current books, "Declare lost" closes the loan of a lost book and proposes a deduction from the deposit for someone else to approve.',
        '"Propose adjustment" proposes a deduction or credit on the deposit; "Start settlement" and "Refund deposit" settle it when the member leaves.',
        '"More" → "Library ID card" shows the member\'s card with its QR code, to print or download.',
        "Something in More that can't be used yet stays listed, greyed out, with the reason under it.",
      ],
    },
    {
      title: 'Print ID cards for many members',
      steps: [
        'On Members, tick the members you want (the box at the top ticks every row shown), then open "Bulk actions" and press "ID cards (PDF)".',
        'Or, with nothing ticked, narrow the list with the search and chips and press "ID cards for everyone listed".',
        'StoryMaze saves one PDF of A4 pages, ten cards to a page with lines to cut along. Only active members get a card; up to 100 cards in one file.',
      ],
    },
    {
      title: 'Write a note on a member',
      steps: [
        'On the member\'s page, scroll to Notes at the foot of the Overview and press "Add a note".',
        'Write what the next person at the counter should know (a promise made, a call, a preference), then "Save note". Your name and the time are added.',
        'Made a slip? "Change" or "Remove" on your own note works for 15 minutes after you wrote it.',
        'After that, or to put right someone else\'s note, press "Add a correction" on it. The correction shows which note it corrects; the note itself stays.',
      ],
    },
    {
      title: 'Delete a member added by mistake (Super Admins)',
      steps: [
        'Only for a member nothing has happened to yet: no payment, deposit, plan, loan, reservation, delivery or exchange. Anyone else is kept; close their membership instead.',
        'On the member\'s page open "More" and press "Delete". StoryMaze first lists what would be deleted, or why the record is kept.',
        'Type the member number shown to confirm, then "Delete for good". It cannot be undone; the audit log keeps a note of it.',
      ],
    },
  ],
  flows: [
    flow(
      'A new member joins',
      start('Someone wants to join', WHO.member),
      ask('Under 18?', { label: 'No', text: 'Register them with their own mobile number', to: 'reg' }, { yes: 'Yes: the guardian must be a member' }),
      step('Register or find the guardian first', WHO.counter),
      step('Register member', WHO.counter, 'reg'),
      step('Choose a plan and take the payment (or save it unpaid)', WHO.counter),
      step('The member is told on WhatsApp and can borrow', WHO.stories),
      end('Member active'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to list every member with their branch. To register a member, choose their branch first.',
    'A member borrows, exchanges and reserves at their home branch only.',
    "Mobile numbers are unique within the organisation: two members can't share one. Children without a number get messages through their guardian.",
    'A deposit adjustment always needs a second person to approve it (Deposit approvals), unless Library rules let small ones through.',
    '"More" → "Issue / return" on a member\'s page opens the desk with that member chosen, at their home branch.',
    'Export the list you see (Excel or CSV) with "Export members".',
    'Notes show newest first. Everyone who can see the member reads them, and the audit log keeps every note, change and removal.',
  ],
};
