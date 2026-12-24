// The notification registry (docs/EMAIL.md §2): every notification StoryMaze sends, in one list, with the channels each
// may use (in the app, WhatsApp, email), whether each is on while an organization has chosen nothing, its standard
// wording, and who gets it. Master control → Notifications lets an organization (and a branch) switch channels on or
// off and reword the emails (core/notifySettings.ts); core/notify.ts and the WhatsApp queue (messaging/whatsapp.ts)
// send through it, and messaging/events.ts takes its WhatsApp messages from it.
//
// The standard choices are what StoryMaze did before the registry: every in-app notice and its WhatsApp copy on, the
// WhatsApp messages to members on (each still needs its template switched on under Master control → WhatsApp), and
// every email off. Data only: the core holds it so that every module can send through it.
import type { Permission } from '../generated/rbac.js';

export type ChannelKey = 'inApp' | 'whatsapp' | 'email';
export const CHANNELS: readonly ChannelKey[] = ['inApp', 'whatsapp', 'email'];

export interface EventVariable {
  key: string;
  label: string;
  /** Example value: shown in the editors and previews (and sent to Meta with a WhatsApp template for review). */
  sample: string;
}

export interface ChannelDef {
  /** Whether it goes out while the organization (and branch) have chosen nothing. */
  on: boolean;
  /** Always on: an alert that something is failing can't be switched off. */
  required?: true;
}

export interface WhatsAppChannel extends ChannelDef {
  /**
   * The standard wording of its own WhatsApp template ({{variable}} placeholders, at most 1024 characters: Meta's
   * limit). Staff notices have none: their WhatsApp copy goes out as the one staff template (`staff_alert`).
   */
  body?: string;
  /**
   * Meta's category for its template: an update about the member's own account is `UTILITY` (the standard); a
   * greeting is `MARKETING`, which Meta would otherwise move it to or refuse (`INCORRECT_CATEGORY`).
   */
  category?: 'UTILITY' | 'MARKETING';
}

export interface EmailChannel extends ChannelDef {
  /** Standard subject and plain-text body, with {{variable}} placeholders; an organization may reword both. */
  subject: string;
  body: string;
}

/**
 * Who gets it: the member (their guardian for a child without contact details), the staff member it is about, the
 * people who hold a permission at the branch, or people chosen elsewhere (said in `who`).
 */
export type Recipients = { kind: 'member' } | { kind: 'person' } | { kind: 'holders'; permission: Permission; who: string } | { kind: 'chosen'; who: string };

export type EventGroup = 'MEMBERSHIP' | 'PAYMENTS' | 'BORROWING' | 'RESERVATIONS' | 'DELIVERY' | 'STAFF' | 'VENDORS' | 'ALERTS';

export interface NotifyEvent {
  key: string;
  label: string;
  group: EventGroup;
  /** Members (WhatsApp, email), staff (in the app, WhatsApp, email) or a vendor (email, to the address on the vendor). */
  audience: 'MEMBER' | 'STAFF' | 'VENDOR';
  /** When it is sent, in plain words. */
  when: string;
  to: Recipients;
  variables: EventVariable[];
  channels: { inApp?: ChannelDef; whatsapp?: WhatsAppChannel; email?: EmailChannel };
  /** Nothing in StoryMaze sends it yet: its switches and wording can be set ahead of time. */
  planned?: true;
  /** Not a notification of its own: the WhatsApp template every staff notice's copy goes out as. */
  templateOnly?: true;
}

const v = (key: string, label: string, sample: string): EventVariable => ({ key, label, sample });
const MEMBER = [v('member_name', 'Member name', 'Asha Rao'), v('branch_name', 'Branch name', 'StoryMaze Central')];
/** What every staff notice carries: its title and details, and (in an email) the button to open it in StoryMaze. */
const STAFF = [
  v('employee_name', 'Employee name', 'Lata'),
  v('title', 'Notification', 'Your leave was approved'),
  v('details', 'Details', '2–3 Oct · Casual leave'),
  v('link', 'Link to open it', 'https://app.storymaze.in/me/leave'),
];
const member = { kind: 'member' } as const;
const person = { kind: 'person' } as const;
const holders = (permission: Permission, who: string) => ({ kind: 'holders', permission, who }) as const;
/** A member's WhatsApp message, on unless switched off (its template must be on too, under Master control → WhatsApp). */
const wa = (body: string): WhatsAppChannel => ({ on: true, body });
/** A staff notice: in the app and as a WhatsApp staff notification, both on, as before the registry. */
const staffNotice = { inApp: { on: true }, whatsapp: { on: true } };
/** An alert that something is failing: always in the app (it can't be switched off). */
const alert = { inApp: { on: true, required: true } } as const;

