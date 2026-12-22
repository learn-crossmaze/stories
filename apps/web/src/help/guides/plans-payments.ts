import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'plans-payments',
  title: 'Plans and payments',
  summary: 'Set up the membership plans members buy, sell and renew them at the counter, take payments in person or online, refund them, and approve changes to deposits.',
  where: 'Finance → Membership payments (Payments & refunds, Deposit approvals); Settings → Master data → Subscription plans',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminPlans, paths.adminPayments, paths.adminDeposits],
  tasks: [
    {
      title: 'Set up a plan',
      steps: [
        'Open Settings → Master data → Subscription plans and press "New plan" (head office, with all branches).',
        'Give it a name, the number of books at a time, the security deposit and who can buy it.',
        'Tick each billing option you offer (monthly, quarterly, half-yearly, yearly) and enter its price for the whole period.',
        'Tick "Home delivery available" if members on this plan may book home deliveries. Add a promotional discount with its dates if you want one.',
        'Save. Editing a plan later makes a new version; members already on it keep the terms they bought.',
      ],
    },
    {
      title: 'Recommend a plan on the website',
      steps: [
        'Open Subscription plans and press "Edit" on the plan you want to recommend (head office, with all branches; or tick it while making a new plan).',
        'Tick "Recommended plan on the website" and save. The website\'s plans page and the home page show that plan with a Recommended ribbon and a filled Choose button, within a few minutes.',
        'Only one plan can be recommended. Ticking it on another plan moves the ribbon there; the form says which plan has it now.',
        'The plans list marks the recommended plan with a "Recommended" badge. Untick it and save to recommend no plan: then every plan looks alike on the website.',
        'Changing only this switch does not make a new version of the plan. Stopping the plan takes the ribbon off it, and a stopped plan cannot be recommended.',
      ],
    },
    {
      title: 'Sell or renew a plan at the counter',
      steps: [
        'On the member\'s page (or the card at the desk), press "Subscribe", "Renew" or "Upgrade plan".',
        'Choose the plan and how often they pay. The dialog shows the plan fee, the deposit top-up, any referral reward the member has earned (an amount off, or extra days on the plan) and the total.',
        'Giving a member discount (where Member discounts is on)? Choose it from the list; the total shows it, and GST where it is added on top. One above the approval amount is saved for approval instead.',
        'Choose the payment method and enter the reference for UPI, card or bank transfer (not needed for cash).',
        'Press "Take payment". The plan is active at once and the member gets a WhatsApp message.',
        'Paying online or later? Press "Save unpaid" instead, then use "Collect online" or "Record payment" when they pay.',
      ],
    },
    {
      title: 'Collect a payment online',
      steps: [
        'On a plan waiting for payment, press "Collect online" (the branch needs online payments switched on).',
        '"Send payment link" sends the member a link by WhatsApp; "Show UPI QR code" shows a code they scan at the counter.',
        'The plan becomes active by itself when the payment arrives. If it seems stuck, press "Check payment status".',
      ],
    },
    {
      title: 'Print or send a receipt',
      steps: [
        'Every payment, at the counter or online, gets a receipt with its own number: what it paid for, how it was paid and what is still to pay.',
        'Press "Receipt" on the payment in Payments & refunds or on the member\'s History tab to open the PDF and print it.',
        'Where the payment receipt email is on (Settings → Master Control → Notifications), the member is emailed the receipt as a PDF. Members can also download it from their account.',
      ],
    },
    {
      title: 'Refund a payment',
      steps: [
        'Open Payments & refunds and find the payment on the Received tab, or use "Refund" on a payment in the member\'s History tab.',
        "Enter the amount and the reason. Part of it can come out of the member's deposit, up to what that payment collected.",
        "Online payments are refunded through the payment gateway to the member's card, UPI or bank account; counter payments are recorded as paid back.",
        'Refunds still on their way show as processing. "Check status" asks the gateway; never refund a second time while one is processing.',
        'The Needs attention tab lists money that came in but could not be applied, and refunds to check.',
      ],
    },
    {
      title: 'Refund above the limit: ask, then someone else approves',
      steps: [
        'If Library rules set a refund limit, the Refund dialog says when the refund is above it, and its button reads "Ask to refund" with the amount. The limit is for all the refunds on one payment together: what was refunded on it before counts too.',
        'Press it. Nothing is refunded yet: the request waits on the "Waiting for approval" tab of Payments & refunds, and those who may approve refunds at the branch are told.',
        "For a UPI or bank transfer, don't send any money yet and don't enter a reference: the transfer is made once the refund is approved.",
        'Someone else who may approve refunds opens "Waiting for approval" and presses "Approve" (the refund is made then) or "Reject" with a reason. You can never approve a refund you asked for.',
        "An approved refund counts like any other: cash paid back leaves the branch's cash in Cash at branch (where it is kept), and a payment with a tax invoice gets its credit note.",
        "Approving a UPI or bank transfer: send the money to the member first, then enter the transfer's reference in the Approve window.",
        'Changed your mind before anyone decided? Press "Withdraw" on your own request.',
        'Whoever asked is told whether it was approved. If an approved online refund then fails at the gateway, both of you are told: nothing reached the member, so ask for it again if it is still due.',
      ],
    },
    {
      title: 'Approve deposit adjustments',
      steps: [
        'Open Deposit approvals. Each row is a proposed deduction (damage, loss) or credit, with who proposed it.',
        'Tick the ones you agree with and press "Approve N selected", or open one to approve or reject it with a reason.',
        'You can never approve your own proposal: another person must.',
      ],
    },
  ],
  flows: [
    flow(
      'Selling a plan',
      start('Member chooses a plan', WHO.member),
      step('Subscribe or Renew on their page', WHO.counter),
      ask('Paying now at the counter?', { label: 'No', text: 'Save unpaid, then Collect online (see "An online payment")' }),
      step('Take payment with the method and reference', WHO.counter),
      end('Plan active; the member is told on WhatsApp'),
    ),
    flow(
      'A refund above the limit',
      start('A refund above the limit is needed', WHO.counter),
      step('Ask to refund; it waits on "Waiting for approval" and approvers are told', WHO.counter),
      ask('Does someone else approve it?', { label: 'No', text: 'Rejected with a reason: nothing is refunded and the one who asked is told' }, { who: `${WHO.owner} or ${WHO.finance}` }),
      step('The refund is made (online ones through the gateway); the one who asked is told', WHO.stories),
      end('Refunded'),
    ),
    flow(
      'An online payment',
      start('Plan saved unpaid', WHO.counter),
      step('Send payment link or Show UPI QR code', WHO.counter),
      step('Member pays', WHO.member),
      ask('Did the plan turn active?', { label: 'No', text: 'Press Check payment status; the nightly check also catches lost updates' }),
      end('Plan active'),
    ),
  ],
  tips: [
    'Amounts are in rupees and paise; the total must match what is due exactly.',
    'Recommend the plan most new members should start with: the website draws it apart from the others.',
    "A renewal can be sold only inside the plan's renewal window before the current term ends.",
    "A member's deposit being settled must be finished before a new plan is sold.",
    "Online payments are refunded from the branch's gateway balance: keep enough there.",
    "Refunds above the limit set under Master Control → Library rules (a branch may have its own) need a second person. While one waits, its amount can't be refunded again.",
    'Each tab of Payments & refunds can be exported to Excel or CSV: every payment of that tab at the branch, up to 5,000 rows.',
  ],
};
