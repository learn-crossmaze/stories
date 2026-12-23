import { describe, expect, it } from 'vitest';

import { applyLateRule } from '../../src/hr/attendance.js';
import { atIST, evaluateDay, summarize } from '../../src/hr/attendanceRules.js';
import { DEFAULT_LEAVE_TYPES } from '../../src/hr/leaveRules.js';
import {
  allocateCompOff,
  choosePolicy,
  COMP_OFF_TYPE,
  compOffExpiry,
  compOffTakings,
  dayKind,
  factsIn,
  isWeeklyOff,
  keepBefore,
  latePenalties,
  nextMonth,
  type PersonPolicyFacts,
  type PolicyRules,
  requestDays,
  rulesIn,
  standardPolicy,
  standardRules,
  typeUnder,
  withChange,
  workWeek,
} from '../../src/hr/policyRules.js';

const rules = (over: Partial<PolicyRules> = {}): PolicyRules => ({ ...standardRules(), ...over });
const casual = DEFAULT_LEAVE_TYPES.casual;

describe('leave policies', () => {
  it('start with the standard policy, which is what StoryMaze did before policies', () => {
    const std = standardPolicy();
    expect(rulesIn(std, '2026-12')).toEqual(standardRules());
    // Every type on its own terms; comp-off is not offered.
    expect(typeUnder(std.versions[0].rules, 'casual', casual)).toMatchObject({ annualQuota: casual.annualQuota, accrual: casual.accrual, encashable: false });
    expect(typeUnder(std.versions[0].rules, COMP_OFF_TYPE, DEFAULT_LEAVE_TYPES.compoff)).toBeNull();
  });

  it("offer a type on the policy's own terms, or not at all when other types are off", () => {
    const r = rules({ types: { casual: { annualQuota: 6, accrual: 'AFTER_PROBATION', carryForwardMax: null, encashable: true } }, otherTypes: false });
    expect(typeUnder(r, 'casual', casual)).toMatchObject({ annualQuota: 6, accrual: 'AFTER_PROBATION', carryForwardMax: casual.carryForwardMax, encashable: true });
    expect(typeUnder(r, 'sick', DEFAULT_LEAVE_TYPES.sick)).toBeNull();
    expect(typeUnder({ ...r, otherTypes: true }, 'sick', DEFAULT_LEAVE_TYPES.sick)).toMatchObject({ annualQuota: DEFAULT_LEAVE_TYPES.sick.annualQuota });
    expect(typeUnder({ ...r, compOffDays: 30 }, COMP_OFF_TYPE, DEFAULT_LEAVE_TYPES.compoff)).not.toBeNull();
  });

  it('change from the next month, never the month already running or the past', () => {
    expect(nextMonth('2026-12')).toBe('2027-01');
    const first = standardPolicy().versions;
    const changed = withChange(first, rules({ sandwich: true }), '2026-12');
    expect(changed.map((v) => v.from)).toEqual([null, '2027-01']);
    expect(rulesIn({ versions: changed }, '2026-12').sandwich).toBe(false);
    expect(rulesIn({ versions: changed }, '2027-01').sandwich).toBe(true);
    expect(rulesIn({ versions: changed }, '2027-06').sandwich).toBe(true);
    // A second change before then replaces the waiting version, not the one in effect.
    const again = withChange(changed, rules({ sandwich: false, compOffDays: 30 }), '2026-12');
    expect(again.map((v) => v.from)).toEqual([null, '2027-01']);
    expect(rulesIn({ versions: again }, '2027-01')).toMatchObject({ sandwich: false, compOffDays: 30 });
  });

  it('have their own working week, which a person’s own weekly offs replace', () => {
    const r = rules({ weeklyOffs: ['SUN'], saturdaysOff: [2, 4] });
    const week = workWeek(null, r, ['MON']);
    expect(isWeeklyOff(week, '2026-12-06')).toBe(true); // a Sunday
    expect(isWeeklyOff(week, '2026-12-05')).toBe(false); // the first Saturday
    expect(isWeeklyOff(week, '2026-12-12')).toBe(true); // the second
    expect(isWeeklyOff(week, '2026-12-26')).toBe(true); // the fourth
    expect(isWeeklyOff(week, '2026-12-07')).toBe(false); // the branch's Monday is not the policy's
    expect(workWeek(null, rules(), ['MON']).offs).toEqual(['MON']);
    expect(workWeek(['TUE'], r, ['MON'])).toEqual({ offs: ['TUE'], saturdaysOff: [] });
  });
});

