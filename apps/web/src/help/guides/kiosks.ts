import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'kiosks',
  title: 'Check-in kiosks',
  summary:
    'A tablet at the branch door where staff check in and out: they tap their name and enter their PIN, or scan their staff card. It shows only first names and photos, and sleeps outside the branch\'s hours.',
  where: 'Staff → Kiosks',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminKiosks],
  module: 'kiosk',
  tasks: [
    {
      title: 'Turn a tablet into a kiosk',
      steps: [
        'On the tablet that stays at the door, sign in to Stories and open Staff → Kiosks.',
        'Press "Make this device a kiosk", give it a name (like "Front door") and choose what it does at night.',
        'Where the branch checks where staff check in, do this at the branch and let the tablet use its location when asked: a kiosk is set up only inside the branch\'s check-in area, and keeps sending where it is with each check-in.',
        'The tablet signs out and shows the kiosk. Press "Full screen", or add it to the home screen to open it full screen every time.',
        'Keep it on its charger and on the Wi-Fi. It sleeps outside the branch\'s opening hours (an hour either side) and on holidays, and follows the branch\'s own calendar (a holiday there, or an extra working day); a tap wakes it for 10 minutes.',
      ],
    },
    {
      title: 'Give staff card codes',
      steps: [
        'Under "Staff cards for the kiosk", press "Give codes to N people" once: everyone at work here without a code gets one.',
        'Print their ID cards again (Employees → tick them → Bulk actions → ID cards): the QR on the new cards checks them in.',
        'A card lost? Press "New code" on that person: the old card stops working at once. Print them a new card.',
      ],
    },
    {
      title: 'Switch a kiosk off',
      steps: [
        'Lost, broken or replaced tablet? Press "Switch off" on its row and say why.',
        'Its key stops working at once. To use a tablet again, make it a kiosk again: it becomes a new kiosk.',
      ],
    },
  ],
  flows: [
    flow(
      'Checking in at the kiosk',
      start('Someone arrives at the door', WHO.employee),
      step('Taps their name and enters their PIN, or scans their card', WHO.employee),
      step('Stories decides: check in, or check out if already in', WHO.stories),
      end('The kiosk says hello (or goodbye) with the time', 'done'),
    ),
  ],
  tips: [
    'Each person sets their own PIN in My attendance; nobody else ever sees it.',
    'Five wrong PINs stop that PIN for 15 minutes; many wrong PINs at one kiosk stop PINs there for the hour.',
    'A second tap within two minutes of checking in is taken as the same tap, not as checking out.',
    'Someone on a night shift who forgot to check out in the morning is checked in for the new night when they tap that evening; the morning stays a missed check-out for a manager to fix.',
    'If the kiosk says it isn\'t at its branch, staff check in on their phones while a manager looks at it (is location on? was it moved?).',
    'Look at the list now and then: every kiosk shows who set it up and when it was last seen. Switch off any that isn\'t at the door.',
    'Someone on a field day at this branch is listed here too.',
    'Check-in kiosks are switched on per organisation or branch by a Super Admin (Master control → Modules).',
  ],
};
