import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'deliveries',
  title: 'Home deliveries',
  summary:
    'Take books to members\' homes and bring them back: by your own delivery staff, by another courier, or by a courier app. A visit can deliver, pick up, or exchange books.',
  where: 'Circulation → Deliveries; My employment → My deliveries; Master control → Delivery',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON'],
  routes: [paths.opsDeliveries, paths.adminMyDeliveries, paths.adminSettingsDelivery],
  module: 'deliveries',
  tasks: [
    {
      title: 'Book a visit',
      steps: [
        'Open Deliveries and press "New delivery". Members whose plan includes home delivery can also book from their account.',
        'Find the member and choose Delivery, Pickup or Exchange, the date (today to 14 days ahead) and a time slot.',
        'Tick the ready reservations to bring and the borrowed books to collect. Add a note such as "any two adventure books".',
        'Check the address (it starts from the member\'s last one) and save. Nothing moves until the visit is dispatched.',
      ],
    },
    {
      title: 'Dispatch a visit',
      steps: [
        'On "To dispatch", press "Dispatch" on the visit. The ready reservations are filled in; scan any other books going out.',
        'Choose the way: Own staff (pick the rider), Other courier (its name, reference and tracking link) or Porter ("Get fare" shows the quote).',
        'Tick "Waive the delivery fee for this visit" if it is free this time, then dispatch. The books are issued to the member and they are told who is coming.',
        'To send several visits with one rider, tick them on "To dispatch", choose the rider and press "Send N with …".',
      ],
    },
    {
      title: 'Report a visit (delivery staff)',
      steps: [
        'Open My deliveries on your phone. Each visit shows the address, the books and the fee due.',
        'Press "Report", then "Delivered": who received it, the books you collected and whether you took the fee.',
        'If you could not deliver, choose "Couldn\'t deliver" and give the reason.',
        'Bring the books back to the branch. Where the branch keeps a cash book, a fee taken in cash shows as "Cash with" you on the visit until you hand the cash in at the counter.',
      ],
    },
    {
      title: 'Receive books back',
      steps: [
        'Visits with books coming back wait under "Coming back".',
        'Press "Receive books" on the visit. The books are returned as at the desk and go to Inspection.',
        'When one rider has several bags, "Receive all N bags" lists each bag ticked; untick a bag that is not back yet.',
        'A fee not taken at the door can be taken at the counter with "Record fee".',
        'Cash fees a rider brings back are taken in on the Cash book’s Day tab, under "Delivery fees with riders".',
      ],
    },
  ],
  flows: [
    flow(
      'A home delivery',
      start('Visit booked (at the branch or by the member)', WHO.anyone),
      step('Dispatch: scan the books and choose who goes', WHO.counter),
      step('The visit', WHO.rider),
      ask('Delivered?', { label: 'No', text: 'Report "Couldn\'t deliver" with the reason; the books come back', to: 'back' }),
      step('Report Delivered, with the books collected and the fee', WHO.rider),
      ask('Books to bring back?', { label: 'No', text: 'The visit is done', to: 'done' }),
      step('Receive books at the branch: they go to Inspection', WHO.counter, 'back'),
      end('Visit complete', 'done'),
    ),
  ],
  tips: [
    'A member can have only one open visit at a time.',
    'The fee is set per branch in Master control → Delivery; it can be waived when dispatching or later.',
    'A member\'s plan must include home delivery for them to book it themselves; staff may book for anyone.',
    'Cancelling a visit that is already out brings its books back to be received, and waives any fee due.',
    'Branch settings (PIN codes, time slots, map location, couriers and their keys) are in Master control → Delivery.',
  ],
};