describe("a branch's calendar", () => {
  it('turns a day into a holiday, a working day or a half working day', () => {
    expect(dayKind(false, false, null)).toEqual({ weeklyOff: false, holiday: false, halfDay: false });
    expect(dayKind(false, true, null)).toEqual({ weeklyOff: false, holiday: true, halfDay: false });
    expect(dayKind(false, false, 'HOLIDAY')).toEqual({ weeklyOff: false, holiday: true, halfDay: false });
    expect(dayKind(true, true, 'WORKING_DAY')).toEqual({ weeklyOff: false, holiday: false, halfDay: false });
    expect(dayKind(true, false, 'HALF_DAY')).toEqual({ weeklyOff: false, holiday: false, halfDay: true });
  });
});

describe('late marks beyond the allowance', () => {
  const lates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];

  it('cost nothing without a rule or within the allowance', () => {
    expect(latePenalties(lates, null).size).toBe(0);
    expect(latePenalties(lates.slice(0, 3), { allowed: 3, every: 1 }).size).toBe(0);
  });

  it('take half a day for each further one, or every N further ones', () => {
    expect([...latePenalties(lates, { allowed: 3, every: 1 }).keys()]).toEqual(['2026-12-04', '2026-12-07', '2026-12-08']);
    const everyThird = latePenalties([...lates].reverse(), { allowed: 0, every: 3 });
    expect([...everyThird.entries()]).toEqual([
      ['2026-12-03', { n: 3 }],
      ['2026-12-08', { n: 6 }],
    ]);
  });
});