export const NOTIFY_EVENTS: NotifyEvent[] = [
  // ---------------------------------------------------------------- members
  {
    key: 'member_welcome',
    group: 'MEMBERSHIP',
    label: 'Welcome',
    audience: 'MEMBER',
    when: 'A member is registered at the counter or signs up.',
    to: member,
    variables: [...MEMBER, v('member_code', 'Member ID', 'CEN-M000123')],
    // A plain account update (Meta rejects welcomes that read like marketing as INCORRECT_CATEGORY).
    channels: { whatsapp: wa('Hello {{member_name}}, your membership at {{branch_name}} is registered. Member ID: {{member_code}}. Show it at the counter to borrow books.') },
  },
  {
    key: 'subscription_active',
    group: 'PAYMENTS',
    label: 'Plan activated',
    audience: 'MEMBER',
    when: 'A subscription payment is received (counter or online).',
    to: member,
    variables: [...MEMBER, v('plan_name', 'Plan', 'Learner · 4 books'), v('amount', 'Amount paid', '₹1,399'), v('valid_until', 'Valid until', '30 Dec 2026')],
    channels: {
      whatsapp: wa(
        'Hello {{member_name}}, we have received your payment of {{amount}} for the {{plan_name}} plan at {{branch_name}}. Your plan is now active and valid until {{valid_until}}. Happy reading!',
      ),
    },
  },
  {
    key: 'payment_receipt',
    group: 'PAYMENTS',
    label: 'Payment receipt',
    audience: 'MEMBER',
    when: 'A member pays: for a plan (new, renewed or upgraded; at the counter or online) or a home delivery fee. The receipt goes with it as a PDF.',
    to: member,
    variables: [
      ...MEMBER,
      v('paid_for', 'Paid for', 'the Learner · 4 books plan (Quarterly)'),
      v('plan_name', 'Plan (plan payments)', 'Learner · 4 books'),
      v('amount', 'Amount paid', '₹1,399'),
      v('paid_on', 'Paid on', '18 Dec 2026'),
      v('payment_method', 'Paid by', 'UPI at the counter'),
      v('payment_id', 'Payment reference', 'pay_8xK2mQ'),
      v('receipt_number', 'Receipt number', 'CEN-R2627-00012'),
      v('valid_until', 'Valid until (plan payments)', '30 Dec 2026'),
    ],
    channels: {
      email: {
        on: false,
        subject: 'Payment received: {{amount}} (receipt {{receipt_number}})',
        body: 'Hello {{member_name}},\n\nWe have received {{amount}} from you at {{branch_name}} on {{paid_on}} for {{paid_for}} ({{payment_method}}).\n\nYour receipt {{receipt_number}} is attached. Payment reference: {{payment_id}}.',
      },
    },
  },
  {
    key: 'member_letter',
    group: 'MEMBERSHIP',
    label: 'Letter or certificate issued',
    audience: 'MEMBER',
    when: 'Staff issue a letter or certificate to a member (one, or in bulk from the member list). The email carries it as a PDF; the WhatsApp message says where to download it.',
    to: member,
    variables: [
      ...MEMBER,
      v('document_title', 'Document', 'Reading Challenge certificate'),
      v('document_number', 'Document number', 'DOC-2026-00012'),
      v('verify_link', 'Link to check it', 'https://storymaze.in/verify?code=K7P2QX9M'),
    ],
    channels: {
      whatsapp: wa('Hello {{member_name}}, {{branch_name}} has issued your {{document_title}} ({{document_number}}). You can download it in the StoryMaze app, under Membership.'),
      email: {
        on: false,
        subject: 'Your {{document_title}} from {{branch_name}}',
        body: 'Hello {{member_name}},\n\n{{branch_name}} has issued your {{document_title}}, number {{document_number}}. It is attached to this email, and you can download it again in the StoryMaze app.\n\nAnyone can check it is genuine at {{verify_link}}.',
      },
    },
  },
  {
    key: 'shop_order_ready',
    group: 'MEMBERSHIP',
    label: 'Shop order ready',
    audience: 'MEMBER',
    when: "A member's shop order is ready to collect at the branch (or is going out with their next home delivery).",
    to: member,
    variables: [...MEMBER, v('order_number', 'Order number', 'CEN-SO2627-00012'), v('items', 'Items', '2 × Bookmark set, 1 × Tote bag'), v('how', 'How it reaches them', 'Collect it at the counter')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, good news: your shop order {{order_number}} with {{items}} is now ready for you at our {{branch_name}} branch. {{how}}. Thank you for shopping with us.'),
      email: {
        on: false,
        subject: 'Your order {{order_number}} is ready',
        body: 'Hello {{member_name}},\n\nYour order {{order_number}} ({{items}}) is ready at {{branch_name}}. {{how}}.\n\nThank you for shopping with us.',
      },
    },
  },
  {
    key: 'plan_renewed',
    group: 'MEMBERSHIP',
    label: 'Plan renewed',
    audience: 'MEMBER',
    when: 'A member renews their plan (counter or online).',
    to: member,
    variables: [...MEMBER, v('plan_name', 'Plan', 'Learner · 4 books'), v('valid_from', 'New term starts', '31 Dec 2026'), v('valid_until', 'Valid until', '30 Jan 2027')],
    channels: {
      email: {
        on: false,
        subject: 'Your {{plan_name}} plan is renewed',
        body: 'Hello {{member_name}},\n\nYour {{plan_name}} plan at {{branch_name}} is renewed. The new term runs from {{valid_from}} to {{valid_until}}.\n\nHappy reading!',
      },
    },
  },
  {
    key: 'renewal_reminder',
    group: 'MEMBERSHIP',
    label: 'Plan ending soon (renewal reminder)',
    audience: 'MEMBER',
    when: '7 days and 1 day before a plan ends (if not renewed yet).',
    to: member,
    variables: [...MEMBER, v('plan_name', 'Plan', 'Learner · 4 books'), v('valid_until', 'Ends on', '30 Dec 2026'), v('days_left', 'Days left', '7')],
    channels: {
      whatsapp: wa(
        'Hello {{member_name}}, your {{plan_name}} plan at {{branch_name}} ends on {{valid_until}} ({{days_left}} days left). Renew at the counter or in the StoryMaze app to keep borrowing.',
      ),
      email: {
        on: false,
        subject: 'Your {{plan_name}} plan ends on {{valid_until}}',
        body: 'Hello {{member_name}},\n\nYour {{plan_name}} plan at {{branch_name}} ends on {{valid_until}} ({{days_left}} days left). Renew at the counter or in the member area to keep borrowing.\n\nThank you for reading with us.',
      },
    },
  },
  {
    key: 'books_issued',
    group: 'BORROWING',
    label: 'Books issued',
    audience: 'MEMBER',
    when: 'Books are issued to a member (counter or exchange).',
    to: member,
    variables: [...MEMBER, v('book_titles', 'Book titles', 'The Jungle Book, Panchatantra')],
    channels: { whatsapp: wa('Hello {{member_name}}, you have borrowed {{book_titles}} from {{branch_name}} today. Please take good care of the books and enjoy reading!') },
  },
  {
    key: 'books_returned',
    group: 'BORROWING',
    label: 'Books returned',
    audience: 'MEMBER',
    when: 'Books are returned (counter or exchange).',
    to: member,
    variables: [...MEMBER, v('book_titles', 'Book titles', 'The Jungle Book')],
    channels: { whatsapp: wa('Hello {{member_name}}, we have received {{book_titles}} back at {{branch_name}}. Thank you for returning them, and happy reading!') },
  },
  {
    key: 'reservation_ready',
    group: 'RESERVATIONS',
    label: 'Reservation ready',
    audience: 'MEMBER',
    when: 'A reserved book is set aside for the member.',
    to: member,
    variables: [...MEMBER, v('book_title', 'Book title', 'The Jungle Book'), v('hold_until', 'Collect by', '3 Oct 2026, 6:00 pm')],
    channels: {
      whatsapp: wa(
        'Hello {{member_name}}, the book you reserved, {{book_title}}, is now ready for you at {{branch_name}}. Please collect it from the counter by {{hold_until}}, after which it goes to the next reader.',
      ),
    },
  },
  {
    key: 'payment_link',
    group: 'PAYMENTS',
    label: 'Payment link',
    audience: 'MEMBER',
    when: 'Staff send an online payment link.',
    to: member,
    variables: [...MEMBER, v('amount', 'Amount', '₹1,399'), v('payment_link', 'Payment link', 'https://rzp.io/i/AbCd123')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, here is your secure link to pay {{amount}} to {{branch_name}}: {{payment_link}} . Please complete the payment to activate your plan. Thank you!'),
    },
  },
  {
    key: 'refund_processed',
    group: 'PAYMENTS',
    label: 'Refund',
    audience: 'MEMBER',
    when: 'A refund is paid out or recorded.',
    to: member,
    variables: [...MEMBER, v('amount', 'Amount', '₹500')],
    channels: { whatsapp: wa('Hello {{member_name}}, {{branch_name}} has refunded {{amount}} to you. It may take a few days to reach your account.') },
  },
  {
    key: 'plan_upgraded',
    group: 'PAYMENTS',
    label: 'Plan upgraded',
    audience: 'MEMBER',
    when: 'A member upgrades their plan mid-term (counter or online).',
    to: member,
    variables: [...MEMBER, v('plan_name', 'New plan', 'Explorer · 6 books'), v('amount', 'Amount paid', '₹640'), v('valid_until', 'Valid until', '30 Dec 2026')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, your plan at {{branch_name}} is now {{plan_name}}. We received {{amount}} after the credit for unused days. Valid until {{valid_until}}.'),
    },
  },
  {
    key: 'plan_ended',
    group: 'MEMBERSHIP',
    label: 'Plan ended',
    audience: 'MEMBER',
    when: 'A plan ends and the member has not renewed.',
    to: member,
    variables: [...MEMBER, v('plan_name', 'Plan', 'Learner · 4 books')],
    channels: { whatsapp: wa('Hello {{member_name}}, your {{plan_name}} plan at {{branch_name}} has ended. Renew at the counter or in the StoryMaze app to keep borrowing.') },
  },
  {
    key: 'membership_status',
    group: 'MEMBERSHIP',
    label: 'Membership paused, resumed or closed',
    audience: 'MEMBER',
    when: 'Staff pause (suspend), resume or close a membership.',
    to: member,
    variables: [...MEMBER, v('status', 'New status', 'paused')],
    channels: { whatsapp: wa('Hello {{member_name}}, your membership at {{branch_name}} is now {{status}}. Please contact the branch if you have any questions.') },
  },
  {
    key: 'birthday_member',
    group: 'MEMBERSHIP',
    label: 'Birthday wishes',
    audience: 'MEMBER',
    when: "On a member's birthday (a child's too: to their guardian), once a year. Off until switched on.",
    to: member,
    variables: MEMBER,
    // Off until an organization chooses it (docs/DECISIONS.md D46): not every library wants to send them.
    channels: {
      whatsapp: {
        on: false,
        category: 'MARKETING',
        body: 'Happy birthday, {{member_name}}! Everyone at {{branch_name}} wishes you a wonderful year full of good books. Come in and choose your next one soon.',
      },
      email: {
        on: false,
        subject: 'Happy birthday, {{member_name}}!',
        body: 'Hello {{member_name}},\n\nEveryone at {{branch_name}} wishes you a very happy birthday and a wonderful year full of good books.\n\nThank you for reading with us.',
      },
    },
  },
  {
    key: 'book_lost',
    group: 'BORROWING',
    label: 'Book declared lost',
    audience: 'MEMBER',
    when: 'A borrowed book is declared lost.',
    to: member,
    variables: [...MEMBER, v('book_title', 'Book title', 'The Jungle Book'), v('amount', 'Replacement charge', '₹350')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, {{book_title}} borrowed from {{branch_name}} is recorded as lost. Replacement charge: {{amount}}. Please contact the branch for details.'),
    },
  },
  {
    key: 'deposit_refunded',
    group: 'PAYMENTS',
    label: 'Deposit refunded',
    audience: 'MEMBER',
    when: "A member's security deposit is refunded on settlement.",
    to: member,
    variables: [...MEMBER, v('amount', 'Amount', '₹1,000')],
    channels: { whatsapp: wa('Hello {{member_name}}, {{branch_name}} has refunded your security deposit of {{amount}}. Thank you for reading with us.') },
  },
  {
    key: 'reservation_placed',
    group: 'RESERVATIONS',
    label: 'Added to waiting list',
    audience: 'MEMBER',
    when: 'A book is reserved and no copy is free yet (the member joins the waiting list).',
    to: member,
    variables: [...MEMBER, v('book_title', 'Book title', 'The Jungle Book')],
    channels: { whatsapp: wa('Hello {{member_name}}, you are on the waiting list for {{book_title}} at {{branch_name}}. We will message you when it is ready to collect.') },
  },
  {
    key: 'reservation_cancelled',
    group: 'RESERVATIONS',
    label: 'Reservation cancelled',
    audience: 'MEMBER',
    when: 'A reservation is cancelled (by staff or the member).',
    to: member,
    variables: [...MEMBER, v('book_title', 'Book title', 'The Jungle Book')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, your reservation for {{book_title}} at {{branch_name}} has been cancelled. You can reserve it again any time in the StoryMaze app.'),
    },
  },
  {
    key: 'reservation_expired',
    group: 'RESERVATIONS',
    label: 'Reservation not collected',
    audience: 'MEMBER',
    when: 'A book set aside was not collected in time and the hold ends.',
    to: member,
    variables: [...MEMBER, v('book_title', 'Book title', 'The Jungle Book')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, your hold on {{book_title}} at {{branch_name}} has ended as it was not collected in time. You can reserve it again in the StoryMaze app.'),
    },
  },
  {
    key: 'delivery_requested',
    group: 'DELIVERY',
    label: 'Home delivery booked',
    audience: 'MEMBER',
    when: 'A home delivery, pickup or exchange is requested (by the member or at the branch).',
    to: member,
    variables: [...MEMBER, v('delivery_date', 'Date and time', '14 Oct 2026, 10:00–13:00')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, we have your home delivery request at {{branch_name}} for {{delivery_date}}. We will message you when it is on the way.'),
    },
  },
  {
    key: 'delivery_out',
    group: 'DELIVERY',
    label: 'Books on the way',
    audience: 'MEMBER',
    when: 'Books leave the branch for the member (own rider, courier or Porter).',
    to: member,
    variables: [...MEMBER, v('book_titles', 'Book titles', 'The Jungle Book, Panchatantra'), v('delivery_by', 'Delivered by', 'Ravi (98765 43210)')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, your books from {{branch_name}} are on the way: {{book_titles}}. Delivery by {{delivery_by}}. Please keep your library ID handy.'),
    },
  },
  {
    key: 'pickup_out',
    group: 'DELIVERY',
    label: 'Pickup on the way',
    audience: 'MEMBER',
    when: 'Someone is on the way to collect books from the member.',
    to: member,
    variables: [...MEMBER, v('delivery_by', 'Collected by', 'Ravi (98765 43210)')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, someone from {{branch_name}} is coming to collect your books. Pickup by {{delivery_by}}. Please keep the books ready.'),
    },
  },
  {
    key: 'delivery_completed',
    group: 'DELIVERY',
    label: 'Delivery completed',
    audience: 'MEMBER',
    when: 'The rider or courier completes the visit.',
    to: member,
    variables: [...MEMBER, v('delivery_summary', 'What was done', '2 books delivered, 1 collected')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, your home delivery from {{branch_name}} is complete: {{delivery_summary}}. Thank you for reading with us!'),
    },
  },
  {
    key: 'delivery_failed',
    group: 'DELIVERY',
    label: 'Delivery not completed',
    audience: 'MEMBER',
    when: 'The rider or courier could not complete the visit.',
    to: member,
    variables: [...MEMBER, v('reason', 'Reason', 'nobody was at home')],
    channels: {
      whatsapp: wa('Hello {{member_name}}, we could not complete your home delivery from {{branch_name}} today ({{reason}}). Please contact the branch to choose another time.'),
    },
  },

  // ---------------------------------------------------------------- staff
  {
    key: 'staff_alert',
    group: 'STAFF',
    label: 'Staff notification',
    audience: 'STAFF',
    when: 'Any staff notification in the app (leave decided, payslip ready, documents verified…).',
    to: person,
    variables: STAFF.slice(0, 3),
    templateOnly: true,
    channels: { whatsapp: wa('Hello {{employee_name}}, you have a new update in StoryMaze: {{title}}. Details: {{details}}. Please open the StoryMaze app to see more.') },
  },
  {
    key: 'leave_decided',
    group: 'STAFF',
    label: 'Leave decided',
    audience: 'STAFF',
    when: 'A leave request, short leave or comp-off is approved or not approved (also leave recorded and approved for someone).',
    to: person,
    variables: STAFF,
    channels: {
      ...staffNotice,
      email: { on: false, subject: '{{title}}', body: 'Hello {{employee_name}},\n\n{{title}}.\n{{details}}\n\nOpen StoryMaze to see your leave.' },
    },
  },
  {
    key: 'leave_changed',
    group: 'STAFF',
    label: 'Leave recorded or cancelled',
    audience: 'STAFF',
    when: 'Someone records leave or short leave for an employee that waits for approval, or cancels it.',
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'calendar_decided',
    group: 'STAFF',
    label: 'Branch calendar request decided',
    audience: 'STAFF',
    when: 'HR approves or rejects a holiday, working day or half day a branch asked for in its calendar.',
    to: { kind: 'chosen', who: 'Whoever asked for the change' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'attendance_changed',
    group: 'STAFF',
    label: 'Attendance changed',
    audience: 'STAFF',
    when: "A correction is approved or not approved, or someone changes an employee's attendance for a day.",
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'payroll_decided',
    group: 'STAFF',
    label: 'Payroll approved or sent back',
    audience: 'STAFF',
    when: 'A payroll run is approved or sent back.',
    to: { kind: 'chosen', who: 'Whoever prepared and submitted the payroll run' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'payslip_ready',
    group: 'STAFF',
    label: 'Payslip ready',
    audience: 'STAFF',
    when: "A month's payroll is approved and the payslips are published.",
    to: person,
    variables: STAFF,
    channels: {
      ...staffNotice,
      email: { on: false, subject: '{{title}}', body: 'Hello {{employee_name}},\n\n{{title}}. {{details}}\n\nOpen StoryMaze to see and download it.' },
    },
  },
  {
    key: 'birthday_staff',
    group: 'STAFF',
    label: 'Birthday wishes (staff)',
    audience: 'STAFF',
    when: "On an employee's birthday, once a year. Off until switched on.",
    to: person,
    variables: STAFF,
    // Off until an organization chooses it (docs/DECISIONS.md D46), in the app too. No WhatsApp: staff messages there
    // go as the one staff template, an account-update (utility) template, which a greeting is not.
    channels: {
      inApp: { on: false },
      email: { on: false, subject: '{{title}}', body: 'Hello {{employee_name}},\n\n{{title}} {{details}}' },
    },
  },
  {
    key: 'letter_issued',
    group: 'STAFF',
    label: 'Offer or letter issued',
    audience: 'STAFF',
    when: 'An offer letter is released or a letter is issued to an employee.',
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'letter_withdrawn',
    group: 'STAFF',
    label: 'Offer or letter withdrawn',
    audience: 'STAFF',
    when: "An employee's offer letter or letter is withdrawn.",
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'document_checked',
    group: 'STAFF',
    label: 'Document checked',
    audience: 'STAFF',
    when: "An employee's document is verified or sent back.",
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'post_published',
    group: 'STAFF',
    label: 'Blog post published',
    audience: 'STAFF',
    when: "Someone's blog post is published on the website.",
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'refund_approval',
    group: 'STAFF',
    label: 'Refund waiting for approval',
    audience: 'STAFF',
    when: 'Someone asks for a refund above the limit set on Library rules; it waits for a second person (docs/PAYMENTS.md).',
    to: holders('payments.approveRefund', 'Those who approve large refunds at the branch, except whoever asked'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'refund_decided',
    group: 'STAFF',
    label: 'Refund approved, not approved, or failed after approval',
    audience: 'STAFF',
    when: 'A refund that waited for a second person is approved (and made) or not approved; or, approved, it failed at Razorpay afterwards.',
    to: { kind: 'chosen', who: 'Whoever asked for the refund (and, when an approved refund fails, whoever approved it)' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'offer_answered',
    group: 'STAFF',
    label: 'Offer letter accepted or declined',
    audience: 'STAFF',
    when: 'An employee or candidate accepts or declines their offer letter online (docs/HRMS.md §12).',
    to: holders('offers.release', 'Those who release offer letters at the employee’s branch'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'approval_waiting',
    group: 'STAFF',
    label: 'Request waiting for the manager',
    audience: 'STAFF',
    when: 'Someone asks for leave, short leave, a comp-off or an attendance correction while reporting lines are on (docs/HRMS.md §15): it goes to their manager first; and a reminder a few hours before it goes to everyone who approves at the branch.',
    to: { kind: 'chosen', who: "The person's manager" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'approval_escalated',
    group: 'STAFF',
    label: 'Request not decided by the manager in time',
    audience: 'STAFF',
    when: "A request that went to someone's manager first wasn't decided within the hours set: it is open to everyone who approves at the branch.",
    to: { kind: 'chosen', who: 'Those who approve leave (or attendance corrections) at the person’s branch, never the person' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'resignation_submitted',
    group: 'STAFF',
    label: 'Resignation handed in, withdrawn or ended',
    audience: 'STAFF',
    when: "An employee hands in their resignation from their own login, or withdraws it before HR accepts it; and the day after an accepted resignation's last working day, when their offboarding starts (docs/HRMS.md §16).",
    to: { kind: 'chosen', who: "The person's manager, and those who handle joining and leaving at the person's branch" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'resignation_accepted',
    group: 'STAFF',
    label: 'Resignation accepted, not accepted or its last day changed',
    audience: 'STAFF',
    when: 'HR accepts a resignation and agrees the last working day; or does not accept it, with the reason; or changes the last working day of an accepted one (docs/HRMS.md §16).',
    to: { kind: 'chosen', who: 'The person who resigned, and their manager' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'interview_booked',
    group: 'STAFF',
    label: 'Interview booked or cancelled',
    audience: 'STAFF',
    when: 'Someone books an interview with a candidate, or cancels one (docs/HIRING.md).',
    to: { kind: 'chosen', who: 'The interviewers chosen for it' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'joining_welcome',
    group: 'STAFF',
    label: 'Welcome and joining link for a new employee',
    audience: 'STAFF',
    when: 'A candidate is marked as joined on Hiring: how they sign in to StoryMaze and fill in their details, with their invitation when HR gave them roles (docs/HIRING.md). Sent once, where email is set up and this email is switched on.',
    to: { kind: 'chosen', who: 'The new employee, at the email on their application' },
    variables: [
      v('name', 'Their name', 'Lata Iyer'),
      v('job_title', 'Job', 'Librarian'),
      v('joining_date', 'Joining date', '2 Jan 2027'),
      v('link', 'Where to sign in: their invitation when HR gave them roles, else the sign-up page', 'https://app.storymaze.in/me/complete-profile'),
      v('access_note', 'What happens to their sign-in: the invitation links it, or HR links it once they have signed up', 'Once you have signed up, HR links your sign-in to your employee record.'),
    ],
    // Off like every email until the organization chooses it under Notifications.
    channels: {
      email: {
        on: false,
        subject: 'Welcome to {{organization_name}}: your joining details',
        body: 'Hello {{name}},\n\nWelcome to {{organization_name}}! We look forward to you joining as {{job_title}} on {{joining_date}}.\n\nPlease open {{link}} with this email address to sign in to StoryMaze, our staff app, and fill in your details and documents there before you join. {{access_note}}\n\nSee you soon,\n{{organization_name}}',
      },
    },
  },
  {
    key: 'joining_link',
    group: 'STAFF',
    label: 'Joining link for a new employee',
    audience: 'STAFF',
    when: 'HR sends someone a joining link from their profile (People → the person → Joining link), so they fill in their details and documents without signing in (docs/HRMS.md §18). Sent by the ways HR ticks: email to the address on their record, WhatsApp to the mobile on it.',
    to: { kind: 'chosen', who: 'The new employee, at the email or mobile on their record' },
    variables: [
      v('name', 'Their name', 'Ravi Kumar'),
      v('organization_name', 'Organisation', 'StoryMaze'),
      v('link', 'The joining link (works once, until the day shown)', 'https://storymaze.in/join'),
      v('expires_on', 'The last day the link works', '31 Dec 2026'),
    ],
    channels: {
      whatsapp: {
        on: true,
        body: 'Hello {{name}}, welcome to {{organization_name}}. Please open this link to fill in your details and upload your documents before you join: {{link}} The link works until {{expires_on}}. You do not need to sign in.',
      },
      email: {
        on: true,
        subject: 'Your joining details for {{organization_name}}',
        body: 'Hello {{name}},\n\nWelcome to {{organization_name}}! Please open the link below to fill in your personal details, emergency contact, ID and bank details, and to upload your photo and documents. You do not need to sign in.\n\n{{link}}\n\nThe link works until {{expires_on}}, and once only: it closes when you send the form. If you were not expecting this, you can ignore this email.',
      },
    },
  },
  {
    key: 'joining_submitted',
    group: 'STAFF',
    label: 'Joining details sent back',
    audience: 'STAFF',
    when: 'A new employee sends the form of their joining link: their details wait for HR to check and accept them (docs/HRMS.md §18).',
    to: { kind: 'chosen', who: 'Whoever sent the link, and those who see personal details at the person’s branch' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'review_action',
    group: 'STAFF',
    label: 'Action point from a weekly review',
    audience: 'STAFF',
    when: 'A member of staff is made the owner of an action point in a weekly branch review.',
    to: { kind: 'chosen', who: "The action point's owner, unless they wrote it themselves" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'enquiry_new',
    group: 'STAFF',
    label: 'New enquiry',
    audience: 'STAFF',
    when: 'Someone asks about joining through the website, a referral link or a Facebook or Instagram lead form, and an enquiry is made for the branch.',
    to: holders('enquiries.manage', "Those who follow up the branch's enquiries"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'enquiry_follow_up',
    group: 'STAFF',
    label: 'Enquiry to follow up',
    audience: 'STAFF',
    when: 'Someone else gives a member of staff an enquiry to follow up, and each morning one of their follow-ups is due (or overdue).',
    to: { kind: 'chosen', who: "The enquiry's owner (with no owner: those who follow up the branch's enquiries)" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'partner_renewal',
    group: 'STAFF',
    label: 'Partner tie-up renewing or lapsed',
    audience: 'STAFF',
    when: "A partner tie-up's renewal date is near (once, as many days before as the partner's reminder says), and when it lapses unrenewed.",
    to: holders('partners.manage', "Those who manage the partner's tie-ups (the partner's branch, or every branch for one with all branches)"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'stock_low',
    group: 'STAFF',
    label: 'Stock running low',
    audience: 'STAFF',
    when: "An item's stock at a branch falls to its low-stock level or below (once each time it does).",
    to: holders('stock.manage', "Those who look after the branch's stock"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'incident_reported',
    group: 'STAFF',
    label: 'Incident recorded',
    audience: 'STAFF',
    when: 'Someone records an incident at the branch (an injury, damage, theft, complaint or safety problem).',
    to: holders('incidents.manage', "Those who handle the branch's incidents (for a restricted one, only those who see restricted incidents)"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'incident_assigned',
    group: 'STAFF',
    label: 'Incident to handle or follow up',
    audience: 'STAFF',
    when: 'Someone else gives a member of staff an incident to handle, or makes them the owner of a follow-up action.',
    to: { kind: 'chosen', who: "The incident's new handler, or the action's owner" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'printkit_new',
    group: 'STAFF',
    label: 'New in the print & brand kit',
    audience: 'STAFF',
    when: 'Head office adds an item to the print & brand kit, or a new version of one; or an organisation adds one of its own (told at its branch only).',
    to: holders('printkit.use', 'Branch managers who use the print & brand kit'),
    variables: STAFF,
    channels: { inApp: { on: true }, whatsapp: { on: false } },
  },
  {
    key: 'website_enquiry',
    group: 'STAFF',
    label: 'Website enquiry',
    audience: 'STAFF',
    when: 'Someone sends a form on the website (enquiry, membership, job application…).',
    to: { kind: 'chosen', who: "The people chosen for enquiry alerts on Website → Connections, and the branch's website managers" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_handover',
    group: 'STAFF',
    label: 'Cash handed over to you',
    audience: 'STAFF',
    when: 'A branch hands cash over to someone who receives it for the organisation (the accountant), to count and confirm.',
    to: { kind: 'chosen', who: 'The person the cash was handed over to' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_handover_decided',
    group: 'STAFF',
    label: 'Cash handover received or sent back',
    audience: 'STAFF',
    when: 'The person a handover went to confirms the amount they counted, or sends it back.',
    to: { kind: 'chosen', who: 'The person who handed the cash over' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_difference',
    group: 'STAFF',
    label: 'Cash count differs',
    audience: 'STAFF',
    when: 'A branch closes the day with a count that differs from its cash entries, or a handover is counted short or over.',
    to: holders('cash.manage', 'Those who receive cash for the organisation (Cash at branch for all branches)'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_topup',
    group: 'STAFF',
    label: 'Petty cash sent to the branch',
    audience: 'STAFF',
    when: "Head office sends a branch petty cash: someone at the branch confirms it arrived (it counts only then), or says it didn't. Also when head office cancels it.",
    to: holders('cash.manage', "Those who keep the branch's cash"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_topup_decided',
    group: 'STAFF',
    label: 'Petty cash confirmed or declined',
    audience: 'STAFF',
    when: 'The branch confirms the petty cash head office sent, or says it did not arrive.',
    to: { kind: 'chosen', who: 'The person who sent the petty cash' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'cash_held',
    group: 'STAFF',
    label: 'Cash to hand over',
    audience: 'STAFF',
    when: 'A branch has held cash longer than the days set, or more than the amount set, under Master Control → Cash at branch. Sent every few days while it lasts.',
    to: holders('cash.manage', "Those who keep the branch's cash, and those who receive cash for the organisation"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'tds_due',
    group: 'STAFF',
    label: 'TDS to deposit',
    audience: 'STAFF',
    when: 'In the first week of a month, while TDS deducted is not deposited yet: it is due by the 7th (TDS deducted in March, by 30 April). Sent once a month.',
    to: holders('tds.manage', 'Those who record TDS challans for the branches the TDS was deducted at'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'staff_cash_given',
    group: 'STAFF',
    label: 'Petty cash given to you',
    audience: 'STAFF',
    when: 'Management gives someone staff petty cash: they confirm they received it (it counts only then), or say it did not arrive. Also when management cancels it.',
    to: { kind: 'person' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'staff_cash_request',
    group: 'STAFF',
    label: 'Petty cash asked for',
    audience: 'STAFF',
    when: 'Someone who holds staff petty cash asks for more at one of their branches.',
    to: holders('staffcash.manage', 'Those who give staff petty cash at the branch'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'staff_cash_decided',
    group: 'STAFF',
    label: 'Petty cash request given or declined, or cash given not confirmed',
    audience: 'STAFF',
    when: 'Management gives or declines a request for petty cash (told to the person who asked), or the person says cash given to them did not arrive (told to the giver).',
    to: { kind: 'chosen', who: 'The person who asked, or the person who gave the cash' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'expense_submitted',
    group: 'STAFF',
    label: 'Expense to approve',
    audience: 'STAFF',
    when: 'Someone sends an expense or vendor bill for approval.',
    to: { kind: 'chosen', who: "Those who may approve it: the branch's approvers up to its limit, those for all branches above it (never the person who raised it)" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'expense_decided',
    group: 'STAFF',
    label: 'Expense approved, rejected or paid',
    audience: 'STAFF',
    when: 'An expense or bill someone raised is approved, rejected or paid.',
    to: { kind: 'chosen', who: 'The person who raised it' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'bills_due',
    group: 'STAFF',
    label: 'Bills due',
    audience: 'STAFF',
    when: 'Each morning at a branch with bills due soon or overdue, once a day.',
    to: holders('expenses.pay', "Those who pay the branch's bills"),
    variables: STAFF,
    channels: staffNotice,
  },
  // Branch upkeep, checklists, circulars and assets (docs/BRANCH_OPS.md).
  {
    key: 'upkeep_reported',
    group: 'STAFF',
    label: 'Problem reported at the branch',
    audience: 'STAFF',
    when: 'Someone reports a problem at the branch (Report a problem), to make it a facility task or set it aside.',
    to: holders('upkeep.manage', "Those who run the branch's facility tasks"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_assigned',
    group: 'STAFF',
    label: 'Facility task given to you',
    audience: 'STAFF',
    when: 'A facility task is given to a member of staff, or sent back after it was marked done.',
    to: { kind: 'chosen', who: 'The member of staff the task was given to' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_done',
    group: 'STAFF',
    label: 'Facility task done, to attest',
    audience: 'STAFF',
    when: 'A facility task is marked done, to be attested or sent back.',
    to: { kind: 'chosen', who: "The person who raised it and those who run the branch's facility tasks (never the person who marked it done)" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_overdue',
    group: 'STAFF',
    label: 'Facility tasks overdue',
    audience: 'STAFF',
    when: 'Each morning, for facility tasks past their due date and not done (once a day).',
    to: { kind: 'chosen', who: "The member of staff each task was given to, and those who run the branch's facility tasks" },
    variables: STAFF,
    channels: staffNotice,
  },
  // 2026-12-24 (D162): facility tasks as LITMUS's.
  {
    key: 'upkeep_report_answered',
    group: 'STAFF',
    label: 'Your reported problem: made a task or set aside',
    audience: 'STAFF',
    when: 'A manager makes a problem you reported a facility task, or sets it aside with the reason.',
    to: { kind: 'chosen', who: 'The person who reported the problem' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_comment',
    group: 'STAFF',
    label: 'Facility task: a comment or put on hold',
    audience: 'STAFF',
    when: 'Someone comments on a facility task, or puts it on hold.',
    to: { kind: 'chosen', who: 'The member of staff the task is given to and the person who raised it (never the person who wrote it)' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_unattested',
    group: 'STAFF',
    label: 'Facility task closed, not attested',
    audience: 'STAFF',
    when: 'Each morning, for facility tasks marked done that nobody attested within the attest days: closed and counted against the branch.',
    to: holders('upkeep.manage', "Those who run the branch's facility tasks"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'upkeep_escalated',
    group: 'STAFF',
    label: 'Facility task long overdue',
    audience: 'STAFF',
    when: 'Each morning, once for each facility task more days past its due date than the escalation days (Master Control → Facility).',
    to: { kind: 'chosen', who: 'Those who run facility tasks for every branch' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'kiosk_quiet',
    group: 'STAFF',
    label: 'Check-in kiosk quiet',
    audience: 'STAFF',
    when: 'A check-in kiosk has not been heard from for 15 minutes while the branch is open (switched off, unplugged, no internet). Once until it is back.',
    to: holders('kiosks.manage', "Those who look after the branch's kiosks"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'kiosk_scan_refused',
    group: 'STAFF',
    label: 'Kiosk scan not recorded',
    audience: 'STAFF',
    when: 'A card scan a check-in kiosk kept while it had no internet could not be recorded once it was sent (too old, out of order, a card not known there). Once per scan.',
    to: holders('kiosks.manage', "Those who look after the branch's kiosks"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'checklist_missed',
    group: 'STAFF',
    label: 'Checklist missed',
    audience: 'STAFF',
    when: 'Each morning, for a branch checklist due the day before, or a period checklist whose last day (grace days included) passed, that nobody sent.',
    to: holders('checklists.manage', "Those who set the branch's checklists"),
    variables: STAFF,
    channels: staffNotice,
  },
  // 2026-12-24 (D163): checklists that come due by themselves, and their review.
  {
    key: 'checklist_due',
    group: 'STAFF',
    label: 'Checklist due today',
    audience: 'STAFF',
    when: 'The morning a weekly, monthly or longer checklist falls due and it is not sent yet. Once per checklist and period.',
    to: holders('checklists.fill', 'Those who fill the checklist in at the branch (its roles, where it names them)'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'checklist_to_review',
    group: 'STAFF',
    label: 'Checklist to review',
    audience: 'STAFF',
    when: 'Someone sends a checklist that a second person reviews.',
    to: holders('checklists.review', 'Those who review the branch’s checklists (its roles, where it names them), never the sender'),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'checklist_sent_back',
    group: 'STAFF',
    label: 'Your checklist sent back',
    audience: 'STAFF',
    when: 'A reviewer sends back a checklist you sent, saying what to correct.',
    to: { kind: 'chosen', who: 'The person who sent the checklist' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'circular_published',
    group: 'STAFF',
    label: 'New circular to read',
    audience: 'STAFF',
    when: 'A policy circular is published, or replaced by a new version, for the staff it is addressed to.',
    to: { kind: 'chosen', who: 'The staff the circular is addressed to (its branches, roles and departments)' },
    variables: STAFF,
    channels: {
      ...staffNotice,
      email: { on: false, subject: '{{title}}', body: 'Hello {{employee_name}},\n\n{{title}}.\n{{details}}\n\nOpen StoryMaze to read and acknowledge it: {{link}}' },
    },
  },
  {
    key: 'circular_reminder',
    group: 'STAFF',
    label: 'Circular not acknowledged yet',
    audience: 'STAFF',
    when: 'Each morning from two days before a circular’s acknowledge-by date, to those it is addressed to who have not acknowledged it (once a day).',
    to: { kind: 'chosen', who: 'The staff the circular is addressed to who have not acknowledged its current version' },
    variables: STAFF,
    channels: {
      ...staffNotice,
      email: { on: false, subject: '{{title}}', body: 'Hello {{employee_name}},\n\n{{title}}.\n{{details}}\n\nOpen StoryMaze to acknowledge it: {{link}}' },
    },
  },
  {
    key: 'asset_handed',
    group: 'STAFF',
    label: 'Asset handed to you or taken back',
    audience: 'STAFF',
    when: 'An asset of the branch is handed to a member of staff, or taken back from them.',
    to: person,
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'asset_expiring',
    group: 'STAFF',
    label: 'Warranty or AMC ending',
    audience: 'STAFF',
    when: "Each morning, 30 days and 7 days before an asset's warranty or maintenance contract (AMC) ends.",
    to: holders('assets.manage', "Those who keep the branch's assets"),
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'discount_to_approve',
    group: 'STAFF',
    label: 'Discount to approve',
    audience: 'STAFF',
    when: 'A plan is sold with a discount above the amount staff may give: its payment waits for a second person.',
    to: { kind: 'chosen', who: 'Those who approve discounts at the branch (those for all branches when it has none), never the person who gave it' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'discount_decided',
    group: 'STAFF',
    label: 'Discount approved or rejected',
    audience: 'STAFF',
    when: 'A discount above the limit is approved (the payment can be taken) or rejected (the plan is cancelled).',
    to: { kind: 'chosen', who: 'The person who gave the discount' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'purchase_order_to_approve',
    group: 'STAFF',
    label: 'Purchase order to approve',
    audience: 'STAFF',
    when: 'Someone sends a purchase order for approval (above the amount that is approved as it is sent).',
    to: { kind: 'chosen', who: "Those who may approve it: the branch's approvers up to its limit, those for all branches above it (never the person who raised it)" },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'purchase_order_decided',
    group: 'STAFF',
    label: 'Purchase order approved or sent back',
    audience: 'STAFF',
    when: 'A purchase order someone raised is approved or sent back.',
    to: { kind: 'chosen', who: 'The person who raised it' },
    variables: STAFF,
    channels: staffNotice,
  },
  {
    key: 'staff_invite',
    group: 'STAFF',
    label: 'Invitation to StoryMaze',
    audience: 'STAFF',
    when: 'Someone is invited by email to work in StoryMaze (Staff → Invite by email), or to run a new franchise organisation (organization/invites.ts). Sent again with a new link when the invitation is resent.',
    to: person,
    variables: [
      v('name', 'Their name', 'Lata Iyer'),
      v('organization_name', 'Organisation', 'StoryMaze'),
      v('link', 'The invitation link (works once, for 7 days)', 'https://app.storymaze.in/invite'),
    ],
    channels: {
      email: {
        on: true,
        subject: "You're invited to {{organization_name}} on StoryMaze",
        body: "Hello {{name}},\n\nYou are invited to {{organization_name}} on StoryMaze, its library staff console. Open the link below and sign in with this email address (with Google, or with a sign-in link we email you) to accept: {{link}}\n\nThe link works once, for 7 days. If you weren't expecting this, you can ignore this email.",
      },
    },
  },
  {
    key: 'daily_summary',
    group: 'STAFF',
    label: 'Daily summary',
    audience: 'STAFF',
    when: 'At 11 am, to each member of staff whose daily summary is still unread in StoryMaze (once a day).',
    to: person,
    variables: [
      v('employee_name', 'Employee name', 'Lata'),
      v('branch_name', 'Their branches', 'StoryMaze Central'),
      v('date', 'Day', '18 Dec 2026'),
      v('summary', 'Summary', 'Waiting for you:\n- 2 leave requests to decide\n\nYesterday:\n- 12 books issued\n- 3 payments received, ₹4,200'),
      v('link', 'Link to open it', 'https://app.storymaze.in/admin'),
    ],
    channels: {
      email: {
        on: false,
        subject: '{{branch_name}}: your summary for {{date}}',
        body: 'Hello {{employee_name}},\n\nYour summary for {{date}} ({{branch_name}}) is still unread in StoryMaze:\n\n{{summary}}\n\nOpen StoryMaze for the details, and press "Got it" there once you have read it.',
      },
    },
  },

  // ---------------------------------------------------------------- vendors
  {
    key: 'purchase_order_vendor',
    group: 'VENDORS',
    label: 'Purchase order to the vendor',
    audience: 'VENDOR',
    when: 'Staff send an approved purchase order to its vendor by email (the order goes with it as a PDF).',
    to: { kind: 'chosen', who: 'The vendor (the email address on the vendor, or one typed when sending)' },
    variables: [
      v('vendor_name', 'Vendor name', 'Lotus Book Distributors'),
      v('order_number', 'Order number', 'PO-2026-00012'),
      v('order_total', 'Order total', '₹18,450'),
      v('expected_on', 'Wanted by', '24 Dec 2026'),
      v('delivery_address', 'Deliver to', 'StoryMaze Central, 12 MG Road, Bengaluru 560001'),
    ],
    channels: {
      email: {
        on: false,
        subject: 'Purchase order {{order_number}} from {{organization_name}}',
        body: 'Dear {{vendor_name}},\n\nPlease find attached our purchase order {{order_number}} for {{order_total}}. We would like it delivered by {{expected_on}} to:\n{{delivery_address}}\n\nPlease quote the order number on your delivery note and your bill.\n\nThank you,\n{{organization_name}}',
      },
    },
  },

  // ---------------------------------------------------------------- alerts
  {
    key: 'payments_stuck',
    group: 'ALERTS',
    label: 'Payments need a look',
    audience: 'STAFF',
    when: "Refunds or payment requests Razorpay hasn't confirmed for over a day (checked every night).",
    to: holders('payments.refund', 'Those who refund payments at the branch'),
    variables: STAFF,
    channels: { inApp: { on: true, required: true }, whatsapp: { on: true } },
  },
  {
    key: 'whatsapp_failing',
    group: 'ALERTS',
    label: 'WhatsApp messages failing',
    audience: 'STAFF',
    when: "5 or more of a branch's WhatsApp messages failed within a day (at most once a day; never on WhatsApp).",
    to: holders('messaging.manage', 'Those who manage WhatsApp at the branch'),
    variables: STAFF,
    channels: alert,
  },
  {
    key: 'email_failing',
    group: 'ALERTS',
    label: 'Emails failing',
    audience: 'STAFF',
    when: "5 or more of an organisation's emails failed within a day (at most once a day; never by email).",
    to: holders('config.manage', "Those who manage the organisation's settings"),
    variables: STAFF,
    channels: alert,
  },
];

/**
 * Every kind of in-app notice (core/notify.ts `Notice.kind`) and the event of the registry it belongs to. A notice's
 * kind is typed from this list, so a new kind does not compile until it is given an event here.
 */
export const NOTICE_KINDS = {
  'leave.approved': 'leave_decided',
  'leave.rejected': 'leave_decided',
  'leave.recorded': 'leave_changed',
  'leave.cancelled': 'leave_changed',
  'calendar.approved': 'calendar_decided',
  'calendar.rejected': 'calendar_decided',
  'correction.approved': 'attendance_changed',
  'correction.rejected': 'attendance_changed',
  'attendance.adjusted': 'attendance_changed',
  'payroll.approved': 'payroll_decided',
  'payroll.rejected': 'payroll_decided',
  'payslip.published': 'payslip_ready',
  'offer.released': 'letter_issued',
  'letter.issued': 'letter_issued',
  'offer.withdrawn': 'letter_withdrawn',
  'approval.waiting': 'approval_waiting',
  'approval.reminder': 'approval_waiting',
  'approval.escalated': 'approval_escalated',
  'resignation.submitted': 'resignation_submitted',
  'resignation.withdrawn': 'resignation_submitted',
  'resignation.ended': 'resignation_submitted',
  'resignation.accepted': 'resignation_accepted',
  'resignation.refused': 'resignation_accepted',
  'resignation.changed': 'resignation_accepted',
  'joining.submitted': 'joining_submitted',
  'interview.booked': 'interview_booked',
  'interview.cancelled': 'interview_booked',
  'offer.accepted': 'offer_answered',
  'offer.declined': 'offer_answered',
  'letter.withdrawn': 'letter_withdrawn',
  'document.verified': 'document_checked',
  'document.rejected': 'document_checked',
  'site.post.published': 'post_published',
  'review.action': 'review_action',
  'site.submission': 'website_enquiry',
  'refund.requested': 'refund_approval',
  'refund.approved': 'refund_decided',
  'refund.rejected': 'refund_decided',
  'refund.failed': 'refund_decided',
  'enquiry.new': 'enquiry_new',
  'enquiry.assigned': 'enquiry_follow_up',
  'enquiry.followUp': 'enquiry_follow_up',
  'cash.handover': 'cash_handover',
  'cash.handoverReceived': 'cash_handover_decided',
  'cash.handoverReturned': 'cash_handover_decided',
  'cash.difference': 'cash_difference',
  'cash.topup': 'cash_topup',
  'cash.topupReceived': 'cash_topup_decided',
  'cash.topupDeclined': 'cash_topup_decided',
  'cash.topupCancelled': 'cash_topup',
  'cash.held': 'cash_held',
  'tds.due': 'tds_due',
  'staffcash.given': 'staff_cash_given',
  'staffcash.requested': 'staff_cash_request',
  'staffcash.requestGiven': 'staff_cash_decided',
  'staffcash.requestDeclined': 'staff_cash_decided',
  'staffcash.declined': 'staff_cash_decided',
  'staffcash.cancelled': 'staff_cash_given',
  'expense.submitted': 'expense_submitted',
  'expense.approved': 'expense_decided',
  'expense.rejected': 'expense_decided',
  'expense.paid': 'expense_decided',
  'expense.billsDue': 'bills_due',
  'discount.toApprove': 'discount_to_approve',
  'discount.approved': 'discount_decided',
  'discount.rejected': 'discount_decided',
  'purchase.submitted': 'purchase_order_to_approve',
  'purchase.approved': 'purchase_order_decided',
  'purchase.sentBack': 'purchase_order_decided',
  'upkeep.reported': 'upkeep_reported',
  'upkeep.assigned': 'upkeep_assigned',
  'upkeep.reopened': 'upkeep_assigned',
  'upkeep.done': 'upkeep_done',
  'upkeep.overdue': 'upkeep_overdue',
  'upkeep.reportTaken': 'upkeep_report_answered',
  'upkeep.setAside': 'upkeep_report_answered',
  'upkeep.comment': 'upkeep_comment',
  'upkeep.held': 'upkeep_comment',
  'upkeep.unattested': 'upkeep_unattested',
  'upkeep.escalated': 'upkeep_escalated',
  'checklist.missed': 'checklist_missed',
  'checklist.due': 'checklist_due',
  'checklist.toReview': 'checklist_to_review',
  'checklist.sentBack': 'checklist_sent_back',
  'kiosk.quiet': 'kiosk_quiet',
  'kiosk.scanRefused': 'kiosk_scan_refused',
  'circular.published': 'circular_published',
  'circular.reminder': 'circular_reminder',
  'asset.handedOut': 'asset_handed',
  'asset.returned': 'asset_handed',
  'asset.expiring': 'asset_expiring',
  'payments.stuck': 'payments_stuck',
  'whatsapp.failing': 'whatsapp_failing',
  'email.failing': 'email_failing',
  'birthday.staff': 'birthday_staff',
  'partner.renewalDue': 'partner_renewal',
  'partner.lapsed': 'partner_renewal',
  'stock.low': 'stock_low',
  'incident.reported': 'incident_reported',
  'incident.assigned': 'incident_assigned',
  'incident.action': 'incident_assigned',
  'printkit.new': 'printkit_new',
} as const;

export type NoticeKind = keyof typeof NOTICE_KINDS;

const BY_KEY = new Map(NOTIFY_EVENTS.map((e) => [e.key, e]));

/** The registry's event for a key (undefined: not in the registry). */
export const notifyEvent = (key: string): NotifyEvent | undefined => BY_KEY.get(key);

/** The event an in-app notice kind belongs to. */
export const eventOfKind = (kind: NoticeKind): NotifyEvent => BY_KEY.get(NOTICE_KINDS[kind])!;

/** The notice kinds an event covers. */
export const kindsOf = (key: string): NoticeKind[] => (Object.keys(NOTICE_KINDS) as NoticeKind[]).filter((k) => NOTICE_KINDS[k] === key);

/** Who gets an event, in plain words. */
export function recipientsText(to: Recipients): string {
  if (to.kind === 'member') return 'The member (a child’s guardian when the child has no contact details)';
  if (to.kind === 'person') return 'The staff member it is about';
  return to.who;
}

/** The events an organization can switch and reword (everything but the shared WhatsApp staff template). */
export const SETTABLE_EVENTS = NOTIFY_EVENTS.filter((e) => !e.templateOnly);
export const SETTABLE_KEYS = SETTABLE_EVENTS.map((e) => e.key) as [string, ...string[]];

/** Placeholders in a text, in order of first use. */
export function placeholders(text: string): string[] {
  const seen: string[] = [];
  for (const m of text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)) if (!seen.includes(m[1])) seen.push(m[1]);
  return seen;
}

/** Values every email can use besides its event's own: the organization's name, and the branch's when there is one. */
export const EMAIL_COMMON: EventVariable[] = [v('organization_name', 'Organisation name', 'StoryMaze'), v('branch_name', 'Branch name', 'StoryMaze Central')];

/** The values an event's email may use: its own and the common ones. */
export function emailVariables(e: NotifyEvent): EventVariable[] {
  const own = new Set(e.variables.map((x) => x.key));
  return [...e.variables, ...EMAIL_COMMON.filter((x) => !own.has(x.key))];
}
