import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'assets',
  title: 'Asset register',
  summary:
    'Each branch’s equipment with its tag, purchase, warranty and AMC: handed to staff and taken back with its condition, moved between branches, repaired and, with a reason, disposed of; its invoice and warranty card kept with it, reminders before a warranty or AMC ends, and a report to export.',
  where: 'Operations → Assets; Operations → Assets → Asset report',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.opsAssets, paths.opsAssetReport],
  module: 'assets',
  tasks: [
    {
      title: 'Add an asset',
      steps: [
        'Open Operations → Assets and press "Add an asset" (Owners, Senior Librarians and Finance).',
        'Say what it is and its kind, with its make, model and serial number if known; when it was bought, the price, where from (one of your vendors, or a shop) and the invoice number; and until when its warranty and AMC run.',
        'Press Save. It gets its tag (AST-00001 and on): write it on a sticker on the asset.',
        'Open it and press "Add a document" to keep its invoice, warranty card or AMC contract (PDF or photo).',
      ],
    },
    {
      title: 'Hand it out and take it back',
      steps: [
        'Open the asset and press "Hand out": choose who gets it and its condition now. They are told, and it shows under their My assets.',
        'When it comes back, press "Take back" and note its condition.',
      ],
    },
    {
      title: 'Move, repair or dispose of it',
      steps: [
        'Press "Move to another branch" and choose one where you manage assets. Take it back first if someone holds it.',
        'Press "Send for repair" and say where it went and what is wrong; "Back from repair" when it returns, with what it cost and its condition. A repair done where it stands is "Log a repair".',
        'Press "Dispose of" with the day, the reason and what it fetched, if anything. The record stays, marked disposed of, and nothing more can be done with it.',
        'An asset written off when someone left (on their exit checklist) says so on its page. Press "Dispose of": there is nothing to take back, and it is then with nobody.',
        'Every step is kept in its History.',
      ],
    },
    {
      title: 'See the report',
      steps: [
        'Open Operations → Assets → Asset report: one branch or all the branches you see, with what they cost, where they are, and the warranties and AMCs ending within 30 days.',
        'Tick "Include those disposed of" to see them too. "Export" saves the register as Excel or CSV.',
        'Those who manage a branch’s assets are told 30 days and 7 days before a warranty or AMC ends.',
      ],
    },
    {
      title: 'When someone leaves',
      steps: [
        'On the employee’s Lifecycle tab, while they serve notice or are leaving, "Assets they hold" lists what they must hand back.',
        'The exit cannot be completed while they hold any: take each back first.',
      ],
    },
  ],
  flows: [
    flow(
      'An asset’s life',
      start('Bought and added; it gets its tag', WHO.managers),
      step('Handed to someone, taken back with its condition', WHO.managers),
      step('Moved between branches or sent for repair as needed', WHO.managers),
      end('Disposed of with a reason; the record stays'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s assets, each with its branch. To add one, choose its branch first.',
    'Tags come from the organisation’s series and are never reused.',
    'Documents are kept privately: only those who see the asset’s branch’s assets can open them.',
    'The asset register is switched on per branch in Master Control → Modules.',
  ],
};
