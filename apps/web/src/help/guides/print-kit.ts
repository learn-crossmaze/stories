import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'print-kit',
  title: 'Print & brand kit',
  summary:
    'A gallery of print-ready files (posters, standees, shelf signs, bookmarks, membership and ID cards, social media templates, logos) with a preview of each, their print details and the designer’s files. Head office’s items are for every branch; a branch or organisation can keep its own. Some are filled in with the branch’s name, address, phone and a QR code.',
  where: 'Operations → Print & brand kit',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'WEBSITE_EDITOR'],
  routes: [paths.adminPrintKit, paths.adminSettingsPrintKit],
  module: 'printkit',
  tasks: [
    {
      title: 'Take an item for your branch',
      steps: [
        'Open Operations → Print & brand kit (Branch Owners and Senior Librarians). Each item shows a picture of its first page. Type in "Find an item" to find one by its name, size or material, or press a category button (each shows how many items it has); new items are marked New.',
        'Press "Download" on a card for the print file, or open the item to see its size, material, colours, finish and notes, and to download the CorelDRAW (.cdr) or Illustrator (.ai) file for a printer who needs it.',
        'For an item that can be filled in, choose your branch at the top and press "Fill in for this branch" in the item’s window: you get a PDF with the branch’s name, address, phone and a QR code, in your organisation’s colour with its logo.',
      ],
    },
    {
      title: 'Keep the kit (head office)',
      steps: [
        'Press "Add an item": its title, category, size as printed, material, colours, finish and notes. Tick that branches can fill it in for a PDF that has room for their details, and choose where they go and what the QR code opens.',
        'Open the item and press "Upload a new version": choose the print file (PDF, PNG or JPEG) and, if you have them, the CorelDRAW and Illustrator files, up to 30 MB each. A bar shows each upload; if the connection drops it carries on. Each upload is a new version; earlier ones are kept. The preview is made a moment later, and branch managers are told.',
        'Forgot the designer’s file? Under "Versions" in the item’s window, press "Add the CDR file" or "Add the AI file" on that version.',
        'The item’s window lists every version and how many times each organisation downloaded or filled the item in.',
        'Archive an item that is out of date (with the reason): branches no longer see it. "Archived items" shows them again, to bring one back.',
      ],
    },
    {
      title: 'Keep your own items (a branch or franchise)',
      steps: [
        'Press "Add an item" and choose under "For" whom it is for: your branch (Senior Librarians and Branch Owners at that branch), or the whole organisation (Branch Owners with all branches).',
        'A branch’s item is seen only at that branch; the organisation’s at all its branches. Nobody outside your organisation sees them, head office and Super Admins included. Upload files and archive them as head office does.',
        'Choose the categories your items use in Settings → Master Control → Print & brand kit categories: switch off those you don’t use and add your own. Head office’s list is used for head office’s items.',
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
    'Head office’s items are shared by every organisation and only head office changes them; your own items are changed only by your branch’s or organisation’s keepers.',
    'Files are checked before they are kept: a file that isn’t really a PDF, CorelDRAW or Illustrator file is refused. An item can be filled in only with a PDF that opens: one locked with a password, or damaged, is refused.',
    'A very large picture (above about 25 megapixels) gets no preview; it still downloads as it is. Download links work only for a few minutes, so share the file itself, not its link.',
    'The print kit is switched on by head office in Master Control → Modules for every organisation.',
  ],
};
