import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'purchasing',
  title: 'Purchasing',
  summary:
    'Keep the list of vendors, raise purchase orders for books and other items (prices optional), have them approved by amount, send them to the vendor (by email with the order as a PDF, on WhatsApp, or yourself), receive the books against the order, record the vendor’s bill, and see open orders, pending deliveries and spend per vendor. Orders, bills and vendors are tabs of Finance → Purchases & payments.',
  where:
    'Finance → Purchases & payments (Purchase orders, Bills, Vendors); Finance → Purchases & payments → Purchasing reports; Collection → Catalogue → Receive books; Settings → Master Control → Purchasing settings',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
  routes: [paths.adminPurchasingReports, paths.adminSettingsPurchasing],
  module: 'purchasing',
  tasks: [
    {
      title: 'Add a vendor (those who manage purchasing for all branches)',
      steps: [
        'Open Finance → Purchases & payments, the Vendors tab, and press "New vendor".',
        'Enter the name, the phone with its area code, the email orders go to, the PAN (needed for a new vendor, unless it is a non-resident), the GSTIN if it has one (it must contain the PAN), and the payment terms (days from the bill to pay it). Add the address, bank details, the work they do and whether their bills need a purchase order.',
        'Press "Save vendor". Two vendors can’t share a GSTIN or a phone number: you are told which vendor already has it.',
        'The bank account is kept sealed: every screen shows only its last 4 digits. To change other details, leave the account number empty and it stays.',
        'Vendors belong to every branch, so their contact, GSTIN and bank details show to those who see purchasing for all branches. Others see the names and payment terms to pick from; each order shows its own vendor’s contact.',
      ],
    },
    {
      title: 'Raise a purchase order',
      steps: [
        'Open Finance → Purchases & payments, the Purchase orders tab, and press "New purchase order". Librarians and Accountants raise orders too, and send their own once approved.',
        'Choose the vendor, the order date and, if you like, the date you want it by.',
        'Add books: find a title in the catalogue, or press "Add a book", scan or type its ISBN and press "Look up". A title not in the catalogue yet is added when it comes. A catalogue title without an ISBN can’t be ordered (its copies could not be counted when they come): add its ISBN to the title first. Add other items (covers, stationery) with "Add another item".',
        'For each line give the quantity and, if you know it, the price each (leave it empty when the vendor will give it on the bill), any discount and the GST. The totals and who will approve it show at the foot. An order with a line without a price always needs the branch’s approval at least, as its total isn’t known yet.',
        'Press "Send for approval", or "Keep as a draft" to finish it later.',
      ],
    },
    {
      title: 'Approve or send back an order',
      steps: [
        'An order up to the amount approved as it is sent needs nobody else. Above it, the branch’s approvers decide; above the branch’s limit, someone who approves for all branches does. Nobody approves their own.',
        'Those who decide are told. Open Finance → Purchases & payments: "Waiting for your approval" lists them. Open one and press Approve, or "Send back" with a reason.',
        'The person who raised it is told. One sent back is a draft again, to change and send.',
      ],
    },
    {
      title: 'Send it to the vendor',
      steps: [
        'Open the approved order and press "Send to the vendor".',
        'Where email is on for the branch, choose "Email it with the PDF": the order goes to the vendor’s email as it is under Vendors now (or one you type) with the order attached, on your organisation’s letterhead.',
        'Or choose "Send on WhatsApp": WhatsApp opens on your phone or computer with the message written in, to the vendor’s number (or one you type). Download the PDF first and attach it there, then send.',
        'Otherwise press "Download the PDF", send it by hand, and choose "I sent it myself" to mark it as sent.',
      ],
    },
    {
      title: 'Receive the books against the order',
      steps: [
        'Open Collection → Catalogue → Receive books (or "Receive books" on the order’s page). Under the delivery, pick the order.',
        'Press "Fill in what is still to come": the order’s books fill the rows with their quantities and prices. Change the quantities to what came, scan anything else, and receive as usual: the copies are made and labelled as before.',
        'Each book is counted on its line of the order, and the order becomes partly received, or received when everything came. More than is still to come needs a reason in the box beside the order.',
        'Other items on the order (not books) are recorded on the order’s page with "Record other items received".',
      ],
    },
    {
      title: 'Record and pay a vendor’s bill',
      steps: [
        'Open the order and press "Record a bill". Enter the bill’s number and date, how many of each line it bills (what came and isn’t billed yet is filled in), and its amount with GST.',
        'The page says what that comes to at the order’s prices. A bill for more than came, or for a different amount, is flagged and needs a reason; so is a bill for a line ordered without a price, which the bill prices (the page shows what the lines with a price come to). So is a bill number the vendor already used on another of its orders (one bill for both, or the same bill entered twice); the same number twice on one order is refused.',
        'It is due by the vendor’s payment terms unless you give a date. Pay it with Pay on the order’s page or on the Bills tab, in full or in parts, with any TDS and the account it left from. A bill recorded by mistake, with nothing paid on it, is cancelled with a reason.',
      ],
    },
    {
      title: 'Close an order, or cancel one',
      steps: [
        'When nothing more will come, press "Close the order" (with why, if some is still to come). What was short and what came beyond the order stay listed on it.',
        'An order paid for in advance whose books never come is closed the same way, with why: once billed it can’t be cancelled.',
        'Before anything came or was billed, "Cancel the order" with a reason instead. The order’s page offers whichever of the two applies.',
      ],
    },
    {
      title: 'See open orders, pending deliveries and spend per vendor',
      steps: [
        'Open Finance → Purchases & payments → Purchasing reports and choose the months, and one branch or every branch you see.',
        'It lists the open orders (overdue past the date wanted), every line still to come, and the spend per vendor by the bills’ dates with what is paid and still to pay. Each table saves as Excel or CSV.',
      ],
    },
    {
      title: 'Set the approval amounts (Owners)',
      steps: [
        'Open Settings → Master Control → Purchasing settings.',
        'Set up to what total an order is approved as it is sent, up to what total the branch approves, how far a bill may differ before it is flagged, your GSTIN and the terms printed on every order.',
        'Choose whether bills need approval (off to start with: a bill is To pay as it is added), whether every bill needs a purchase order, and the highest TDS rate a payment may deduct. Press "Save settings".',
      ],
    },
  ],
  flows: [
    flow(
      'A purchase order from the order to the bill',
      start('Books or other items are needed', WHO.managers),
      step('Order raised with its lines and sent for approval', WHO.managers),
      ask('Is it within the amount approved as it is sent?', { label: 'No', text: 'The branch, or above its limit someone for all branches, approves it' }, { yes: 'Yes' }),
      step('Sent to the vendor by email with the PDF, on WhatsApp, or by hand', WHO.managers),
      step('Books received against the order in Receive books', WHO.counter),
      step('The vendor’s bill recorded, checked against what came, and paid', WHO.finance),
      end('Closed: anything short stays listed'),
    ),
  ],
  tips: [
    'The GST rates offered on order lines are kept in Settings → Master Control → GST rates.',
    'Purchasing is switched on per branch in Settings → Master Control → Modules; it starts off.',
    'Who approves is fixed when an order is sent: a later change of the amounts leaves it alone.',
    'The email to vendors is switched on under Settings → Master Control → Notifications ("Purchase order to the vendor"), once a Super Admin has set email up.',
    'A copy received against an order can’t be deleted as a mistake: the order counts it. Retire it instead.',
  ],
};
