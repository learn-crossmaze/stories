import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'import',
  title: 'Import from an old system',
  summary:
    'Bring members (with their families), their current plans, the deposits you hold and the books they have out into StoryMaze from your old system’s files. Each file is checked first, which changes nothing; only rows that pass are imported, each once; and an import can be rolled back while nothing has happened to it.',
  where: 'Organization → Import from old system',
  roles: ['BRANCH_OWNER'],
  routes: [paths.adminImport],
  module: 'imports',
  tasks: [
    {
      title: 'Get a file ready',
      steps: [
        'Import in this order: members first, then plans, then deposits, then books on loan. Each kind needs its members to be in StoryMaze already.',
        'Choose what the file holds and press "Download the template". Fill it in, or use your old system’s export with the same column headings.',
        'Every row needs the old member number. Members also need a full name, a date of birth and a branch (its code or name); adults need a mobile number.',
        'A child names their parent or guardian by the guardian’s old member number, in the same file or one imported earlier.',
        'Dates may be written 31/12/2026 or 2026-12-31 (a year on its own, like 2019, is not a date); amounts are in rupees (1500, 1,500.50 or ₹1500).',
      ],
    },
    {
      title: 'Check a file',
      steps: [
        'Choose the file (Excel .xlsx or CSV, up to 20,000 rows) and press "Send and check". Big files are sent in parts; you can leave the page while it is checked.',
        'The check changes nothing. It counts the rows that are ready, ready with a warning, and to fix.',
        'Each row to fix says what is wrong and how to fix it: an empty column, a phone or email that isn’t one, a number used twice in the file or already in StoryMaze, a branch, plan or copy StoryMaze doesn’t have.',
        'Press "Download the report" for every problem and warning with its row number, to fix the file from.',
        'Rows already imported by an earlier import are left out, so sending a file again never brings anyone in twice.',
        'A warning is shown when a member would have more books out than their plan lends at a time. The books are still brought in; the member returns the extra ones before borrowing again. Checking a file again after part of it was imported counts each book once.',
      ],
    },
    {
      title: 'Import',
      steps: [
        'Press "Import N rows". Only the rows that passed the check are brought in; rows to fix are left for a later file.',
        'StoryMaze works through the file a part at a time and shows its progress. If it stops (a lost connection, an update), it carries on by itself.',
        'Imported members get a new member number, or keep their old one if you ticked "Keep the old member numbers" and it fits the branch’s numbering. The old number is always kept on their record.',
        'Plans are brought in as paid in the old system; deposits are recorded as held; books on loan are issued with their old due dates.',
        'A row StoryMaze cannot write after a few tries is marked as failed with the reason, and the rest of the file carries on. A child waits while their parent or guardian’s row is still being tried, so a family is never brought in half.',
        'Imported members do not count as new members on the dashboard, in the monthly report or towards branch targets: they joined before StoryMaze.',
      ],
    },
    {
      title: 'Roll back an import',
      steps: [
        'Open the import and press "Roll back", with a reason. Everything the file brought in is removed, the last row first.',
        'If something changes a record while the rollback is running, that row is kept and listed; a parent or guardian is kept while a child of theirs stays.',
        'This works only while nothing has happened to what it brought in: no payments, loans, returns, notes or changes. If anything has, nothing is removed and the page lists the rows and why.',
        'Roll back books on loan before plans, and plans before members.',
      ],
    },
    {
      title: 'Stop an import that is stuck',
      steps: [
        'Only a Super Admin can do this, and only while an import or a rollback is running. Use it when StoryMaze keeps failing on the same part and does not carry on by itself.',
        'Open the import, press "Stop" and give the reason. The import stops where it is: what it brought in stays, and nothing more is brought in or removed. It never starts again by itself.',
        'The page then says who stopped it, when and why, how many rows it left ("Not imported (left)"), and the rows that failed or were kept.',
        'A stopped import that brought rows in can still be rolled back with "Roll back", as above; rows an earlier rollback kept stay kept. To bring in the rows it left, send the file again: rows already imported are left out.',
      ],
    },
  ],
  flows: [
    flow(
      'Importing a file',
      start('Download the template and fill it in', WHO.owner),
      step('Choose the file and press Send and check', WHO.owner),
      ask('Rows to fix?', { label: 'Yes', text: 'Download the report, fix the file and send it again', to: 'n2' }, { yes: 'No' }),
      step('Press Import', WHO.owner),
      end('Members, plans, deposits or loans are in StoryMaze'),
    ),
  ],
  tips: [
    'Only an owner with every branch, or a Super Admin, may import. A Super Admin switches the Import module on under Master control → Modules.',
    'Every import is in the Activity log: who sent which file, who imported it, who stopped it and who rolled it back.',
    'Each row is brought in once, however many times the file is sent or by however many people at once.',
  ],
};
