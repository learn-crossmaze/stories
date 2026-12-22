import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'tax-invoices',
  title: 'Tax invoices and GST',
  summary: 'Issue GST tax invoices to members with each payment and credit notes with each refund, numbered without gaps for each financial year, and export the monthly GST summary for the return.',
  where: 'Finance → Tax invoices; Settings → Finance settings → GST invoices',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminInvoices, paths.adminSettingsInvoices],
  module: 'invoices',
  tasks: [
    {
      title: 'Set up GST invoices (Owners and Finance, for all branches)',
      steps: [
        'Open Settings → Finance settings → GST invoices and tick "We are registered for GST".',
        'Enter the legal name, the GSTIN, the state of registration and the registered address, as on the certificate.',
        'Choose the invoice series and a different credit note series (for example INV/ and CN/): numbers then read INV/2627/00001.',
        'Enter the SAC code and GST rate for membership plans and for home delivery fees. Ask your accountant which apply.',
        'Say whether plan prices include GST. Off: GST is added on top when a plan is sold. Delivery fees always include it.',
        'Press "Save GST settings". Payments from then on get a tax invoice as well as their receipt.',
      ],
    },
    {
      title: 'Give a branch its own GSTIN',
      steps: [
        'On the same page, under "Branches with their own GSTIN", press the branch\'s button.',
        'Tick "This branch has a GSTIN of its own", enter its registration and series, and save.',
        "Its payments then get invoices on its own GSTIN; the other branches keep the organisation's.",
      ],
    },
    {
      title: 'Find or print an invoice or a credit note',
      steps: [
        'Open Finance → Tax invoices and choose the month (and the branch or the type, if you like).',
        'Press "Open" on a row to see the PDF. The same buttons are on the payment in Payments & refunds and on the member\'s History tab.',
        'Members download their own receipts and invoices from their account.',
      ],
    },
    {
      title: 'Export the monthly GST summary',
      steps: [
        'Open Tax invoices → Monthly GST summary (for those who see all branches) and choose the month.',
        'Check the invoices and credit notes issued and the sales to members by rate and place of supply.',
        'Use the export button to download the sheets for your accountant or the return.',
      ],
    },
  ],
  flows: [
    flow(
      'From a payment to its papers',
      start('A member pays at the counter or online', WHO.member),
      step('The receipt is made, with its own number', WHO.counter),
      ask('Is the branch registered for GST?', { label: 'No', text: 'Receipt only' }),
      step('A tax invoice is issued: CGST and SGST in the same state, IGST otherwise'),
      ask('Is the payment refunded later?', { label: 'No', text: 'The invoice stays as it is' }),
      end('A credit note is issued for the money returned'),
    ),
  ],
  tips: [
    'Invoices and credit notes are never changed or deleted once issued; a refund gets a credit note instead.',
    'Numbers start again each financial year (April to March) and never skip, even with two payments at the same moment.',
    'Security deposits are not taxed and never appear on an invoice: they are given back.',
    "The member's state decides the split: their address in the same state as the GSTIN the invoice is issued under (the registration's state) means CGST and SGST, any other state IGST.",
    "Where a member's address names no state StoryMaze recognises (a state code like KA or a full name both work), the branch's state is used and the invoice list says so under the place of supply: correct the address for their next payment.",
    'A plan sold while GST was added on top can be paid only while its branch issues tax invoices. If GST invoices were switched off since, cancel the plan and sell it again.',
    "Money paid online that couldn't be applied (a cancelled link, a wrong amount) still gets a receipt saying so, without a tax invoice.",
    'GST invoices are switched on in Master control → Modules; they start off.',
  ],
};
