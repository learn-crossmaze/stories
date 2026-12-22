import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'print-kit',
  title: 'Print & brand kit',
  summary:
    'Head office’s print-ready files (posters, standees, visiting and ID card templates, social media templates, logos) for branches to download, some filled in with the branch’s name, address, phone and a QR code.',
  where: 'Operations → Print & brand kit',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'WEBSITE_EDITOR'],
  routes: [paths.adminPrintKit],
  module: 'printkit',
  tasks: [
    {
      title: 'Take an item for your branch',
      steps: [
        'Open Operations → Print & brand kit (Branch Owners and Senior Librarians). Choose a category to narrow the list; new items are marked New.',
        'Press "Download" for the file as head office made it.',
        'For an item that can be filled in, choose your branch at the top and press "Fill in for this branch": you get a PDF with the branch’s name, address, phone and a QR code, in your organisation’s colour with its logo.',
      ],
    },
    {
      title: 'Keep the kit (head office)',
      steps: [
        'Press "Add an item": its title, category, size as printed and what it is for. Tick that branches can fill it in for a PDF that has room for their details, and choose where they go and what the QR code opens.',
        'Press "Add a file" to upload its file. Each upload is a new version; earlier ones are kept. Branch managers are told when one arrives.',
        '"Versions and use" lists every version and how many times each organisation downloaded or filled the item in.',
        'Archive an item that is out of date (with the reason): branches no longer see it.',
      ],
    },
  ],
  flows: [
    flow(
      'From head office to the branch',
      start('Item added with its file', 'Head office'),
      step('Branch managers are told', WHO.stories),
      step('Downloaded, or filled in for the branch', WHO.managers),
      end('Each download and fill counted for head office'),
    ),
  ],
  tips: [
    'The QR code opens the page where people join at your branch, or the website, as head office chose for the item.',
    'Only head office adds or changes items; the kit is shared by every organisation.',
    'The print kit is switched on by head office in Master Control → Modules for every organisation.',
  ],
};
