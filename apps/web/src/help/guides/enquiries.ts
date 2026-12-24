import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'enquiries',
  title: 'Enquiries and refer a friend',
  summary:
    'Keep every person who asks about joining in one list per branch, wherever they came from: a walk-in, a call, the website, a member’s referral link, or a Facebook or Instagram lead form. Follow each one up until they join or say no, make them a member in one step, and see how many join from each source and for each member of staff.',
  where: 'Members & enquiries → Enquiries; Members & enquiries → Enquiries → Enquiries overview; Settings → Master Control → Enquiry settings; Settings → Master Control → Facebook leads',
  roles: [...COUNTER, 'SUPER_ADMIN'],
  routes: [paths.adminEnquiries, paths.adminEnquiriesOverview, paths.adminSettingsEnquiries, paths.adminSettingsEnquiryLists, paths.adminFacebookLeads],
  module: 'enquiries',
  tasks: [
    {
      title: 'Add an enquiry',
      steps: [
        'Open Members & enquiries → Enquiries and press "Add an enquiry".',
        'Type their name and mobile number (or an email address), choose where they heard of the library, and who would read: children, adults, or both. Choose the plan they asked about if they did.',
        'For a referral, choose "Referral" and type the referring member’s membership number from their card.',
        'Choose who follows it up (they get a notification) and, if you like, the day to call them back.',
        'Press "Add an enquiry". If someone with that number already has an open enquiry, or is already a member, the form says so: open theirs instead, or press "Add it anyway".',
      ],
    },
    {
      title: 'Follow up the day’s enquiries',
      steps: [
        'Open Members & enquiries → Enquiries and choose "Due today": every follow-up set for today, and the latest 300 left from earlier days, marked Overdue. Older ones still show on their enquiries, under Open.',
        'Tick "Only mine" to see only those given to you. Each morning the person who follows an enquiry up (or, with nobody named, everyone who follows up the branch’s enquiries) gets a notification for each one due.',
        'Open the enquiry, call or message them, then press Done beside the follow-up. Say what came of it and, if needed, the day of the next one.',
        'A new enquiry becomes "Contacted" by itself when its first follow-up is done.',
      ],
    },
    {
      title: 'Move an enquiry along',
      steps: [
        'On the enquiry’s page, under "Where it stands": "Mark contacted" once you have spoken to them, or "Book a visit" with the day they are coming (it becomes a follow-up for that day).',
        'If they won’t join, press "They didn’t join" and choose why: the price, the distance, no reply, another library, no longer interested, or something else. Its follow-ups close.',
        'If they come back later, press "Open it again".',
        '"Change details" corrects their name, number, plan or notes, or gives the enquiry to someone else.',
      ],
    },
    {
      title: 'Make them a member',
      steps: [
        'On the enquiry’s page press "Make them a member". The member form opens with their name, number and email filled in.',
        'Add the date of birth (and anything else), then press "Register member". The new member is linked to the enquiry, which is marked Joined, and its follow-ups close.',
        'If they already joined another way (at the desk or in the member app), press "Link a member who joined" and find them instead.',
        'Linked the wrong person? Press "Unlink the member". This isn’t possible once the member who referred them has been given their reward.',
      ],
    },
    {
      title: 'Take in the website’s enquiries',
      steps: [
        'A membership enquiry from the website arrives under Members & enquiries → Enquiries → Submissions. Open it and press "Make an enquiry" (shown while Enquiries is on at the branch it was sent to): it is added under Enquiries at its branch, or to the open enquiry with the same number, even at another branch, which is told. The submission is marked handled.',
        'To have them arrive under Enquiries by themselves, an Owner switches on "Website membership enquiries become enquiries by themselves" in Settings → Master Control → Enquiry settings, for the organisation or for one branch.',
      ],
    },
    {
      title: 'Refer a friend',
      steps: [
        'Every member with an active membership finds their own invitation link and QR code in the member area, under Profile → Invite a friend.',
        'A friend who opens it leaves their name and number on the website. An enquiry is added at the branch they choose, showing who referred them, and the branch’s staff are told.',
        'When the friend joins (made a member from that enquiry) and makes their first payment, the referrer gets the reward of their own branch (where they are a member) once: an amount off their next plan, or extra days on it. It is taken off, or added, when that plan is paid, online or at the counter.',
        'An Owner sets the reward in Settings → Master Control → Enquiry settings: no reward, an amount off, or extra days, for the organisation or for one branch.',
      ],
    },
    {
      title: 'See how enquiries turn out',
      steps: [
        'Open Members & enquiries → Enquiries → Enquiries overview and choose the period and the branch (or every branch using Enquiries, with access to all of them).',
        'The figures show how many came in, joined, didn’t join and are still open, and the share that joined, for each source and for each member of staff.',
      ],
    },
    {
      title: 'Connect Facebook and Instagram lead ads (Super Admins)',
      steps: [
        'Open Settings → Master Control → Facebook leads. Type the Facebook page’s id and paste its access token and the Meta app’s secret; choose a verify token.',
        'Press "Check with Facebook" to list the page’s lead forms, and choose the branch for each one (and a branch for any other form).',
        'Copy the callback address into the Meta app’s webhook settings, with the same verify token, and subscribe the page to “leadgen”.',
        'Tick "Take in new leads" and press Save. Each new lead becomes an enquiry at its form’s branch. One that couldn’t be fetched shows under Recent leads with "Try again".',
      ],
    },
  ],
  flows: [
    flow(
      'An enquiry from first contact to member',
      start('Someone asks about joining', WHO.anyone),
      step('The enquiry is added (by staff, the website, a referral link or a lead form)', WHO.counter),
      step('Follow-ups are due and reminded each morning', WHO.stories),
      ask('Do they join?', { label: 'No', text: 'Marked "didn’t join" with the reason; its follow-ups close' }, { yes: 'Yes' }),
      step('"Make them a member": the member form opens filled in', WHO.counter),
      step('Their first payment gives the referrer’s reward, once', WHO.stories),
      end('Joined, and counted in the overview'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s enquiries and follow-ups, each with its branch. To add an enquiry, choose its branch first.',
    'Where people heard of the library and the reasons an enquiry is lost are kept in Settings → Master Control → Enquiry lists.',
    'An enquiry needs a mobile number or an email address, so someone can get back to them.',
    'The same number asking again (on the website, through a referral link or a lead form) is added to their open enquiry, with a note, instead of making a new one.',
    'Enquiries is switched on per branch in Master Control → Modules. While it is off, its pages, the member area’s invitation and the referral page are hidden, and nothing comes in.',
    'The page tokens and secrets are kept sealed: once saved they are never shown again, only whether one is saved.',
  ],
};
