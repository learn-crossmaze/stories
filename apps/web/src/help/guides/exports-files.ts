import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'exports-files',
  title: 'Exports and the file viewer',
  summary:
    'Save the rows a list shows as an Excel or CSV file, and open letters, documents, payslips and CVs inside the console without leaving the page.',
  where: 'The "Export" button on lists; the file viewer opens from any file',
  roles: EVERYONE,
  routes: [],
  tasks: [
    {
      title: 'Export a list',
      steps: [
        'Set the list\'s filters first: the file holds what the filters pick.',
        'Press the "Export" button above the list and choose "Excel (.xlsx)" or "CSV (.csv)".',
        'The file is saved to your downloads with the branch and the date in its name.',
        'Up to 5,000 rows are saved. If there are more, the page says so: narrow the filters and export the rest.',
      ],
    },
    {
      title: 'Open a file',
      steps: [
        'Press "View" (or the file\'s name) on a letter, document, payslip or CV. It opens in the file viewer over the page.',
        'Zoom in and out, "Fit" to the window, or "Turn the picture" for a photo taken sideways.',
        '"Previous" and "Next" (or the arrow keys) move between the files of the list.',
        '"Download" saves it; "Open in new tab" helps on phones that can\'t show a PDF inside the page.',
      ],
    },
  ],
  flows: [
    flow(
      'An export',
      start('Filter the list', WHO.anyone),
      step('Export → Excel or CSV', WHO.anyone),
      ask('More than 5,000 rows?', { label: 'No', text: 'Every row is saved' }),
      step('The first 5,000 are saved and the page says there are more', WHO.stories),
      end('Narrow the filters to export the rest'),
    ),
  ],
  tips: [
    'Exports are on Members, Inventory, a book\'s page, Payments & refunds, the Attendance month and the payroll salary register; Submissions and Calls export to CSV.',
    'Amounts are saved as numbers in rupees, ready for sums in a spreadsheet.',
    'A file opens only for people allowed to see it; nothing is shared as a public link.',
  ],
};
