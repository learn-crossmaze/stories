import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'devices',
  title: 'Devices',
  summary:
    "The branch's devices in one place: the check-in kiosks at the door, the phones staff scan with, and the USB or Bluetooth scanners at the desks. Each tab shows only while its part of StoryMaze is in use and you may look after it.",
  where: 'Organisation → Devices',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminDevices],
  tasks: [
    {
      title: 'Find a device',
      steps: [
        'Open Organisation → Devices and choose the branch at the top.',
        'Attendance kiosks: the tablets staff check in at (see the "Check-in kiosks" guide).',
        'Scanner phones: the phones that open the Scan screen, with who uses each and when it was last used (see "Scanner phones and USB scanners").',
        'USB scanners: the scanners at the desks, which desk each is at and its entry in the asset register, and "Test a scanner".',
      ],
    },
  ],
  flows: [
    flow(
      'Which tab',
      start('A device to set up or look after', WHO.managers),
      step('A tablet at the door for checking in: Attendance kiosks', WHO.managers),
      step('A phone for scanning cards and labels: Scanner phones', WHO.managers),
      end('A scanner plugged into or paired with a desk computer: USB scanners', 'done'),
    ),
  ],
  tips: [
    'A tab is missing? Its part of StoryMaze is off for the branch (a Super Admin switches it on in Master control → Modules), or your role does not look after it: Branch Owners, Senior Librarians and HR Admins look after kiosks; Branch Owners and Senior Librarians look after phones and scanners.',
  ],
};
