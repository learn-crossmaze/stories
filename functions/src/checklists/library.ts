// The standard library checklists (docs/FACILITY.md §8, D163): starting templates offered when a checklist is made, as
// LITMUS's standard facility checklists are, written for a library rather than a school. Staff change the items,
// headings, how often and the rest freely once made; nothing here runs by itself. The daily opening and closing
// checklists, and the monthly safety check, stay on each branch's own schedule with a time of day (`STANDARD_ITEMS`).
import type { PeriodFrequency } from './periods.js';

export interface LibraryItem {
  label: string;
  needsPhoto: boolean;
  /** The heading the item is shown under. */
  section: string;
}

export interface LibraryChecklist {
  key: string;
  name: string;
  about: string;
  frequency: PeriodFrequency;
  review: boolean;
  /** The facility task category (Master Control → Facility) the Not OK items' task gets. */
  category: string;
  items: LibraryItem[];
}

type Line = string | [string, 'photo'];
/** Items under their headings. */
const sections = (list: [section: string, lines: Line[]][]): LibraryItem[] =>
  list.flatMap(([section, lines]) => lines.map((l) => (typeof l === 'string' ? { label: l, needsPhoto: false, section } : { label: l[0], needsPhoto: true, section })));

export const LIBRARY: readonly LibraryChecklist[] = [
  {
    key: 'PEST_CONTROL',
    name: 'Pest control and silverfish',
    about: 'Silverfish, termites, book lice and rodents: the treatment by the vendor and a look along the shelves.',
    frequency: 'QUARTERLY',
    review: true,
    category: 'PEST_CONTROL',
    items: sections([
      [
        'The treatment',
        [
          ["Pest control done by the vendor (photo of the vendor's service report)", 'photo'],
          'Stacks, store room and pantry treated; books covered or moved as the vendor advised',
          'Rodent bait stations checked and refilled',
        ],
      ],
      [
        'On the shelves',
        [
          ['No silverfish, book lice or their damage on the spines and pages (photo of any found)', 'photo'],
          'No termite tracks on wooden shelves, skirting or door frames',
          'Old and stored books aired; damp or eaten copies set aside for repair or write-off',
        ],
      ],
    ]),
  },
  {
    key: 'DAMP',
    name: 'Damp and leaks',
    about: 'Walls, ceilings, windows and the roof near the books, before damp spoils them.',
    frequency: 'MONTHLY',
    review: true,
    category: 'CIVIL',
    items: sections([
      [
        'Walls and ceilings',
        [['No damp patches, peeling paint or fungus on walls behind the shelves (photo of any found)', 'photo'], 'Ceiling free of stains and seepage, especially under bathrooms and the terrace'],
      ],
      ['Water', ['No leaking taps, pipes or air-conditioner drains near the books', 'Windows close tightly; no rain comes in', 'Terrace and balcony drains clear']],
      ['The books', ['Shelves stand a little away from outside walls', 'No musty smell or wavy pages in the stacks']],
    ]),
  },
  {
    key: 'BOOK_DROP',
    name: 'Book drop',
    about: 'The returns box outside the branch: safe, dry and emptied.',
    frequency: 'WEEKLY',
    review: false,
    category: 'BOOK_DROP',
    items: sections([
      ['The box', ['Lock and hinges work; the key is where it should be', 'No rain gets in; the inside is dry and clean', 'The flap opens and closes freely']],
      ['Returns', ['Emptied every open day; returns checked in the same day', 'Sign with the opening hours and "return books here" is clear and in place']],
    ]),
  },
  {
    key: 'SCANNERS',
    name: 'Scanners and kiosks',
    about: 'The counter scanners, the check-in kiosk and the counter computer.',
    frequency: 'WEEKLY',
    review: false,
    category: 'IT_CCTV',
    items: sections([
      ['Scanners', ['Every counter scanner reads a member card and a book label', 'Cables and stands in good order; Bluetooth scanners charged']],
      ['Kiosk', ['The staff check-in kiosk is on, connected and reads a staff card', 'The tablet is clean, charging and fixed in its stand']],
      ['Counter', ['Counter computer and receipt printer working; paper in stock', 'Wi-Fi working at the counter and in the reading area']],
    ]),
  },
  {
    key: 'CHILDRENS_CORNER',
    name: "Children's corner safety",
    about: 'The space little readers use: furniture, sockets, toys and the floor.',
    frequency: 'WEEKLY',
    review: true,
    category: 'CHILDRENS_CORNER',
    items: sections([
      ['Furniture', ['Low shelves fixed to the wall; nothing can tip over', 'No sharp corners or splinters; corner guards in place']],
      ['Safety', ['Sockets covered; no loose wires within reach', 'Rugs and mats flat, clean and not slippery', 'Nothing small enough to swallow lying around']],
      ['Clean', [['Toys, puzzles and board books clean and whole', 'photo'], 'Hand sanitiser available']],
    ]),
  },
  {
    key: 'DELIVERY_BIKES',
    name: 'Delivery bikes',
    about: 'Each bike or scooter the riders use for home deliveries, and its papers.',
    frequency: 'MONTHLY',
    review: true,
    category: 'DELIVERY_BIKES',
    items: sections([
      ['The bike', ['Tyres, brakes, lights and horn in order', 'Serviced on time (write the next service date in the note)', 'Delivery bag or box clean, dry and closes properly']],
      ['Papers', [['Registration, insurance and pollution certificate valid (photo)', 'photo'], 'Rider carries a driving licence and their staff ID card']],
      ['Safety', ['Helmet for every rider', 'Rain cover for the books in the bag']],
    ]),
  },
  {
    key: 'FIRE_SAFETY',
    name: 'Fire safety',
    about: 'Extinguishers, exits and the electrics: paper burns fast.',
    frequency: 'MONTHLY',
    review: true,
    category: 'FIRE_SAFETY',
    items: sections([
      ['Extinguishers', [['Gauge in the green, pin and seal in place, not past the refill date (photo)', 'photo'], 'Easy to reach; not hidden behind shelves or boxes']],
      ['Exits', ['Emergency exit clear and opens freely', 'Exit signs and emergency light working']],
      ['Electrics', ['No overloaded sockets or extension boards under the shelves', 'No heaters or kettles near the stacks']],
    ]),
  },
  {
    key: 'CCTV',
    name: 'CCTV',
    about: 'Every camera, the recorder and how long it keeps recordings.',
    frequency: 'MONTHLY',
    review: false,
    category: 'IT_CCTV',
    items: sections([
      ['Cameras', ['Every camera shows a clear picture; the counter and entrance are covered', 'Lenses clean; nothing blocks the view']],
      ['Recorder', ['Records with the right date and time', 'Keeps at least 30 days of recordings (oldest recording checked)', 'The recorder is locked away; its password is in Passwords']],
    ]),
  },
  {
    key: 'WASHROOMS',
    name: 'Washrooms',
    about: 'Clean, dry and stocked, every open day.',
    frequency: 'DAILY',
    review: false,
    category: 'HOUSEKEEPING',
    items: sections([
      ['Clean', ['Floor clean and dry; no smell', 'Basin, tap and flush working; no leaks']],
      ['Stocked', ['Soap, tissue and hand towels stocked', 'Bin emptied']],
    ]),
  },
  {
    key: 'FIRST_AID',
    name: 'First-aid box',
    about: 'Stocked, in date and easy to find.',
    frequency: 'MONTHLY',
    review: false,
    category: 'OTHER',
    items: sections([
      ['The box', ['Kept where every member of staff knows; the sign is up', 'Bandages, plasters, antiseptic, cotton, scissors and gloves stocked']],
      ['Dates', ['Nothing past its expiry date', 'Emergency numbers (doctor, ambulance, fire) on the lid and up to date']],
    ]),
  },
  {
    key: 'HALF_YEARLY_SERVICE',
    name: 'Half-yearly maintenance',
    about: 'Air conditioners, power backup, electricals, computers and locks, twice a year (April to September, October to March).',
    frequency: 'HALF_YEARLY',
    review: true,
    category: 'ELECTRICAL',
    items: sections([
      ['Cooling and power', [['Air conditioners serviced (photo of the service sheet)', 'photo'], 'UPS or inverter batteries checked; backup time noted', 'Fans and lights cleaned and working']],
      ['Electrical safety', ['Wiring, switchboards and earthing checked by an electrician', 'MCB and RCCB trip test done']],
      ['Equipment and locks', ['Computers, printers and scanners cleaned and updated', 'Shutters, locks and the safe oiled and working']],
    ]),
  },
  {
    key: 'YEARLY_RENEWALS',
    name: 'Licences and renewals',
    about: 'The licences, certificates, insurance and service contracts for the year (April to March).',
    frequency: 'YEARLY',
    review: true,
    category: 'OTHER',
    items: sections([
      ['Licences', [['Trade licence and shop registration renewed (photo)', 'photo'], 'Fire safety certificate valid where the building needs one']],
      ['Insurance', ['Insurance renewed: books and furniture, cash, public liability']],
      ['Contracts', ['Service contracts renewed: pest control, air conditioners, water purifier, CCTV', 'Fire extinguishers refilled and tagged with the next due date']],
    ]),
  },
];

export const libraryChecklist = (key: string) => LIBRARY.find((c) => c.key === key);
