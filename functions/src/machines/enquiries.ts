import { StateMachine } from '../core/stateMachine.js';

export const ENQUIRY_STATUSES = ['NEW', 'CONTACTED', 'VISIT_BOOKED', 'JOINED', 'LOST'] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

/** Someone who may join the library, at one branch (enquiries/; docs/ENQUIRIES.md). */
export const enquiryMachine = new StateMachine<EnquiryStatus>({
  name: 'enquiry',
  title: 'enquiry',
  collection: 'orgs/{orgId}/enquiries',
  summary:
    'Someone who may join, at one branch: added at the counter, or taken in from the website, a referral link or a Facebook or Instagram lead form. ' +
    'Followed up until they join (made into a member, or linked to one who signed up) or are lost, with a reason. A lost enquiry can be opened again.',
  states: { NEW: 'new, nobody has spoken to them yet', CONTACTED: 'contacted', VISIT_BOOKED: 'booked to visit the branch', JOINED: 'joined (linked to a member)', LOST: 'lost, with a reason' },
  initial: ['NEW'],
  transitions: [
    { from: 'NEW', to: 'CONTACTED', note: 'Staff have spoken to them (or a follow-up was done).', permission: 'enquiries.manage', action: ['enquiry.status', 'enquiry.followUpDone'] },
    { from: 'NEW', to: 'VISIT_BOOKED', note: 'A visit to the branch is booked.', permission: 'enquiries.manage', action: 'enquiry.status' },
    { from: 'CONTACTED', to: 'VISIT_BOOKED', note: 'A visit to the branch is booked.', permission: 'enquiries.manage', action: 'enquiry.status' },
    { from: 'VISIT_BOOKED', to: 'CONTACTED', note: 'The visit did not happen: back to calling them.', permission: 'enquiries.manage', action: 'enquiry.status' },
    ...(['NEW', 'CONTACTED', 'VISIT_BOOKED', 'LOST'] as const).map((from) => ({
      from,
      to: 'JOINED' as const,
      note: 'Made into a member at the counter, or linked to a member who signed up.',
      permission: ['enquiries.manage', 'members.manage'] as const,
      action: ['enquiry.convert', 'enquiry.linkMember'],
    })),
    ...(['NEW', 'CONTACTED', 'VISIT_BOOKED'] as const).map((from) => ({
      from,
      to: 'LOST' as const,
      note: 'They will not join: the reason is kept for the overview.',
      permission: 'enquiries.manage' as const,
      action: 'enquiry.status',
    })),
    { from: 'LOST', to: 'CONTACTED', note: 'Opened again: they came back.', permission: 'enquiries.manage', action: 'enquiry.status' },
    {
      from: 'JOINED',
      to: 'CONTACTED',
      note: 'The member was linked by mistake: unlinked again (never once the referrer’s reward was given).',
      permission: ['enquiries.manage', 'members.manage'],
      action: 'enquiry.unlinkMember',
    },
  ],
});

export const FOLLOW_UP_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

/** A call or visit to make about an enquiry by a day, shown on the day's list and reminded that morning. */
export const followUpMachine = new StateMachine<FollowUpStatus>({
  name: 'enquiryFollowUp',
  title: 'follow-up',
  collection: 'orgs/{orgId}/enquiryFollowUps',
  summary:
    "Something to do about an enquiry by a day: on the branch's “Due today” list from that day (overdue after it), and its owner is reminded that morning. " +
    'Done with what came of it; cancelled when the enquiry joins or is lost.',
  states: { OPEN: 'to do', DONE: 'done', CANCELLED: 'cancelled (the enquiry joined or was lost)' },
  initial: ['OPEN'],
  transitions: [
    { from: 'OPEN', to: 'DONE', note: 'Done, with what came of it.', permission: 'enquiries.manage', action: 'enquiry.followUpDone' },
    {
      from: 'OPEN',
      to: 'CANCELLED',
      note: 'The enquiry joined or was lost, so nothing is left to follow up.',
      permission: ['enquiries.manage', 'members.manage'],
      action: ['enquiry.status', 'enquiry.convert', 'enquiry.linkMember'],
    },
  ],
});

export const META_LEAD_STATUSES = ['RECEIVED', 'DONE', 'FAILED'] as const;
export type MetaLeadStatus = (typeof META_LEAD_STATUSES)[number];

/** A lead from a Facebook or Instagram lead form, as Meta's webhook announced it (enquiries/meta.ts). */
export const metaLeadMachine = new StateMachine<MetaLeadStatus>({
  name: 'metaLead',
  title: 'lead',
  collection: 'orgs/{orgId}/metaLeads',
  summary:
    "A lead Meta's webhook announced (only its id comes in the call). Kept first, so a second delivery of the same lead does nothing; its answers are then " +
    'fetched from Facebook after the commit and made into an enquiry at the branch its form is mapped to. Fetching is tried again a few times over some hours, then it fails and waits for a Super Admin.',
  states: { RECEIVED: 'waiting to be fetched from Facebook', DONE: 'made into an enquiry', FAILED: 'could not be fetched or placed' },
  initial: ['RECEIVED'],
  transitions: [
    { from: 'RECEIVED', to: 'DONE', note: "Fetched, and made into an enquiry (or added to the person's open one).", by: ['system'] },
    { from: 'RECEIVED', to: 'FAILED', note: 'Its tries ran out: Facebook refused it, or its form has no branch.', by: ['system'] },
    { from: 'FAILED', to: 'RECEIVED', note: 'A Super Admin tries it again (after mapping its form, say).', action: 'config.metaLeadRetry' },
  ],
});

export const REFERRAL_REWARD_STATUSES = ['AVAILABLE', 'USED'] as const;
export type ReferralRewardStatus = (typeof REFERRAL_REWARD_STATUSES)[number];

/** A referrer's reward for a friend who joined and paid (billing/referrals.ts). */
export const referralRewardMachine = new StateMachine<ReferralRewardStatus>({
  name: 'referralReward',
  title: 'referral reward',
  collection: 'orgs/{orgId}/referralRewards',
  summary:
    "Given once, when a referred friend's first payment is recorded (one per friend: the friend's member id is its id), under the rule in effect when the friend joined. " +
    "It comes off the referrer's next plan (a new term or a renewal, not an upgrade): a fixed amount off the price, or extra days at its end. Used when that plan is paid.",
  states: { AVAILABLE: "waiting for the referrer's next plan", USED: 'used on a plan that was paid' },
  initial: ['AVAILABLE'],
  transitions: [
    {
      from: 'AVAILABLE',
      to: 'USED',
      note: 'The plan it came off was paid (at the counter or online).',
      permission: 'payments.recordOffline',
      by: ['member', 'system'],
      action: ['payment.recordOffline', 'payment.online'],
    },
  ],
});
