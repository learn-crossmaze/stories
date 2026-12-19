/**
 * Staff console strings for leave policies, a branch's own calendar, short leave and comp-off (docs/HRMS.md §8, §9;
 * docs/DECISIONS.md D60–D63).
 */
import type { CalendarKind } from '../data/attendance';
import type { Weekday } from '../data/attendance';
import type { Accrual } from '../data/leave';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** '2 h', '1 h 30 min', '45 min'. */
export const hoursLabel = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`);

export const lr = {
  // ---- Leave policies (Master control → Leave policies)
  navPolicies: 'Leave policies',
  policiesIntro:
    'A leave policy says which leave a job title gets and on what terms, its working week, and its rules for late marks, short leave, the sandwich rule and comp-off. Each person follows their job title’s policy unless HR picks another for them.',
  notSetUp: 'Everyone follows the Standard policy: every leave type on its own terms, the branch’s weekly offs, and none of the newer rules. Set it up to see it here and change it.',
  setUp: 'Set up the Standard policy',
  setUpDone: 'The Standard policy is set up and is the default. Nobody’s leave changed.',
  setUpNothing: 'The Standard policy was already set up.',
  newPolicy: 'New policy',
  editPolicy: (name: string) => `Change ${name}`,
  archivePolicy: 'Archive',
  archiveTitle: (name: string) => `Archive ${name}?`,
  archiveBody: 'Nobody can be given this policy any more. Job titles and people must follow another first.',
  archived: 'Archived',
  colPolicy: 'Policy',
  colRules: 'Rules',
  colFollowed: 'Followed by',
  standardName: 'Standard',
  isDefault: 'Default',
  waitingFrom: (month: string) => `Changes saved: they apply from ${month}.`,
  savedFrom: (month: string | null) => (month ? `Saved. The changes apply from ${month}; this month keeps the rules it started with.` : 'Saved.'),
  noPolicies: 'No leave policies yet.',
  summary: (r: { otherTypes: boolean; types: number; late: boolean; shortLeave: boolean; sandwich: boolean; compOff: boolean }) =>
    [
      r.types ? plural(r.types, 'leave type') + ' with own terms' : '',
      r.otherTypes ? 'other types as set' : 'only the types named',
      r.late ? 'late marks' : '',
      r.shortLeave ? 'short leave' : '',
      r.sandwich ? 'sandwich rule' : '',
      r.compOff ? 'comp-off' : '',
    ]
      .filter(Boolean)
      .join(' · '),
  jobTitlesTitle: 'Which policy each job title follows',
  jobTitleCount: (n: number) => plural(n, 'job title'),
  jobTitlesIntro: 'A change applies from next month: this month and the months before keep the policy they started with. HR can still pick a policy for one person on their profile.',
  defaultPolicy: 'Default policy (job titles with none of their own)',
  followDefault: 'Follow the default',
  colJobTitle: 'Job title',
  jobTitleSaved: (title: string) => `${title}: saved. It applies from next month; this month keeps the policy it started with.`,
  noJobTitles: 'No job titles yet. Add them under Job settings.',

  // ---- The policy form
  policyName: 'Name',
  sectionTypes: 'Leave types',
  typesHint: 'Tick a type to give it this policy’s own terms. Leave a box empty to use the leave type’s own setting.',
  otherTypes: 'Also offer the organization’s other leave types, on their own terms',
  include: (name: string) => `Own terms for ${name}`,
  yearlyQuota: 'Days a year',
  accrual: 'Credited',
  accruals: { MONTHLY: 'Each month', YEARLY: 'Each January', AFTER_PROBATION: 'After probation', MANUAL: 'By HR, by hand' } as Record<Accrual, string>,
  typesOwn: 'As the leave type',
  carryMax: 'Carry forward at most',
  encashable: 'Unused days can be paid out',
  probationMonths: 'Probation (months)',
  probationHint: 'Types credited after probation get nothing until it ends, then the share of the year left.',
  sectionWeek: 'Working week',
  branchWeek: 'Use each branch’s weekly offs',
  weeklyOffs: 'Weekly days off',
  weekdays: { MON: 'Monday', TUE: 'Tuesday', WED: 'Wednesday', THU: 'Thursday', FRI: 'Friday', SAT: 'Saturday', SUN: 'Sunday' } as Record<Weekday, string>,
  saturdaysOff: 'Saturdays off as well',
  saturday: (n: number) => ['First', 'Second', 'Third', 'Fourth', 'Fifth'][n - 1] ?? String(n),
  weekHint: 'A person’s own weekly offs (set with their shift) still come first.',
  sectionLate: 'Late marks',
  lateOn: 'Take half a day’s pay for late marks beyond an allowance',
  lateAllowed: 'Late marks a month that cost nothing',
  lateEvery: 'Then half a day for every this many',
  lateHint: (allowed: number, every: number) =>
    every === 1 ? `The ${ordinal(allowed + 1)} late mark of a month and each one after it take half a day’s pay.` : `After ${allowed} free, every ${ordinal(every)} late mark takes half a day’s pay.`,
  sectionShort: 'Short leave',
  shortOn: 'Allow short leave (a few hours away, asked for and approved like leave)',
  shortMax: 'Longest short leave (minutes)',
  shortPerMonth: 'Times a month',
  sectionSandwich: 'Sandwich rule',
  sandwichOn: 'Count weekly offs and holidays between two days of leave as leave',
  sandwichHint: 'Applied when leave is asked for, also across two requests; only full days of leave count.',
  sectionCompOff: 'Comp-off',
  compOffOn: 'Give a comp-off day for working on a weekly off or a holiday',
  compOffDays: 'It expires after (days)',
  compOffHint: 'At the latest on 31 December of the year it was earned.',
  changeNote: 'Changes to a policy in use apply from next month. What was credited and finalized stays as it was.',

  // ---- A person's policy (employee profile → Leave)
  policyLine: (name: string, how: 'OWN' | 'JOB_TITLE' | 'DEFAULT') =>
    `Leave policy: ${name} (${how === 'OWN' ? 'picked for this person' : how === 'JOB_TITLE' ? 'their job title’s' : 'the default'})`,
  changePolicy: 'Change leave policy',
  assignTitle: (name: string) => `Leave policy for ${name}`,
  assignFollow: 'Follow their job title’s policy',
  assignHint: 'Applies from next month: this month and the months before keep the policy they started with.',
  assignSaved: 'Leave policy changed. It applies from next month.',
  policyFromNext: (name: string) => `From next month: ${name}`,

  // ---- The branch calendar (People → Holiday calendar)
  navCalendar: 'Holiday calendar',
  calendarIntro:
    'The year at one branch: the organization’s holidays and the branch’s own changes. A branch manager asks for a holiday, an extra working day or a half day; HR approves it. Attendance and leave then count it.',
  branch: 'Branch',
  year: 'Year',
  calendarTitle: (branch: string, year: string) => `${branch}, ${year}`,
  colDate: 'Date',
  colDay: 'Day',
  colWhat: 'What',
  colReason: 'Reason',
  colStatus: 'Status',
  colAskedBy: 'Asked by',
  orgHoliday: 'Holiday (whole organization)',
  kinds: { HOLIDAY: 'Holiday', WORKING_DAY: 'Working day', HALF_DAY: 'Half day' } as Record<CalendarKind, string>,
  kindHints: {
    HOLIDAY: 'The branch is closed: a paid day off for everyone there.',
    WORKING_DAY: 'A weekly off or holiday becomes a normal working day.',
    HALF_DAY: 'Half the day’s hours make a full day; the other half is paid.',
  } as Record<CalendarKind, string>,
  calendarEmpty: 'No holidays or changes this year yet.',
  askChange: 'Ask for a change',
  askTitle: (branch: string) => `Ask for a change at ${branch}`,
  askDone: 'Asked. HR will approve or reject it.',
  requestsTitle: 'Requests',
  requestsEmpty: 'No requests for this branch this year.',
  requestStatus: { PENDING: 'Waiting', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Withdrawn' } as Record<string, string>,
  approve: 'Approve',
  reject: 'Reject',
  approveFor: (date: string) => `Approve the change on ${date}`,
  rejectFor: (date: string) => `Reject the change on ${date}`,
  rejectTitle: (date: string) => `Reject the change on ${date}?`,
  rejectBody: 'Say why, so the branch knows.',
  withdraw: 'Withdraw',
  undo: 'Undo',
  withdrawTitle: (date: string) => `Withdraw the change on ${date}?`,
  undoTitle: (date: string) => `Undo the approved change on ${date}?`,
  undoBody: 'It leaves the branch’s calendar. Attendance and leave count the day as before.',
  calendarSheet: (year: string) => `Calendar ${year}`,
  exportWhat: (branch: string, year: string) => `Holiday calendar · ${branch} · ${year}`,

  // ---- Short leave
  shortLeave: 'Short leave',
  askShort: 'Ask for short leave',
  askShortFor: (name: string) => `Short leave for ${name}`,
  shortDate: 'Day',
  shortFrom: 'From',
  shortMinutes: 'For how long (minutes)',
  shortMinutesHint: (max: number, perMonth: number) => `At most ${hoursLabel(max)}, ${plural(perMonth, 'time')} a month.`,
  shortDone: 'Asked. It waits for approval.',
  shortEmpty: 'No short leave yet.',
  shortWaitingEmpty: 'No short leave waiting.',
  shortLine: (date: string, from: string, minutes: number) => `${date}, from ${from}, ${hoursLabel(minutes)}`,
  noShort: 'Your leave policy has no short leave.',
  cancelShort: 'Cancel',
  cancelShortTitle: (date: string) => `Cancel short leave on ${date}?`,
  approveShort: (name: string) => `Approve ${name}’s short leave`,
  rejectShort: (name: string) => `Reject ${name}’s short leave`,
  rejectShortTitle: (name: string) => `Reject ${name}’s short leave?`,

  // ---- Comp-off
  compOff: 'Comp-off',
  askCompOff: 'Ask for a comp-off',
  askCompOffFor: (name: string) => `Comp-off for ${name}`,
  compOffDate: 'The day you worked',
  compOffDateHint: 'A weekly off or a holiday on which you checked in and out.',
  compOffDone: (days: number, expires: string) => `Asked for ${days === 0.5 ? 'half a day' : plural(days, 'day')}. Once approved, it can be used until ${expires}.`,
  compOffEmpty: 'No comp-off yet.',
  compOffWaitingEmpty: 'No comp-off waiting.',
  compOffDaysEmpty: 'No comp-off days to use.',
  compOffLine: (date: string, dayOff: 'WEEKLY_OFF' | 'HOLIDAY', days: number) => `${date} (${dayOff === 'HOLIDAY' ? 'holiday' : 'weekly off'}), ${days === 0.5 ? 'half a day' : plural(days, 'day')}`,
  expiresOn: (date: string) => `Use by ${date}`,
  lapsed: (days: number) => `${days === 0.5 ? 'Half a day' : plural(days, 'day')} expired unused`,
  compOffStatus: { PENDING: 'Waiting', APPROVED: 'Given', REJECTED: 'Rejected', CANCELLED: 'Withdrawn', EXPIRED: 'Expired' } as Record<string, string>,
  noCompOff: 'Your leave policy has no comp-off.',
  withdrawCompOff: 'Withdraw',
  approveCompOff: (name: string) => `Approve ${name}’s comp-off`,
  rejectCompOff: (name: string) => `Reject ${name}’s comp-off`,
  rejectCompOffTitle: (name: string) => `Reject ${name}’s comp-off?`,
  compOffGiven: 'Comp-off days to use',
  tabShort: 'Short leave',
  tabCompOff: 'Comp-off',
  colPerson: 'Person',
  colWhen: 'When',
};

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${s}`;
}
