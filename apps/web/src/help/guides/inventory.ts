import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'inventory',
  title: 'Inventory, shelving and inspection',
  summary:
    'Every physical copy at the branch: find one, see its history, record its condition, put books back on their shelves and print labels. Returned books are inspected before they are lent again.',
  where: 'Collection → Inventory, Shelve books; Circulation desk → Inspection',
  roles: COUNTER,
  routes: [paths.adminInventory, paths.adminShelve, paths.adminLabels],
  tasks: [
    {
      title: 'Find a copy',
      steps: [
        'Open Inventory and scan or type the copy code or barcode in "Find a copy", or use "Search by title".',
        'Filter by status (on the shelf, on loan, in inspection, damaged, lost…).',
        'Open the copy to see its shelf, its condition and everything that happened to it.',
        'A copy held at another branch says which branch has it.',
      ],
    },
    {
      title: 'Inspect returned books',
      steps: [
        'Open the Circulation desk and choose Inspection. Every book waiting is ticked.',
        'Untick any book you want to look at again; press "Back on the shelf (N)" for the rest.',
        'Mark a damaged book with "Damaged". From its page, "Repaired" brings it back into circulation.',
      ],
    },
    {
      title: 'Shelve books',
      steps: [
        'Open Shelve books (or "Shelve books (N)" on Inventory). It lists every book here that is available but not on a shelf.',
        'Returned books show their usual shelf: tick them and press "Put N back on their usual shelves".',
        'For the others, pick a shelf (or scan its QR label), tick or scan the books and put them there in one click.',
        '"Print labels for ticked (N)" prints labels for the ticked books.',
      ],
    },
    {
      title: 'Look after a copy',
      steps: [
        'On a copy\'s page: "Record condition" (new, good, fair, poor), "Move" to another shelf, "Mark lost" or "Found it".',
        '"Retire" takes a worn-out copy out for good; it is never deleted, so its history stays.',
        'Print a label again from the copy\'s or the book\'s page, or "Labels for new stock" for everything that came in between two dates.',
        'On Inventory, tick copies in the list, open "Bulk actions" and press "Print labels" to print labels for those.',
      ],
    },
    {
      title: 'Delete a copy added by mistake (Super Admins)',
      steps: [
        'Only for a copy added by mistake that was never lent, held for a member or sent to another branch. Any other copy is kept; "Retire" it instead.',
        'On the copy\'s page press "Delete". StoryMaze first lists what would be deleted, or why the record is kept.',
        'Type the copy\'s number shown to confirm, then "Delete for good". It cannot be undone; the audit log keeps a note of it.',
      ],
    },
  ],
  flows: [
    flow(
      'A returned book',
      start('Book returned at the desk or by delivery', WHO.counter),
      step('It waits in Inspection', WHO.stories),
      ask('In good condition?', { label: 'No', text: 'Mark it Damaged: it stays out of circulation until someone marks it Repaired' }),
      step('Back on the shelf (N)', WHO.counter),
      ask('Is a member waiting for this title?', { label: 'No', text: 'Shelve books lists it with its usual shelf: put it back there' }),
      step('Held for that member, who is told it is ready', WHO.stories),
      end('Ready for pickup'),
    ),
  ],
  tips: [
    'While "All branches" is chosen at the top of the console, copies are received and shelved at one branch: choose the branch first.',
    'A copy always belongs to the branch that bought it; transfers only change where it is.',
    'Condition (new, good, fair, poor) is not the same as status (damaged, lost, retired).',
    'Export the copies you see (Excel or CSV) with "Export", up to 5,000 rows.',
    'Hand scanners and the camera button both work in every scan field. Hold labels 20 to 30 cm from a webcam in good light.',
    "Print shelf labels from Inventory's shelf locations, so a shelf can be picked by scanning it.",
  ],
};
