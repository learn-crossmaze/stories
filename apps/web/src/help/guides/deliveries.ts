import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'deliveries',
  title: 'Home deliveries',
  summary: "Take books to members' homes and bring them back: by your own delivery staff, by another courier, or by a courier app. A visit can deliver, pick up, or exchange books.",
  where: 'Circulation → Deliveries; My employment → My deliveries; Settings → Master Control → Delivery (and Maps, for a Super Admin)',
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
        "Check the address (it starts from the member's last one) and save. Nothing moves until the visit is dispatched.",
        'Where Google Maps is on, type the address in "Find the address" and choose it from the list: the lines and the map pin are filled in and the location counts as checked. Check the house or flat number.',
        "Where the branch charges by distance, the fee is worked out from the road distance when you save; the visit shows how it was set. Only a place Google Maps confirms for the address counts: a map pin it can't match to the address typed is kept for the rider, but the flat fee applies.",
      ],
    },
    {
      title: 'Dispatch a visit',
      steps: [
        'On "To dispatch", press "Dispatch" on the visit. The ready reservations are filled in; scan any other books going out.',
        'Choose the way: Own staff (pick the rider), Other courier (its name, reference and tracking link) or Porter ("Get fare" shows the quote).',
        'Tick "Waive the delivery fee for this visit" if it is free this time, then dispatch. The books are issued to the member and they are told who is coming.',
        'Where the shop is on, a visit can carry the member\'s paid shop orders: the board and the dispatch window list them ("Pack these shop orders in the bag too"). Put them in the bag with the books.',
        'To send several visits with one rider, tick them on "To dispatch", choose the rider and press "Send N with …".',
      ],
    },
    {
      title: 'Report a visit (delivery staff)',
      steps: [
        'Open My deliveries on your phone. Each visit shows the address, the books and the fee due.',
        'Press "Report", then "Delivered": who received it, the books you collected and whether you took the fee.',
        'A visit with shop orders lists them under "Shop orders handed over", ticked. Untick any the member didn\'t get (not in the bag, or refused): only the ticked ones count as handed over; the others go back to the branch\'s Shop orders.',
        'Where the branch asks for a handover code, ask the member for the 4-digit code in their app, type it and press "Check code" before choosing Delivered. After 5 wrong codes it locks: call the branch.',
        'If you could not deliver, choose "Couldn\'t deliver" and give the reason.',
        'Bring the books back to the branch. Where the branch keeps Cash at branch, a fee taken in cash shows as "Cash with" you on the visit until you hand the cash in at the counter.',
      ],
    },
    {
      title: 'Put your run in route order (delivery staff)',
      steps: [
        'With two or more visits out, press "Put in route order" on My deliveries.',
        'Where Google Maps is on, the visits are put in the order of the shortest road route from the branch; otherwise nearest next first, by straight-line distance. Visits without a map pin come last.',
        'Each visit then shows its stop number.',
      ],
    },
    {
      title: 'Confirm a handover without the code (managers)',
      steps: [
        'If the member cannot give the code, or wrong codes locked it, check with the member (a call) that they have the books.',
        'On the Deliveries board press "Confirm handover" on the visit and give the reason. The rider can then report it delivered.',
      ],
    },
    {
      title: 'Set up Google Maps (Super Admins)',
      steps: [
        'In Google Cloud, enable Places API (New), Geocoding API and Routes API, create an API key restricted to those three, and set a daily quota and budget alert.',
        'Open Settings → Master Control → Google Maps, paste the key, tick "Use Google Maps" and save. "Try it" looks up an address to show the key works.',
        'Switch on Delivery maps for the organisation or branch in Master Control → Modules.',
        'In Settings → Master Control → Delivery, add fee bands (up to N km: fee) and set the branch map location to charge by distance, and tick the handover code if you want one.',
      ],
    },
    {
      title: 'Receive books back',
      steps: [
        'Visits with books coming back wait under "Coming back".',
        'Press "Receive books" on the visit. The books are returned as at the desk and go to Inspection.',
        'When one rider has several bags, "Receive all N bags" lists each bag ticked; untick a bag that is not back yet.',
        'A fee not taken at the door can be taken at the counter with "Record fee".',
        'Cash fees a rider brings back are taken in on the Day tab of Cash at branch, under "Delivery fees with riders".',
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
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s open visits, each with its branch. To send visits out, receive bags or book a delivery, choose a branch first.',
    'A member can have only one open visit at a time.',
    'The fee is set per branch in Settings → Master Control → Delivery; it can be waived when dispatching or later.',
    "A member's plan must include home delivery for them to book it themselves; staff may book for anyone.",
    'Cancelling a visit that is already out brings its books back to be received, and waives any fee due.',
    'Branch settings (PIN codes, time slots, map location, couriers and their keys, fee bands, the handover code) are in Settings → Master Control → Delivery.',
    'With Maps off or not answering, deliveries carry on: addresses are typed, the flat fee applies and runs are put in nearest-next order.',
    'The handover code is never shown to staff: only the member sees it, in their app, while the visit is out.',
  ],
};