describe('days a leave request uses', () => {
  // December 2026: the 5th and 6th are a Saturday and Sunday, the 12th and 13th too.
  const weekend = (d: string) => ['2026-12-05', '2026-12-06', '2026-12-12', '2026-12-13'].includes(d);

  it('count working days only, without the sandwich rule', () => {
    expect(requestDays({ from: '2026-12-04', to: '2026-12-07', isOff: weekend, halfDay: false, sandwich: false })).toEqual({ dates: ['2026-12-04', '2026-12-07'], days: 2, sandwich: [] });
  });

  it('count the weekend between two days of leave with the sandwich rule', () => {
    const r = requestDays({ from: '2026-12-04', to: '2026-12-07', isOff: weekend, halfDay: false, sandwich: true });
    expect(r).toEqual({ dates: ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'], days: 4, sandwich: ['2026-12-05', '2026-12-06'] });
  });

  it('count it across two requests, once', () => {
    const friday = (d: string) => d === '2026-12-04';
    const monday = requestDays({ from: '2026-12-07', to: '2026-12-07', isOff: weekend, halfDay: false, sandwich: true, otherLeave: friday });
    expect(monday.sandwich).toEqual(['2026-12-05', '2026-12-06']);
    expect(monday.days).toBe(3);
    // The weekend already in the other request is not counted again.
    const held = (d: string) => d === '2026-12-04' || weekend(d);
    expect(requestDays({ from: '2026-12-07', to: '2026-12-07', isOff: weekend, halfDay: false, sandwich: true, otherLeave: held }).days).toBe(1);
  });

  it('leave a weekend alone when only one side is leave, or for half a day', () => {
    expect(requestDays({ from: '2026-12-07', to: '2026-12-07', isOff: weekend, halfDay: false, sandwich: true }).days).toBe(1);
    expect(requestDays({ from: '2026-12-04', to: '2026-12-04', isOff: weekend, halfDay: true, sandwich: true })).toEqual({ dates: ['2026-12-04'], days: 0.5, sandwich: [] });
  });

  it('count a half working day as half', () => {
    const half = (d: string) => d === '2026-12-08';
    expect(requestDays({ from: '2026-12-07', to: '2026-12-09', isOff: weekend, halfWorking: half, halfDay: false, sandwich: false }).days).toBe(2.5);
  });

  it('never reach into another year', () => {
    const newYear = (d: string) => d === '2026-12-31' || d === '2027-01-01';
    const r = requestDays({ from: '2026-12-30', to: '2027-01-02', isOff: newYear, halfDay: false, sandwich: true });
    // The run is in two years: not added.
    expect(r.sandwich).toEqual([]);
  });
});

describe('comp-off', () => {
  it('expires after the policy’s days, and at the latest at the end of its year', () => {
    expect(compOffExpiry('2026-03-01', 30)).toBe('2026-03-31');
    expect(compOffExpiry('2026-12-20', 30)).toBe('2026-12-31');
  });

  it('uses the comp-off that expires first among those not yet expired on each day', () => {
    const a = { id: 'a', expiresOn: '2026-12-05', days: 1 };
    const b = { id: 'b', expiresOn: '2026-12-20', days: 1 };
    // Leave on the 15th and 16th: A has expired by then, so only B covers one of the two days.
    const late = allocateCompOff(
      [a, b],
      [
        { date: '2026-12-15', days: 1 },
        { date: '2026-12-16', days: 1 },
      ],
    );
    expect(late.short).toEqual([{ date: '2026-12-16', days: 1 }]);
    expect(late.used.get('a')).toBe(0);
    // Leave on the 3rd and the 15th: A covers the 3rd, B the 15th.
    const fits = allocateCompOff(
      [b, a],
      [
        { date: '2026-12-15', days: 1 },
        { date: '2026-12-03', days: 1 },
      ],
    );
    expect(fits.short).toEqual([]);
    expect([fits.used.get('a'), fits.used.get('b')]).toEqual([1, 1]);
    // Days HR added by hand never expire, and are used last.
    expect(allocateCompOff([a], [{ date: '2026-12-15', days: 1 }], 1)).toMatchObject({ short: [] });
    expect(allocateCompOff([a], [{ date: '2026-12-04', days: 0.5 }], 1).used.get('a')).toBe(0.5);
  });

  it('counts a request’s days by date, half days off its earliest dates', () => {
    expect(compOffTakings(['2026-12-08', '2026-12-07'], 2)).toEqual([
      { date: '2026-12-07', days: 1 },
      { date: '2026-12-08', days: 1 },
    ]);
    expect(compOffTakings(['2026-12-07'], 0.5)).toEqual([{ date: '2026-12-07', days: 0.5 }]);
    expect(compOffTakings(['2026-12-07', '2026-12-08', '2026-12-09'], 2.5)).toEqual([
      { date: '2026-12-07', days: 0.5 },
      { date: '2026-12-08', days: 1 },
      { date: '2026-12-09', days: 1 },
    ]);
  });
});

describe('who follows which policy', () => {
  const org = { jobTitles: { librarian: 'p-lib' }, defaultPolicyId: 'p-default' };

  it('is HR’s pick, else the job title’s, else the default, else the standard policy', () => {
    expect(choosePolicy({ leavePolicyId: 'p-own', designationId: 'librarian' }, org)).toBe('p-own');
    expect(choosePolicy({ leavePolicyId: null, designationId: 'librarian' }, org)).toBe('p-lib');
    expect(choosePolicy({ leavePolicyId: null, designationId: 'clerk' }, org)).toBe('p-default');
    expect(choosePolicy({ leavePolicyId: null, designationId: null }, { jobTitles: {}, defaultPolicyId: null })).toBe('standard');
  });

  it('changes from the next month: the month of the change and those before keep what they started with', () => {
    const before: PersonPolicyFacts = { leavePolicyId: null, designationId: 'librarian' };
    const now: PersonPolicyFacts = { leavePolicyId: 'p-own', designationId: 'librarian' };
    const kept = keepBefore([], before, '2026-12');
    expect(kept).toEqual([{ ...before, until: '2026-12' }]);
    expect(choosePolicy(factsIn(now, kept, '2026-11'), org)).toBe('p-lib');
    expect(choosePolicy(factsIn(now, kept, '2026-12'), org)).toBe('p-lib');
    expect(choosePolicy(factsIn(now, kept, '2027-01'), org)).toBe('p-own');
    // A second change in the same month keeps the values the month started with.
    expect(keepBefore(kept, now, '2026-12')).toEqual(kept);
    // A change next month keeps its own: each month resolves to the values it started with.
    const later = keepBefore(kept, now, '2027-01');
    const latest: PersonPolicyFacts = { leavePolicyId: 'p-other', designationId: 'librarian' };
    expect(['2026-12', '2027-01', '2027-02'].map((m) => choosePolicy(factsIn(latest, later, m), org))).toEqual(['p-lib', 'p-own', 'p-other']);
  });
});

describe('the day with the newer rules', () => {
  const shift = { start: '09:30', end: '18:00', breakMinutes: 30, graceMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 480 };
  const day = '2026-12-07';
  const at = (t: string) => atIST(day, t);
  const base = { date: day, rules: shift, weeklyOff: false, holiday: false };

  it('a half working day: half the minutes make the day, the other half is paid', () => {
    expect(evaluateDay({ ...base, checkIn: at('09:30'), checkOut: at('14:00'), halfWorkingDay: true })).toMatchObject({ status: 'PRESENT', payable: 1, earlyExit: false });
    expect(evaluateDay({ ...base, checkIn: null, checkOut: null, halfWorkingDay: true, closing: true })).toMatchObject({ status: 'ABSENT', payable: 0.5 });
    expect(evaluateDay({ ...base, checkIn: null, checkOut: null, halfWorkingDay: true, leave: { typeId: 'casual', half: false, paid: false } })).toMatchObject({
      status: 'ON_LEAVE',
      leaveDays: 0.5,
      payable: 0.5,
    });
  });

  it('short leave: no late mark or early exit, and its minutes count as worked', () => {
    const late = evaluateDay({ ...base, checkIn: at('11:30'), checkOut: at('18:00') });
    expect(late).toMatchObject({ late: true, status: 'HALF_DAY' });
    const excused = evaluateDay({ ...base, checkIn: at('11:30'), checkOut: at('18:00'), shortLeave: { minutes: 120, from: '09:30' } });
    expect(excused).toMatchObject({ late: false, earlyExit: false, status: 'PRESENT', payable: 1 });
  });

  it('short leave excuses only what its window covers', () => {
    // 15 minutes at 16:00 doesn't excuse arriving 45 minutes late in the morning.
    expect(evaluateDay({ ...base, checkIn: at('10:15'), checkOut: at('18:00'), shortLeave: { minutes: 15, from: '16:00' } })).toMatchObject({ late: true, earlyExit: false });
    // An hour from the start excuses up to an hour (with the grace), no more.
    expect(evaluateDay({ ...base, checkIn: at('10:35'), checkOut: at('18:00'), shortLeave: { minutes: 60, from: '09:30' } })).toMatchObject({ late: false });
    expect(evaluateDay({ ...base, checkIn: at('10:45'), checkOut: at('18:00'), shortLeave: { minutes: 60, from: '09:30' } })).toMatchObject({ late: true });
    // One to the end of the day excuses leaving from its start, not earlier; nor does it excuse the morning.
    expect(evaluateDay({ ...base, checkIn: at('09:30'), checkOut: at('17:00'), shortLeave: { minutes: 60, from: '17:00' } })).toMatchObject({ earlyExit: false, late: false });
    expect(evaluateDay({ ...base, checkIn: at('09:30'), checkOut: at('16:30'), shortLeave: { minutes: 60, from: '17:00' } })).toMatchObject({ earlyExit: true });
    expect(evaluateDay({ ...base, checkIn: at('10:30'), checkOut: at('17:00'), shortLeave: { minutes: 60, from: '17:00' } })).toMatchObject({ late: true });
    // One in the middle of the day excuses neither; its minutes still count as worked.
    expect(evaluateDay({ ...base, checkIn: at('09:30'), checkOut: at('17:00'), shortLeave: { minutes: 60, from: '13:00' } })).toMatchObject({ earlyExit: true, status: 'PRESENT' });
  });

  it('a late start on a weekly off or holiday worked by choice neither uses the allowance nor costs pay', () => {
    const rule = rules({ late: { allowed: 1, every: 1 } });
    const lateOn = (date: string, dayOff: boolean) => ({ ...evaluateDay({ ...base, date, checkIn: atIST(date, '10:30'), checkOut: atIST(date, '19:00'), weeklyOff: dayOff }), date, dayOff });
    const days = [lateOn('2026-12-06', true), lateOn('2026-12-07', false), lateOn('2026-12-08', false)];
    const hits = applyLateRule(days, rule);
    // Sunday the 6th is a day off: Monday's late mark is the one allowed, Tuesday's costs half a day.
    expect([...hits.keys()]).toEqual(['2026-12-08']);
    expect(days.map((d) => d.payable)).toEqual([1, 1, 0.5]);
  });

  it('late penalties come off the month’s paid days', () => {
    const days = [evaluateDay({ ...base, checkIn: at('09:30'), checkOut: at('18:00') })];
    days[0] = { ...days[0], payable: 0.5, latePenalty: 0.5 };
    expect(summarize(days)).toMatchObject({ latePenaltyDays: 0.5, payableDays: 0.5 });
  });
});
